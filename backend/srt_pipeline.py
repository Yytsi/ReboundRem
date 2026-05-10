"""SRT → keyframe images: parse SRT, pick moments via LLM, render images via local SD."""

import json
import re

from gemini_image import generate_image
from llm import chat
from style_presets import build_image_prompt


def parse_srt(srt_text: str) -> list[dict]:
    """Parse SRT format into list of {index, start_seconds, end_seconds, text}."""
    entries = []
    blocks = re.split(r"\n\s*\n", srt_text.strip())

    for block in blocks:
        lines = block.strip().split("\n")
        if len(lines) < 3:
            continue

        ts_match = re.match(
            r"(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})",
            lines[1].strip(),
        )
        if not ts_match:
            continue

        g = ts_match.groups()
        start_s = int(g[0]) * 3600 + int(g[1]) * 60 + int(g[2]) + int(g[3]) / 1000
        end_s = int(g[4]) * 3600 + int(g[5]) * 60 + int(g[6]) + int(g[7]) / 1000

        text = " ".join(lines[2:]).strip()
        text = re.sub(r"<[^>]+>", "", text)

        entries.append({
            "index": len(entries),
            "start_seconds": start_s,
            "end_seconds": end_s,
            "text": text,
        })

    return entries


ANALYZE_SYSTEM_PROMPT = """\
You are a music video director. Given song lyrics with timestamps, pick 10-15 key visual moments \
for a morphing animation video.

For each moment, write a SHORT scene description (8-12 words max) describing ONLY the visual scene. \
Do NOT include any style tags — those are added separately.

RULES:
- Pick moments where the mood, imagery, or energy in the lyrics shifts
- First moment MUST be at or near 0 seconds
- Space moments roughly evenly, every 5-15 seconds of song
- Scene descriptions must be visually concrete: "dark rainy city street with neon reflections", \
not "sadness" or "feeling lost"
- Good subjects: landscapes, skies, water, fire, flowers, forests, mountains, city views, \
abstract colors, textures, silhouettes
- Neighboring scenes should share visual elements for smooth morphing
- Change one thing at a time: color OR subject OR lighting, not all at once

For the motion preset, pick one per transition:
- "evolve" — smooth, steady transformation (use for 80% of transitions)
- "evolve-pulse" — rhythmic, energetic (use for chorus/high-energy sections)

OUTPUT: JSON object with a single "moments" key whose value is an array of \
{"timestamp_seconds": float, "scene_description": string, "preset": string}.
"""


async def analyze_lyrics(srt_entries: list[dict], fps: int) -> list[dict]:
    """Call the LLM to pick key moments from lyrics and generate scene descriptions."""
    lyrics_text = "\n".join(
        f"[{e['start_seconds']:.1f}s] {e['text']}" for e in srt_entries
    )

    total_duration = max(e["end_seconds"] for e in srt_entries) if srt_entries else 60

    user_msg = (
        f"FPS: {fps}\n"
        f"Total duration: {total_duration:.1f}s\n\n"
        f"LYRICS:\n{lyrics_text}"
    )

    text = await chat(
        messages=[
            {"role": "system", "content": ANALYZE_SYSTEM_PROMPT},
            {"role": "user", "content": user_msg},
        ],
        temperature=0.7,
        response_format={"type": "json_object"},
    )

    data = json.loads(text)
    moments = data.get("moments", []) if isinstance(data, dict) else data
    moments.sort(key=lambda m: m["timestamp_seconds"])

    if not moments or moments[0]["timestamp_seconds"] > 1.0:
        moments.insert(0, {
            "timestamp_seconds": 0.0,
            "scene_description": moments[0]["scene_description"] if moments else "calm landscape",
            "preset": "evolve",
        })

    for m in moments:
        m["frame"] = round(m["timestamp_seconds"] * fps)

    return moments


async def generate_keyframe_images(
    moments: list[dict],
    style_name: str,
    width: int = 512,
    height: int = 512,
) -> list[dict]:
    """Render each keyframe image via Gemini image gen."""
    results = []

    for i, moment in enumerate(moments):
        prompt = build_image_prompt(moment["scene_description"], style_name)

        print(f"  Generating image {i + 1}/{len(moments)}: {prompt[:80]}...")

        try:
            image_b64 = await generate_image(prompt, width, height)
        except Exception as e:
            print(f"  WARNING: Gemini image gen failed for keyframe {i + 1}: {e}")
            continue

        results.append({
            "frame": moment["frame"],
            "timestamp_seconds": moment["timestamp_seconds"],
            "scene_description": moment["scene_description"],
            "prompt": prompt,
            "preset": moment.get("preset", "evolve"),
            "image_base64": image_b64,
        })

        print(f"  Generated keyframe {i + 1}/{len(moments)}: frame {moment['frame']} — {moment['scene_description']}")

    return results
