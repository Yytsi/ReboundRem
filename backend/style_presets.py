"""Style presets — SD 1.5 prompt suffixes appended to scene descriptions."""

STYLE_PRESETS = {
    "cartoon": {
        "label": "Cartoon",
        "prompt_suffix": "cartoon illustration, bold outlines, vibrant colors, flat shading, clean linework, digital art",
    },
    "anime": {
        "label": "Anime",
        "prompt_suffix": "anime art style, soft lighting, vibrant colors, cel shading, detailed",
    },
    "watercolor": {
        "label": "Watercolor",
        "prompt_suffix": "watercolor painting, soft washes, wet edges, paper texture, delicate colors, artistic",
    },
    "oil-painting": {
        "label": "Oil Painting",
        "prompt_suffix": "oil painting, thick brushstrokes, rich colors, canvas texture, classical style",
    },
    "cinematic": {
        "label": "Cinematic",
        "prompt_suffix": "cinematic photograph, cinematic lighting, film grain, dramatic mood, photorealistic, high detail",
    },
    "psychedelic": {
        "label": "Psychedelic",
        "prompt_suffix": "psychedelic art, swirling colors, kaleidoscopic patterns, neon, fractal, vivid",
    },
}


def build_image_prompt(scene_description: str, style_name: str) -> str:
    """Build an SD 1.5 prompt: scene tags first, then style tags."""
    style = STYLE_PRESETS.get(style_name, STYLE_PRESETS["cartoon"])
    return f"{scene_description}, {style['prompt_suffix']}"
