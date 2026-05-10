"""Client for the local Stable Diffusion server."""

import httpx
from config import GPU_SERVER_URL

TIMEOUT = httpx.Timeout(60.0, connect=10.0)


def _base_url() -> str:
    return GPU_SERVER_URL.rstrip("/")


async def check_health() -> bool:
    """Check if the GPU server is reachable."""
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            resp = await client.get(f"{_base_url()}/health")
            return resp.status_code == 200
    except Exception:
        return False


async def submit_job(payload: dict) -> dict:
    """Submit a generation job to the GPU server."""
    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        resp = await client.post(f"{_base_url()}/generate", json=payload)
        resp.raise_for_status()
        return resp.json()


async def get_job_status(job_id: str) -> dict:
    """Poll the status of a job."""
    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        resp = await client.get(f"{_base_url()}/job/{job_id}")
        resp.raise_for_status()
        return resp.json()


async def get_video_bytes(job_id: str) -> bytes:
    """Download the generated video."""
    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0)) as client:
        resp = await client.get(f"{_base_url()}/video/{job_id}")
        resp.raise_for_status()
        return resp.content


async def get_last_frame_bytes(job_id: str) -> bytes:
    """Download the last generated frame for a completed job."""
    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0)) as client:
        resp = await client.get(f"{_base_url()}/frame/{job_id}/last")
        resp.raise_for_status()
        return resp.content


async def submit_morph_between(payload: dict) -> dict:
    """Submit a morph-between job to the GPU server."""
    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        resp = await client.post(f"{_base_url()}/morph-between", json=payload)
        resp.raise_for_status()
        return resp.json()


async def submit_txt2img(payload: dict) -> dict:
    """Generate a single image via txt2img on the local server."""
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0)) as client:
        resp = await client.post(f"{_base_url()}/txt2img", json=payload)
        resp.raise_for_status()
        return resp.json()


async def cancel_job(job_id: str) -> dict:
    """Cancel a running job on the GPU server."""
    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        resp = await client.post(f"{_base_url()}/job/{job_id}/cancel")
        resp.raise_for_status()
        return resp.json()
