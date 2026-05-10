"""Deforum-style morphing video generator — Apple Silicon optimized (MPS + LCM)."""

import asyncio
import base64
import io
import math
import re
import subprocess
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import torch
from diffusers import (
    StableDiffusionImg2ImgPipeline,
    StableDiffusionPipeline,
    LCMScheduler,
)
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel


@asynccontextmanager
async def lifespan(app: FastAPI):
    load_pipelines()
    yield


app = FastAPI(title="ReboundRem Local Server (Apple Silicon)", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

if not torch.backends.mps.is_available():
    raise RuntimeError(
        "ReboundRem's local server requires Apple Silicon (MPS). "
        "CUDA/CPU paths are not implemented."
    )
DEVICE = "mps"
# float32 required on MPS — fp16/bf16 produce blank images with SD 1.5 VAE
DTYPE = torch.float32

MODEL_ID = "stable-diffusion-v1-5/stable-diffusion-v1-5"
LCM_LORA_ID = "latent-consistency/lcm-lora-sdv1-5"
OUTPUT_DIR = Path(__file__).parent / "outputs"
OUTPUT_DIR.mkdir(exist_ok=True)

# Global pipeline (loaded once)
pipe_img2img = None
pipe_txt2img = None

# Cancelled job IDs — checked by generation loops each frame
cancelled_jobs: set[str] = set()

# Job storage
jobs: dict[str, dict] = {}


def parse_schedule(schedule_str: str) -> list[tuple[int, float]]:
    pairs = []
    for match in re.finditer(r"(\d+)\s*:\s*\(([-\d.]+)\)", schedule_str):
        pairs.append((int(match.group(1)), float(match.group(2))))
    pairs.sort(key=lambda p: p[0])
    return pairs


def interpolate_schedule(pairs: list[tuple[int, float]], frame: int) -> float:
    if not pairs:
        return 0.0
    if len(pairs) == 1 or frame <= pairs[0][0]:
        return pairs[0][1]
    if frame >= pairs[-1][0]:
        return pairs[-1][1]
    for i in range(len(pairs) - 1):
        f0, v0 = pairs[i]
        f1, v1 = pairs[i + 1]
        if f0 <= frame <= f1:
            t = (frame - f0) / (f1 - f0) if f1 != f0 else 0.0
            return v0 + t * (v1 - v0)
    return pairs[-1][1]


class GenerateRequest(BaseModel):
    init_image_base64: str | None = None
    animation_prompts: dict[int, str]
    negative_prompt: str = "blurry, distorted, low quality, watermark"
    max_frames: int = 120
    width: int = 512
    height: int = 512
    fps: int = 12
    strength_schedule: str | None = None
    zoom_schedule: str | None = None
    angle_schedule: str | None = None
    translation_x_schedule: str | None = None
    translation_y_schedule: str | None = None
    strength: float = 0.62
    zoom_per_frame: float = 1.01
    angle_per_frame: float = 0.0
    translation_x_per_frame: float = 0.0
    translation_y_per_frame: float = 0.0
    # LCM defaults: low guidance, few steps — this is where the speed comes from
    guidance_scale: float = 1.5
    num_inference_steps: int = 8
    seed: int = -1


class Txt2ImgRequest(BaseModel):
    prompt: str
    negative_prompt: str = "blurry, distorted, low quality, watermark"
    width: int = 512
    height: int = 512
    guidance_scale: float = 1.5
    num_inference_steps: int = 8
    seed: int = -1


class MorphBetweenRequest(BaseModel):
    image_a_base64: str
    image_b_base64: str
    prompt_a: str = ""
    prompt_b: str = ""
    negative_prompt: str = "blurry, distorted, low quality, watermark"
    num_frames: int = 30
    width: int = 512
    height: int = 512
    fps: int = 12
    creativity: float = 0.35  # img2img strength — low = smooth/realistic, high = dreamy
    # Motion schedules (from presets) — take priority over flat values
    zoom_schedule: str | None = None
    angle_schedule: str | None = None
    translation_x_schedule: str | None = None
    translation_y_schedule: str | None = None
    # Flat fallbacks
    zoom_per_frame: float = 1.005
    angle_per_frame: float = 0.0
    guidance_scale: float = 1.5
    num_inference_steps: int = 8
    seed: int = -1


def load_pipelines():
    global pipe_img2img, pipe_txt2img

    if pipe_img2img is not None:
        return

    print(f"Loading SD 1.5 + LCM LoRA on {DEVICE} ({DTYPE}) ...")

    pipe_txt2img = StableDiffusionPipeline.from_pretrained(
        MODEL_ID,
        torch_dtype=DTYPE,
        safety_checker=None,
    ).to(DEVICE)

    # Load LCM LoRA — enables high-quality generation in 4-8 steps
    print("Loading LCM LoRA adapter...")
    pipe_txt2img.load_lora_weights(LCM_LORA_ID)
    pipe_txt2img.fuse_lora()

    # LCM scheduler — designed for few-step generation
    pipe_txt2img.scheduler = LCMScheduler.from_config(
        pipe_txt2img.scheduler.config
    )

    # channels_last memory format can improve MPS throughput
    pipe_txt2img.unet.to(memory_format=torch.channels_last)
    pipe_txt2img.vae.to(memory_format=torch.channels_last)

    pipe_img2img = StableDiffusionImg2ImgPipeline(
        vae=pipe_txt2img.vae,
        text_encoder=pipe_txt2img.text_encoder,
        tokenizer=pipe_txt2img.tokenizer,
        unet=pipe_txt2img.unet,
        scheduler=pipe_txt2img.scheduler,
        safety_checker=None,
        feature_extractor=None,
        requires_safety_checker=False,
    ).to(DEVICE)

    print("Pipelines loaded (LCM mode: 8 steps, guidance 1.5)!")


def apply_transform(
    image: Image.Image, zoom: float, angle: float, tx: float, ty: float
) -> Image.Image:
    w, h = image.size
    cx, cy = w / 2, h / 2
    cos_a = math.cos(math.radians(-angle))
    sin_a = math.sin(math.radians(-angle))
    a = cos_a / zoom
    b = sin_a / zoom
    c = cx - a * (cx + tx) - b * (cy + ty)
    d = -sin_a / zoom
    e = cos_a / zoom
    f = cy - d * (cx + tx) - e * (cy + ty)
    return image.transform(
        image.size, Image.AFFINE, (a, b, c, d, e, f), resample=Image.BICUBIC
    )


def get_prompt_for_frame(animation_prompts: dict[int, str], frame: int) -> str:
    sorted_keys = sorted(animation_prompts.keys())
    if not sorted_keys:
        return ""
    active_prompt = animation_prompts[sorted_keys[0]]
    for key in sorted_keys:
        if key <= frame:
            active_prompt = animation_prompts[key]
        else:
            break
    return active_prompt


def generate_morph(job_id: str, req: GenerateRequest):
    try:
        jobs[job_id]["status"] = "running"
        load_pipelines()

        job_dir = OUTPUT_DIR / job_id
        frames_dir = job_dir / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        generator = None
        if req.seed >= 0:
            generator = torch.Generator(device="cpu").manual_seed(req.seed)

        # Parse schedules
        zoom_pairs = (
            parse_schedule(req.zoom_schedule)
            if req.zoom_schedule
            else [(0, req.zoom_per_frame)]
        )
        strength_pairs = (
            parse_schedule(req.strength_schedule)
            if req.strength_schedule
            else [(0, req.strength)]
        )
        angle_pairs = (
            parse_schedule(req.angle_schedule)
            if req.angle_schedule
            else [(0, req.angle_per_frame)]
        )
        tx_pairs = (
            parse_schedule(req.translation_x_schedule)
            if req.translation_x_schedule
            else [(0, req.translation_x_per_frame)]
        )
        ty_pairs = (
            parse_schedule(req.translation_y_schedule)
            if req.translation_y_schedule
            else [(0, req.translation_y_per_frame)]
        )

        # Initial frame
        t_start = time.time()
        if req.init_image_base64:
            image_data = base64.b64decode(req.init_image_base64)
            current_image = Image.open(io.BytesIO(image_data)).convert("RGB")
            current_image = current_image.resize(
                (req.width, req.height), Image.LANCZOS
            )
        else:
            first_prompt = get_prompt_for_frame(req.animation_prompts, 0)
            result = pipe_txt2img(
                prompt=first_prompt,
                negative_prompt=req.negative_prompt,
                width=req.width,
                height=req.height,
                guidance_scale=req.guidance_scale,
                num_inference_steps=req.num_inference_steps,
                generator=generator,
            )
            current_image = result.images[0]

        current_image.save(frames_dir / "frame_0000.png")
        jobs[job_id]["progress"] = 1
        jobs[job_id]["total_frames"] = req.max_frames
        print(f"Job {job_id}: frame 0 in {time.time() - t_start:.1f}s")

        # Generation loop
        for frame_idx in range(1, req.max_frames):
            if job_id in cancelled_jobs:
                print(f"Job {job_id}: cancelled")
                jobs[job_id]["status"] = "CANCELLED"
                cancelled_jobs.discard(job_id)
                return
            t_frame = time.time()

            frame_zoom = interpolate_schedule(zoom_pairs, frame_idx)
            frame_angle = interpolate_schedule(angle_pairs, frame_idx)
            frame_tx = interpolate_schedule(tx_pairs, frame_idx)
            frame_ty = interpolate_schedule(ty_pairs, frame_idx)
            frame_strength = interpolate_schedule(strength_pairs, frame_idx)

            transformed = apply_transform(
                current_image,
                zoom=frame_zoom,
                angle=frame_angle,
                tx=frame_tx,
                ty=frame_ty,
            )

            prompt = get_prompt_for_frame(req.animation_prompts, frame_idx)

            result = pipe_img2img(
                prompt=prompt,
                negative_prompt=req.negative_prompt,
                image=transformed,
                strength=frame_strength,
                guidance_scale=req.guidance_scale,
                num_inference_steps=req.num_inference_steps,
                generator=generator,
            )
            current_image = result.images[0]

            current_image.save(frames_dir / f"frame_{frame_idx:04d}.png")
            jobs[job_id]["progress"] = frame_idx + 1

            if DEVICE == "mps" and frame_idx % 50 == 0:
                torch.mps.empty_cache()

            if frame_idx % 10 == 0:
                fps_rate = frame_idx / (time.time() - t_start)
                eta = (req.max_frames - frame_idx) / fps_rate if fps_rate > 0 else 0
                print(
                    f"Job {job_id}: {frame_idx}/{req.max_frames} "
                    f"({time.time()-t_frame:.1f}s/frame, ETA {eta:.0f}s)"
                )

        # Stitch frames into video
        video_path = job_dir / "output.mp4"
        subprocess.run(
            [
                "ffmpeg", "-y",
                "-framerate", str(req.fps),
                "-i", str(frames_dir / "frame_%04d.png"),
                "-c:v", "libx264",
                "-pix_fmt", "yuv420p",
                "-crf", "18",
                str(video_path),
            ],
            check=True,
            capture_output=True,
        )

        total_time = time.time() - t_start
        jobs[job_id]["status"] = "SUCCESS"
        jobs[job_id]["video_path"] = str(video_path)
        jobs[job_id]["last_frame_path"] = str(
            frames_dir / f"frame_{req.max_frames - 1:04d}.png"
        )
        print(
            f"Job {job_id}: complete! {req.max_frames} frames in "
            f"{total_time:.1f}s ({total_time/req.max_frames:.2f}s/frame)"
        )

    except Exception as e:
        import traceback
        jobs[job_id]["status"] = "FAILED"
        jobs[job_id]["error"] = str(e)
        print(f"Job {job_id} failed: {e}")
        traceback.print_exc()


def generate_morph_between(job_id: str, req: MorphBetweenRequest):
    """Morph between two images using progressive alpha blending + img2img."""
    try:
        jobs[job_id]["status"] = "running"
        load_pipelines()

        job_dir = OUTPUT_DIR / job_id
        frames_dir = job_dir / "frames"
        frames_dir.mkdir(parents=True, exist_ok=True)

        generator = None
        if req.seed >= 0:
            generator = torch.Generator(device="cpu").manual_seed(req.seed)

        # Decode input images
        image_a = Image.open(
            io.BytesIO(base64.b64decode(req.image_a_base64))
        ).convert("RGB").resize((req.width, req.height), Image.LANCZOS)

        image_b = Image.open(
            io.BytesIO(base64.b64decode(req.image_b_base64))
        ).convert("RGB").resize((req.width, req.height), Image.LANCZOS)

        # Parse motion schedules (from presets or flat values)
        zoom_pairs = (
            parse_schedule(req.zoom_schedule)
            if req.zoom_schedule
            else [(0, req.zoom_per_frame)]
        )
        angle_pairs = (
            parse_schedule(req.angle_schedule)
            if req.angle_schedule
            else [(0, req.angle_per_frame)]
        )
        tx_pairs = (
            parse_schedule(req.translation_x_schedule)
            if req.translation_x_schedule
            else [(0, 0.0)]
        )
        ty_pairs = (
            parse_schedule(req.translation_y_schedule)
            if req.translation_y_schedule
            else [(0, 0.0)]
        )

        t_start = time.time()
        total = req.num_frames

        # Frame 0 = exact image A
        image_a.save(frames_dir / "frame_0000.png")
        jobs[job_id]["progress"] = 1
        jobs[job_id]["total_frames"] = total
        print(f"Job {job_id}: morph-between {total} frames, creativity={req.creativity}")

        # Use prompt_b as target prompt (what we're morphing toward)
        # Fall back to prompt_a if prompt_b is empty
        target_prompt = req.prompt_b or req.prompt_a or ""

        current = image_a

        for i in range(1, total - 1):
            if job_id in cancelled_jobs:
                print(f"Job {job_id}: cancelled")
                jobs[job_id]["status"] = "CANCELLED"
                cancelled_jobs.discard(job_id)
                return
            t_frame = time.time()

            # Progress ratio 0→1
            t = i / (total - 1)

            # Interpolate motion from schedules
            frame_zoom = interpolate_schedule(zoom_pairs, i)
            frame_angle = interpolate_schedule(angle_pairs, i)
            frame_tx = interpolate_schedule(tx_pairs, i)
            frame_ty = interpolate_schedule(ty_pairs, i)

            # Apply geometric transform from preset
            transformed = apply_transform(
                current,
                zoom=frame_zoom,
                angle=frame_angle,
                tx=frame_tx,
                ty=frame_ty,
            )

            # Alpha blend toward target image B
            # This is the key mechanism that ensures convergence
            blended = Image.blend(transformed, image_b, alpha=t)

            # img2img strength decreases as we approach B
            # so we don't destroy the near-perfect blend at the end
            effective_strength = req.creativity * (1.0 - t * 0.6)
            effective_strength = max(0.05, effective_strength)

            # Interpolate prompt: blend from prompt_a to prompt_b
            if req.prompt_a and req.prompt_b and t < 0.5:
                prompt = req.prompt_a
            else:
                prompt = target_prompt

            result = pipe_img2img(
                prompt=prompt,
                negative_prompt=req.negative_prompt,
                image=blended,
                strength=effective_strength,
                guidance_scale=req.guidance_scale,
                num_inference_steps=req.num_inference_steps,
                generator=generator,
            )
            current = result.images[0]

            current.save(frames_dir / f"frame_{i:04d}.png")
            jobs[job_id]["progress"] = i + 1

            if DEVICE == "mps" and i % 50 == 0:
                torch.mps.empty_cache()

            if i % 10 == 0:
                fps_rate = i / (time.time() - t_start)
                eta = (total - i) / fps_rate if fps_rate > 0 else 0
                print(
                    f"Job {job_id}: {i}/{total} "
                    f"({time.time()-t_frame:.1f}s/frame, ETA {eta:.0f}s)"
                )

        # Last frame = exact image B
        image_b.save(frames_dir / f"frame_{total - 1:04d}.png")
        jobs[job_id]["progress"] = total

        # Stitch frames into video
        video_path = job_dir / "output.mp4"
        subprocess.run(
            [
                "ffmpeg", "-y",
                "-framerate", str(req.fps),
                "-i", str(frames_dir / "frame_%04d.png"),
                "-c:v", "libx264",
                "-pix_fmt", "yuv420p",
                "-crf", "18",
                str(video_path),
            ],
            check=True,
            capture_output=True,
        )

        total_time = time.time() - t_start
        jobs[job_id]["status"] = "SUCCESS"
        jobs[job_id]["video_path"] = str(video_path)
        jobs[job_id]["last_frame_path"] = str(
            frames_dir / f"frame_{total - 1:04d}.png"
        )
        print(
            f"Job {job_id}: morph complete! {total} frames in "
            f"{total_time:.1f}s ({total_time/total:.2f}s/frame)"
        )

    except Exception as e:
        import traceback
        jobs[job_id]["status"] = "FAILED"
        jobs[job_id]["error"] = str(e)
        print(f"Job {job_id} failed: {e}")
        traceback.print_exc()


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "device": DEVICE,
        "dtype": str(DTYPE),
        "mps": torch.backends.mps.is_available(),
        "model_loaded": pipe_img2img is not None,
        "mode": "LCM (8 steps)",
    }


@app.post("/generate")
async def generate(req: GenerateRequest):
    job_id = str(uuid.uuid4())[:8]
    jobs[job_id] = {
        "status": "queued",
        "progress": 0,
        "total_frames": req.max_frames,
    }
    loop = asyncio.get_event_loop()
    loop.run_in_executor(None, generate_morph, job_id, req)
    return {"job_id": job_id}


@app.get("/job/{job_id}")
async def get_job(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404, "Job not found")
    return jobs[job_id] | {"job_id": job_id}


@app.post("/job/{job_id}/cancel")
async def cancel_job(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404, "Job not found")
    job = jobs[job_id]
    if job["status"] in ("queued", "running"):
        cancelled_jobs.add(job_id)
        return {"cancelled": True, "job_id": job_id}
    return {"cancelled": False, "job_id": job_id, "reason": f"Job already {job['status']}"}


@app.get("/video/{job_id}")
async def get_video(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404, "Job not found")
    job = jobs[job_id]
    if job["status"] != "SUCCESS":
        raise HTTPException(400, f"Job not ready: {job['status']}")
    return FileResponse(
        job["video_path"],
        media_type="video/mp4",
        filename=f"morph_{job_id}.mp4",
    )


@app.get("/frame/{job_id}/last")
async def get_last_frame(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404, "Job not found")
    job = jobs[job_id]
    if job["status"] != "SUCCESS":
        raise HTTPException(400, f"Job not ready: {job['status']}")
    last_frame_path = job.get("last_frame_path")
    if not last_frame_path:
        raise HTTPException(404, "Last frame not found")
    return FileResponse(
        last_frame_path,
        media_type="image/png",
        filename=f"last_frame_{job_id}.png",
    )


@app.post("/txt2img")
async def txt2img(req: Txt2ImgRequest):
    """Generate a single image from a text prompt. Synchronous — returns immediately (~1-2s)."""
    load_pipelines()

    generator = None
    if req.seed >= 0:
        generator = torch.Generator(device="cpu").manual_seed(req.seed)

    result = pipe_txt2img(
        prompt=req.prompt,
        negative_prompt=req.negative_prompt,
        width=req.width,
        height=req.height,
        guidance_scale=req.guidance_scale,
        num_inference_steps=req.num_inference_steps,
        generator=generator,
    )
    image = result.images[0]

    buf = io.BytesIO()
    image.save(buf, format="PNG")
    image_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")

    return {"image_base64": image_b64}


@app.post("/morph-between")
async def morph_between(req: MorphBetweenRequest):
    job_id = str(uuid.uuid4())[:8]
    jobs[job_id] = {
        "status": "queued",
        "progress": 0,
        "total_frames": req.num_frames,
    }
    loop = asyncio.get_event_loop()
    loop.run_in_executor(None, generate_morph_between, job_id, req)
    return {"job_id": job_id}
