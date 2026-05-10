"""Gemini image generation. Uses Gemini's native generateContent endpoint
directly (not OpenAI-compat), since OpenAI's images API isn't supported
by Gemini's compat layer for the image models.

Requires LLM_API_KEY to be a Gemini key and LLM_IMAGE_MODEL to be set."""

from __future__ import annotations

import httpx

from config import llm_api_key, llm_image_model

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models"


def _aspect_ratio(width: int, height: int) -> str:
    if width == height:
        return "1:1"
    if width > height:
        return "16:9" if width / height >= 1.5 else "4:3"
    return "9:16" if height / width >= 1.5 else "3:4"


async def generate_image(prompt: str, width: int, height: int) -> str:
    """Generate one image. Returns base64-encoded PNG (no data URL prefix)."""
    model = llm_image_model()
    url = f"{GEMINI_BASE}/{model}:generateContent"
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
            "imageConfig": {"aspectRatio": _aspect_ratio(width, height)},
        },
    }
    async with httpx.AsyncClient(timeout=120) as client:
        resp = await client.post(
            url,
            headers={"x-goog-api-key": llm_api_key(), "Content-Type": "application/json"},
            json=payload,
        )
    if resp.status_code != 200:
        raise RuntimeError(
            f"Gemini image gen failed ({resp.status_code}): {resp.text[:300]}"
        )

    body = resp.json()
    parts = body["candidates"][0]["content"]["parts"]
    for part in parts:
        data = part.get("inlineData") or part.get("inline_data")
        if data and data.get("data"):
            return data["data"]

    raise RuntimeError(f"Gemini response had no image part: {parts}")
