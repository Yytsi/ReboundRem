# ReboundRem

> Generate Deforum-style morphing music videos locally on Apple Silicon.

ReboundRem turns lyrics or keyframe prompts into a continuous, dreamlike video by running Stable Diffusion 1.5 in an img2img feedback loop on your own machine. No cloud GPU, no API quotas for the image generation, no Automatic1111 setup nightmare.

The name is a wink at *REM rebound* — the sleep phenomenon where, after deprivation, your brain compensates with unusually vivid dreams.

![demo](docs/demo.gif)

## Quick start

```bash
git clone https://github.com/Yytsi/ReboundRem.git
cd ReboundRem
./setup.sh                          # one-time bootstrap (creates venvs, installs deps)

# Create your .env files from the templates:
cp .env.example .env                # ports
cp backend/env.example backend/.env # LLM provider
cp frontend/.env.example frontend/.env

# Edit backend/.env — set LLM_API_KEY (free Gemini key: https://aistudio.google.com/apikey)
./start.sh                          # launches all three services
# Open http://localhost:5173
```

First run downloads the Stable Diffusion 1.5 model (~4GB) into `~/.cache/huggingface/`. After that, startup is ~15s.

## Prerequisites

- **macOS on Apple Silicon** (M1/M2/M3/M4/M5). The local SD server uses MPS — Linux/Windows will work with code changes for CUDA, but isn't tested.
- **Python 3.11+**, **Node 20+**, **ffmpeg**, **~8GB free disk**.
- *(Optional)* An LLM key from any OpenAI-compatible provider — only needed for the lyrics-to-video planner, AI chat sidebar, and auto-captioning of uploaded images. Manual keyframes work without one; image morphing falls back to empty prompts if the LLM is unavailable. Free Gemini works out of the box.

`./setup.sh` checks all prerequisites and fails fast with install instructions if anything is missing.

## What it does

- **Manual keyframes** — set prompts at frame numbers, get a morph between them.
- **Image morphing** — upload two images, get a video that smoothly transitions between them.
- **Lyrics → video** — paste an SRT file, the LLM picks visually meaningful moments and generates a keyframe plan automatically. Then renders it.
- **Live AI chat sidebar** — refine prompts and creative direction with project context.

## Architecture (one paragraph)

Three local processes: a React frontend (`:5173`), a FastAPI backend (`:8000`), and a FastAPI Stable Diffusion server (`:3000`). The backend proxies generation jobs to the SD server and uses an LLM for text-only tasks (prompt planning, image description). Image generation always happens on the local SD server, so visual style stays consistent.

Full diagram and rationale in [`docs/architecture.md`](docs/architecture.md). The img2img feedback loop technique is explained in [`docs/how-it-works.md`](docs/how-it-works.md).

## LLM provider — pluggable

ReboundRem speaks the OpenAI Chat Completions protocol, so any compatible provider works. Switch by editing `backend/.env`:

```bash
# Google Gemini (default, free tier available)
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
LLM_API_KEY=AIza...
LLM_MODEL=gemini-2.0-flash

# Or LM Studio (fully local, no API key)
LLM_BASE_URL=http://localhost:1234/v1
LLM_API_KEY=lm-studio
LLM_MODEL=your-loaded-model

# Or OpenAI, Ollama, OpenRouter, Groq — see backend/env.example for more.
```

For features that read images (auto-captioning uploads, lyrics-to-video re-captioning), both the model and the endpoint need to support OpenAI's vision input format (`image_url` content blocks). This is part of the OpenAI Chat Completions spec, but not every "OpenAI-compatible" server implements it — Gemini, OpenAI, and OpenRouter do; older Ollama builds and non-vision LM Studio models don't. Text-only features work on any compliant endpoint.

## Configuration

Config lives in three `.env` files. None of them have silent defaults — if a required variable is missing, the affected process refuses to start with a clear error pointing at the file to edit. `./setup.sh` scaffolds them from the `*.example` templates on first run; `./start.sh` is the orchestrator that owns ports and stitches services together.

### Root `.env` — topology (ports)

Owned by `start.sh`. Cross-service URLs are derived from these and injected into each subprocess, so they never need to be repeated.

| Variable | Purpose |
|---|---|
| `LOCAL_SERVER_PORT` | Port the SD server listens on (default template: `3000`) |
| `BACKEND_PORT`      | Port the FastAPI backend listens on (default template: `8000`) |
| `FRONTEND_PORT`     | Port the Vite dev server listens on (default template: `5173`) |

If a port is already in use, `start.sh` aborts with the holding PID and three options (kill it, override for one run via `BACKEND_PORT=8001 ./start.sh`, or edit `.env`). It deliberately does not auto-bump — silent port changes break the cross-service URL contract.

### `backend/.env` — LLM provider

| Variable | Required for | Notes |
|---|---|---|
| `GPU_SERVER_URL`  | All image generation        | Injected by `start.sh` from `LOCAL_SERVER_PORT`. Only set this manually if you launch the backend on its own. |
| `LLM_BASE_URL`    | LLM-touching routes         | OpenAI Chat Completions endpoint. Manual keyframes work without it. |
| `LLM_API_KEY`     | LLM-touching routes         | Free Gemini key: <https://aistudio.google.com/apikey> |
| `LLM_MODEL`       | LLM-touching routes         | Model name passed to chat completions. |
| `LLM_IMAGE_MODEL` | Lyrics → video pipeline     | Currently Gemini-only (uses Gemini's native API for image gen). If `LLM_API_KEY` points elsewhere, this feature fails — manual keyframes still work. |

### `frontend/.env` — backend URL

| Variable | Purpose |
|---|---|
| `VITE_BACKEND_URL` | Where the frontend sends API calls. Injected by `start.sh` from `BACKEND_PORT`. Only set this manually if you run `npm run dev` directly. |

## Repo layout

```
ReboundRem/
├── README.md                   you are here
├── setup.sh                    one-time bootstrap
├── start.sh                    launches all three services
├── backend/                    FastAPI proxy + LLM adapter
│   ├── main.py                 API routes
│   ├── llm.py                  OpenAI-compatible LLM adapter
│   ├── deforum_client.py       HTTP client for the local SD server
│   ├── motion_presets.py       per-frame schedule generators
│   ├── prompt_planner.py       lyrics → keyframe plan
│   ├── srt_pipeline.py         SRT → keyframe images pipeline
│   ├── style_presets.py        SD 1.5 style suffixes
│   └── env.example             template for backend/.env
├── local_server/
│   └── server.py               SD 1.5 + LCM LoRA, runs on MPS
├── frontend/                   React + Vite UI
└── docs/
    ├── architecture.md
    ├── architecture.d2         D2 source for the diagram
    └── how-it-works.md         the img2img feedback loop technique
```

## License

MIT — see [LICENSE](LICENSE).
