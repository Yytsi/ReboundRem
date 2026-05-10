"""Unified LLM adapter — OpenAI SDK with configurable base_url.

Works with any provider that speaks the OpenAI Chat Completions protocol:
OpenAI, Google Gemini, LM Studio, Ollama, OpenRouter, Groq, Together, Fireworks.
See env.example for provider URLs.
"""

from __future__ import annotations

import base64
from typing import AsyncIterator

from openai import AsyncOpenAI

from config import llm_api_key, llm_base_url, llm_model


def _client() -> AsyncOpenAI:
    return AsyncOpenAI(
        api_key=llm_api_key(),
        base_url=llm_base_url(),
    )


async def chat(
    messages: list[dict],
    *,
    model: str | None = None,
    temperature: float = 0.7,
    response_format: dict | None = None,
) -> str:
    """Single-shot chat completion. Returns the assistant's text."""
    resp = await _client().chat.completions.create(
        model=model or llm_model(),
        messages=messages,
        temperature=temperature,
        response_format=response_format,
    )
    return resp.choices[0].message.content or ""


async def chat_stream(
    messages: list[dict],
    *,
    model: str | None = None,
    temperature: float = 0.7,
) -> AsyncIterator[str]:
    """Stream chat completion. Yields text chunks as they arrive."""
    stream = await _client().chat.completions.create(
        model=model or llm_model(),
        messages=messages,
        temperature=temperature,
        stream=True,
    )
    async for chunk in stream:
        if chunk.choices:
            delta = chunk.choices[0].delta.content
            if delta:
                yield delta


def image_part(image_bytes: bytes, mime: str = "image/jpeg") -> dict:
    """Build a multimodal image content block for vision inputs."""
    b64 = base64.b64encode(image_bytes).decode("ascii")
    return {
        "type": "image_url",
        "image_url": {"url": f"data:{mime};base64,{b64}"},
    }


def text_part(text: str) -> dict:
    return {"type": "text", "text": text}
