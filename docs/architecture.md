# Architecture

ReboundRem is three local processes on the same machine, talking over HTTP.

```mermaid
flowchart LR
    F[Frontend<br/>React + Vite<br/>:5173] -->|HTTP| B[Backend<br/>FastAPI proxy<br/>:8000]
    B -->|img2img loop<br/>txt2img| S[Local SD Server<br/>FastAPI + diffusers<br/>SD 1.5 + LCM LoRA<br/>:3000]
    B -.->|prompt planning<br/>image description| L[(LLM<br/>any OpenAI-compatible)]
```

The D2 source for the same diagram lives in [`architecture.d2`](architecture.d2).

## Why the split

| Process | Why it exists |
|---|---|
| **Frontend** | UI for keyframes, image uploads, settings, video preview. No business logic. |
| **Backend** | Single entry point for the UI. Handles file uploads, LLM calls, ffmpeg stitching, and proxies generation jobs to the SD server. Lets the SD server stay focused on tensors. |
| **Local SD Server** | Keeps the heavy PyTorch/MPS pipeline isolated. Loads the model once, serves many requests. Restarting the backend during development doesn't reload the model. |
| **LLM** | Optional, plugged in via `LLM_BASE_URL` + `LLM_API_KEY` + `LLM_MODEL`. Anything that speaks OpenAI Chat Completions works — Gemini (default), OpenAI, LM Studio, Ollama, OpenRouter, etc. |

## Process boundaries are deliberate

The SD server is the slow process to start (~15s to load the model and LoRA). The backend is fast to restart (~1s) and gets all the hot-reload love during dev. Splitting them means iterating on prompt logic, API shapes, and LLM calls is instant — model load only happens once per session.

## Data flow for a morph job

1. User submits keyframe prompts + settings via the frontend.
2. Backend receives the request, expands the motion preset into per-frame schedule strings, encodes any starting image as base64, and posts to `local_server:3000/generate`.
3. SD server runs the img2img feedback loop (see [how-it-works.md](how-it-works.md)), saves frames to disk, stitches them into MP4 with ffmpeg.
4. Backend polls the SD server's `/job/{id}` endpoint and forwards status to the frontend.
5. When done, the frontend fetches `/api/video/{id}` and the backend streams the MP4 back.
