# How the morph works

The technique is the same one Deforum is known for: an **img2img feedback loop** with geometric transforms and shifting prompts. ReboundRem implements it directly using the `diffusers` library — no AUTOMATIC1111, no Deforum extension.

## The loop

For each frame `n` from 1 to `max_frames`:

1. Take frame `n-1` (or the user's starting image, or a `txt2img` result for frame 0).
2. Apply a geometric transform: zoom, rotate, translate. The transform values come from per-frame schedule strings (e.g. `"0:(1.02), 60:(1.04)"` interpolated linearly).
3. Feed the transformed image into **Stable Diffusion img2img** with:
   - The active prompt for frame `n` (chosen from the keyframe map).
   - A denoising **strength** between 0 and 1. Lower = more like the input, higher = more reinvention.
4. Save the result as frame `n`.

After all frames are generated, ffmpeg stitches them into an MP4 at the chosen FPS.

## Why this produces a morph

Each frame is a small modification of the previous frame. The image carries forward, but the geometric transform plus the partial denoising means the model "redraws" parts of it according to the current prompt. Over many frames, the visual content drifts — slowly if `strength` is low, dreamily if high.

When the active prompt changes at a keyframe, the morph direction shifts. The transition is gradual because each frame is anchored to the previous one rather than generated from scratch.

## Why SD 1.5 + LCM LoRA

- **SD 1.5** is small enough to run at usable speed on Apple Silicon (MPS) and modest GPUs. SDXL would look better per-frame but the per-frame cost makes long animations impractical locally.
- **LCM LoRA** ([latent-consistency/lcm-lora-sdv1-5](https://huggingface.co/latent-consistency/lcm-lora-sdv1-5)) lets SD 1.5 produce coherent images in **8 inference steps** instead of the usual 25-50. At 8 steps with `guidance_scale=1.5`, a 512x512 frame takes ~1-2s on an M-series Mac. A 120-frame animation finishes in 2-4 minutes instead of 15-30.

## The role of the LLM

The LLM is **optional** and only handles text:

- **Prompt planning** — given lyrics with timestamps, generate a coherent keyframe schedule that respects SD 1.5's strengths and weaknesses (no complex scenes, comma-separated tags, consistent visual world).
- **Image description** — when morphing between two user-provided images, describe each in SD-friendly tag form so the morph has natural endpoints.
- **Motion preset selection** — pick `evolve` vs `evolve-pulse` for each transition based on visual content.

All image generation runs through the local SD server — the LLM never generates pixels. This keeps the visual style consistent (everything comes from the same SD model + LoRA) and removes a vendor lock-in.

## Motion presets

A motion preset is a named set of per-frame schedules for zoom, rotation, and translation. They live in `backend/motion_presets.py`. The LLM picks one per keyframe; users can override.

| Preset | Behavior | Use for |
|---|---|---|
| `evolve` | Gentle in-place transformation | 80% of transitions, the safe default |
| `evolve-pulse` | Rhythmic zoom + strength oscillation | High-energy musical sections |
| `fly-through` | Strong steady zoom | Rising tension, tunnel effect |
| `shapes-kaleidoscope` | Rotation + zoom | Trippy moments, use sparingly |
| `move-warp` | Horizontal pan + warp | Travel, motion |
| `drift` | Slow contemplative pan | Dreamy introspection |

## Settings cheat sheet

- **`strength`** — `0.5` is subtle and coherent, `0.65` is the default sweet spot, `0.8` is aggressive and dreamlike.
- **`max_frames`** — at 12fps: 60 frames = 5s, 240 = 20s.
- **`zoom_per_frame`** — `1.02` slow zoom in, `1.0` static, `0.98` zoom out.
- **Keyframe spacing** — every 3-5 seconds of video; max ~15 keyframes total. Denser = jumpier.
