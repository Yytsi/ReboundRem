"""ReboundRem — Deforum morphing video generator."""

import asyncio
import base64
import json
import tempfile
from pathlib import Path

from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse

from pydantic import BaseModel

from deforum_client import (
    check_health,
    submit_job,
    submit_morph_between,
    cancel_job,
    get_job_status,
    get_video_bytes,
    get_last_frame_bytes,
)
from llm import chat, chat_stream, image_part, text_part
from motion_presets import expand_preset
from prompt_planner import generate_plan
from srt_pipeline import parse_srt, analyze_lyrics, generate_keyframe_images
from style_presets import STYLE_PRESETS

IMAGE_DESCRIBE_PROMPT = (
    "Describe this image in 15-20 words as comma-separated visual tags "
    "suitable for Stable Diffusion 1.5. Focus on subject, colors, lighting, "
    "mood, and style. Example: 'misty forest path, golden hour, warm light, "
    "tall pine trees, oil painting style, detailed'"
)

IMAGE_PRESET_PROMPT = (
    "You are choosing a motion preset for a Deforum morphing animation between two images. "
    "Available presets:\n"
    "- evolve: gentle in-place transformation, steady and smooth (best for most transitions)\n"
    "- evolve-pulse: rhythmic breathing with zoom/strength oscillation (good for energetic transitions)\n"
    "Choose ONE preset name. Respond with just the preset name, nothing else."
)

CHAT_SYSTEM_TEMPLATE = """\
You are an AI creative assistant for ReboundRem, a Deforum-style AI music video generator using Stable Diffusion 1.5.

Help users refine keyframe prompts and creative direction for their morphing videos.

SD 1.5 PROMPT RULES:
- Max 20 words per prompt, comma-separated visual tags
- Include 2-3 style/quality tags at the end
- Good subjects: landscapes, skies, water, fire, flowers, forests, mountains, abstract colors, textures, silhouettes
- Avoid: multiple people, hands, text, complex actions, abstract concepts
- For emotion, use COLOR and ATMOSPHERE, not literal depictions

COHERENCE RULES:
- All keyframes should share a consistent visual style and scene world
- Shift color, lighting, atmosphere — not the subject itself
- Neighboring keyframes must share 50%+ visual elements
{context_section}
When suggesting prompt changes, format them clearly so the user can copy-paste. Use markdown."""


app = FastAPI(title="ReboundRem", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1):\d+",
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health():
    """Check if backend + GPU server are reachable."""
    gpu_ok = await check_health()
    return {"backend": True, "gpu_server": gpu_ok}


@app.post("/api/generate")
async def generate_morph(
    animation_prompts: str = Form(...),  # JSON: {"0": "prompt", "60": "prompt"}
    max_frames: int = Form(120),
    fps: int = Form(15),
    motion_preset: str = Form("default"),
    start_image: UploadFile | None = File(None),
):
    """Start a Deforum morph generation job."""
    try:
        prompts = json.loads(animation_prompts)
        prompts = {int(k): v for k, v in prompts.items()}
    except (json.JSONDecodeError, ValueError) as e:
        raise HTTPException(400, f"Invalid animation_prompts JSON: {e}")

    if not prompts:
        raise HTTPException(400, "At least one prompt is required")

    # Read and encode the starting image if provided
    init_image_b64 = None
    if start_image:
        image_bytes = await start_image.read()
        init_image_b64 = base64.b64encode(image_bytes).decode("utf-8")

    payload = {
        "animation_prompts": prompts,
        "max_frames": max_frames,
        "fps": fps,
    }

    payload.update(expand_preset(motion_preset, max_frames))

    if init_image_b64:
        payload["init_image_base64"] = init_image_b64

    try:
        result = await submit_job(payload)
    except Exception as e:
        raise HTTPException(502, f"Failed to submit job to GPU server: {e}")

    return {"job_id": result["job_id"]}


@app.get("/api/job/{job_id}")
async def poll_job(job_id: str):
    """Poll the status of a generation job."""
    try:
        status = await get_job_status(job_id)
    except Exception as e:
        raise HTTPException(502, f"Failed to poll job: {e}")
    return status


@app.get("/api/video/{job_id}")
async def get_video(job_id: str):
    """Fetch the generated video file."""
    try:
        video_data = await get_video_bytes(job_id)
    except Exception as e:
        raise HTTPException(502, f"Failed to download video: {e}")
    return Response(content=video_data, media_type="video/mp4")


@app.get("/api/frame/{job_id}/last")
async def get_last_frame(job_id: str):
    """Fetch the final frame of a completed job for segment chaining."""
    try:
        frame_data = await get_last_frame_bytes(job_id)
    except Exception as e:
        raise HTTPException(502, f"Failed to download last frame: {e}")
    return Response(content=frame_data, media_type="image/png")


@app.post("/api/job/{job_id}/cancel")
async def cancel_generation(job_id: str):
    """Cancel a running generation job."""
    try:
        result = await cancel_job(job_id)
    except Exception as e:
        raise HTTPException(502, f"Failed to cancel job: {e}")
    return result


@app.post("/api/morph-images")
async def morph_images(
    image_a: UploadFile = File(...),
    image_b: UploadFile = File(...),
    num_frames: int = Form(30),
    fps: int = Form(12),
    creativity: float = Form(0.35),
    motion_preset: str = Form("evolve"),
    width: int = Form(512),
    height: int = Form(512),
    seed: int = Form(-1),
):
    """Morph between two images. Auto-generates SD prompts by describing each via the LLM."""
    image_a_bytes = await image_a.read()
    image_b_bytes = await image_b.read()

    image_a_b64 = base64.b64encode(image_a_bytes).decode("utf-8")
    image_b_b64 = base64.b64encode(image_b_bytes).decode("utf-8")

    prompt_a = ""
    prompt_b = ""
    try:
        async def describe_image(img_bytes: bytes) -> str:
            text = await chat(
                messages=[
                    {
                        "role": "user",
                        "content": [
                            text_part(IMAGE_DESCRIBE_PROMPT),
                            image_part(img_bytes),
                        ],
                    }
                ],
                temperature=0.3,
            )
            return text.strip()

        prompt_a = await describe_image(image_a_bytes)
        prompt_b = await describe_image(image_b_bytes)
        print(f"LLM prompt A: {prompt_a}")
        print(f"LLM prompt B: {prompt_b}")
    except Exception as e:
        print(f"LLM image description failed (continuing without): {e}")

    # Expand motion preset into schedule strings
    schedules = expand_preset(motion_preset, num_frames)

    payload = {
        "image_a_base64": image_a_b64,
        "image_b_base64": image_b_b64,
        "prompt_a": prompt_a,
        "prompt_b": prompt_b,
        "num_frames": num_frames,
        "fps": fps,
        "creativity": creativity,
        "zoom_schedule": schedules["zoom_schedule"],
        "angle_schedule": schedules["angle_schedule"],
        "translation_x_schedule": schedules["translation_x_schedule"],
        "translation_y_schedule": schedules["translation_y_schedule"],
        "width": width,
        "height": height,
        "seed": seed,
    }

    try:
        result = await submit_morph_between(payload)
    except Exception as e:
        raise HTTPException(502, f"Failed to submit morph job: {e}")

    return {"job_id": result["job_id"], "prompt_a": prompt_a, "prompt_b": prompt_b}


@app.post("/api/describe-images")
async def describe_images(
    images: list[UploadFile] = File(...),
):
    """Describe multiple images via the LLM + pick a motion preset per transition."""
    if len(images) < 2:
        raise HTTPException(400, "At least 2 images required")

    results = []
    image_data_list = []

    for img in images:
        data = await img.read()
        image_data_list.append(data)

    for i, data in enumerate(image_data_list):
        try:
            text = await chat(
                messages=[
                    {
                        "role": "user",
                        "content": [
                            text_part(IMAGE_DESCRIBE_PROMPT),
                            image_part(data),
                        ],
                    }
                ],
                temperature=0.3,
            )
            prompt = text.strip()
        except Exception as e:
            print(f"LLM describe failed for image {i}: {e}")
            prompt = ""

        results.append({
            "index": i,
            "prompt": prompt,
            "image_bytes": data,
        })

    presets = []
    for i in range(len(results) - 1):
        try:
            text = await chat(
                messages=[
                    {
                        "role": "user",
                        "content": [
                            text_part(IMAGE_PRESET_PROMPT),
                            text_part(f"Image A description: {results[i]['prompt']}"),
                            image_part(results[i]["image_bytes"]),
                            text_part(f"Image B description: {results[i+1]['prompt']}"),
                            image_part(results[i+1]["image_bytes"]),
                        ],
                    }
                ],
                temperature=0.2,
            )
            preset = text.strip().lower().replace('"', '').replace("'", '')
            if preset not in ("evolve", "evolve-pulse"):
                preset = "evolve"
        except Exception as e:
            print(f"LLM preset pick failed for transition {i}: {e}")
            preset = "evolve"
        presets.append(preset)

    return {
        "images": [{"index": r["index"], "prompt": r["prompt"]} for r in results],
        "presets": presets,
    }


class PlanRequest(BaseModel):
    lyrics: str
    fps: int = 24
    style_hint: str = ""


@app.post("/api/generate-plan")
async def generate_prompt_plan(req: PlanRequest):
    """Generate a Deforum keyframe plan from lyrics/SRT using the LLM."""
    if not req.lyrics.strip():
        raise HTTPException(400, "Lyrics text is required")
    try:
        plan = await generate_plan(req.lyrics, req.fps, req.style_hint)
    except Exception as e:
        raise HTTPException(502, f"Failed to generate plan: {e}")
    return {"plan": plan}


class StitchRequest(BaseModel):
    job_ids: list[str]


@app.post("/api/stitch")
async def stitch_videos(req: StitchRequest):
    """Concatenate segment videos into a single MP4 using FFmpeg."""
    if len(req.job_ids) < 1:
        raise HTTPException(400, "At least one job ID is required")

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        concat_lines = []

        # Download all segment videos in parallel
        async def download_segment(i: int, job_id: str):
            video_data = await get_video_bytes(job_id)
            path = tmp / f"seg_{i:04d}.mp4"
            path.write_bytes(video_data)
            return path

        try:
            tasks = [download_segment(i, jid) for i, jid in enumerate(req.job_ids)]
            paths = await asyncio.gather(*tasks)
        except Exception as e:
            raise HTTPException(502, f"Failed to download segment videos: {e}")

        # Build concat list file
        concat_file = tmp / "concat.txt"
        for path in paths:
            concat_lines.append(f"file '{path}'")
        concat_file.write_text("\n".join(concat_lines))

        output_path = tmp / "stitched.mp4"

        # FFmpeg concat demuxer — no re-encoding
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-y", "-f", "concat", "-safe", "0",
            "-i", str(concat_file), "-c", "copy", str(output_path),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        _, stderr = await proc.communicate()

        if proc.returncode != 0:
            raise HTTPException(500, f"FFmpeg concat failed: {stderr.decode()[-500:]}")

        video_bytes = output_path.read_bytes()

    return Response(
        content=video_bytes,
        media_type="video/mp4",
        headers={"Content-Disposition": "attachment; filename=reboundrem_stitched.mp4"},
    )


@app.get("/api/style-presets")
async def get_style_presets():
    """Return available style presets for the frontend."""
    return {"presets": {k: {"label": v["label"]} for k, v in STYLE_PRESETS.items()}}


class SrtToKeyframesRequest(BaseModel):
    srt_text: str
    fps: int = 12
    style: str = "cartoon"
    width: int = 512
    height: int = 512


@app.post("/api/srt-to-keyframes")
async def srt_to_keyframes(req: SrtToKeyframesRequest):
    """Full pipeline: parse SRT, analyze lyrics with the LLM, generate images via local SD txt2img."""
    if not req.srt_text.strip():
        raise HTTPException(400, "SRT text is required")

    # Step 1: Parse SRT
    entries = parse_srt(req.srt_text)
    if not entries:
        raise HTTPException(400, "Could not parse any entries from SRT text")

    print(f"SRT pipeline: parsed {len(entries)} subtitle entries")

    # Step 2: Analyze lyrics with the LLM → pick key moments + scene descriptions
    try:
        moments = await analyze_lyrics(entries, req.fps)
    except Exception as e:
        raise HTTPException(502, f"LLM analysis failed: {e}")

    print(f"SRT pipeline: LLM picked {len(moments)} key moments")

    # Step 3: Generate images for each keyframe
    try:
        keyframes = await generate_keyframe_images(
            moments,
            style_name=req.style,
            width=req.width,
            height=req.height,
        )
    except Exception as e:
        raise HTTPException(502, f"Image generation failed: {e}")

    total_frames = keyframes[-1]["frame"] if keyframes else 0
    print(f"SRT pipeline: complete! {len(keyframes)} keyframes, {total_frames} total frames")

    return {
        "keyframes": keyframes,
        "style": req.style,
        "total_frames": total_frames,
    }


class ChatMessage(BaseModel):
    role: str  # "user" or "assistant"
    content: str


class ChatRequest(BaseModel):
    messages: list[ChatMessage]
    context: dict = {}  # {lyrics: str, keyframes: [{frame, prompt}]}


@app.post("/api/chat")
async def chat_endpoint(req: ChatRequest):
    """Stream an LLM chat response with project context."""
    context_parts = []
    lyrics = req.context.get("lyrics", "")
    keyframes = req.context.get("keyframes", [])

    if lyrics:
        context_parts.append(f"\nCURRENT LYRICS/SRT:\n{lyrics}")

    if keyframes:
        kf_lines = [f'  Frame {kf["frame"]}: "{kf["prompt"]}"' for kf in keyframes]
        context_parts.append("\nCURRENT KEYFRAME PLAN:\n" + "\n".join(kf_lines))

    context_section = "\n".join(context_parts)
    system_instruction = CHAT_SYSTEM_TEMPLATE.format(context_section=context_section)

    messages: list[dict] = [{"role": "system", "content": system_instruction}]
    for msg in req.messages:
        role = "user" if msg.role == "user" else "assistant"
        messages.append({"role": role, "content": msg.content})

    async def generate():
        try:
            async for delta in chat_stream(messages, temperature=0.7):
                yield f"data: {json.dumps({'text': delta})}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
