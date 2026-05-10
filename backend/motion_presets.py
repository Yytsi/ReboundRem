"""Motion preset definitions — schedule templates for per-frame interpolation.

Zoom compounds exponentially: 1.01^264 = 13.7x (destroys the image).
So we compute zoom per frame from a desired TOTAL zoom over the segment:
  zoom_per_frame = total_zoom ^ (1/n)

Strength tuned for num_inference_steps=40 with DPM++ 2M:
  actual_steps = steps * strength → need ~20+ actual steps
  0.50 * 40 = 20 steps (gentle)
  0.55 * 40 = 22 steps (moderate)
  0.62 * 40 = 25 steps (aggressive)
"""

import math


def _zoom(total_zoom: float, n: int) -> float:
    """Compute per-frame zoom factor from desired total zoom over n frames."""
    if n <= 0:
        return 1.0
    return round(total_zoom ** (1 / n), 6)


def _fmt(v: float) -> str:
    """Format a float for schedule strings, stripping trailing zeros."""
    return f"{v:.6f}".rstrip("0").rstrip(".")


PRESETS = {
    "default": {
        "label": "Default",
        "description": "Gentle in-place transformation, steady and smooth",
        "schedules": lambda n: {
            # Total zoom: ~1.3x over the segment, regardless of length
            "zoom": f"0:({_fmt(_zoom(1.3, n))})",
            "strength": "0:(0.50)",
            "angle": "0:(0.0)",
            "translation_x": "0:(0.0)",
            "translation_y": "0:(0.0)",
        },
    },
    "evolve": {
        "label": "Evolve",
        "description": "Gentle in-place transformation, steady and smooth",
        "schedules": lambda n: {
            "zoom": f"0:({_fmt(_zoom(1.3, n))})",
            "strength": "0:(0.50)",
            "angle": "0:(0.0)",
            "translation_x": "0:(0.0)",
            "translation_y": "0:(0.0)",
        },
    },
    "evolve-pulse": {
        "label": "Evolve Pulse",
        "description": "Evolve with rhythmic breathing — strength and zoom oscillate",
        "schedules": lambda n: {
            # Zoom pulses between base and 2x base
            "zoom": (
                f"0:({_fmt(_zoom(1.3, n))}), "
                f"{n//4}:({_fmt(_zoom(1.6, n))}), "
                f"{n//2}:({_fmt(_zoom(1.3, n))}), "
                f"{3*n//4}:({_fmt(_zoom(1.6, n))}), "
                f"{n}:({_fmt(_zoom(1.3, n))})"
            ),
            "strength": f"0:(0.50), {n//4}:(0.62), {n//2}:(0.50), {3*n//4}:(0.62), {n}:(0.50)",
            "angle": "0:(0.0)",
            "translation_x": "0:(0.0)",
            "translation_y": "0:(0.0)",
        },
    },
    "fly-through": {
        "label": "Fly-Through",
        "description": "Strong steady zoom creating tunnel/fly-through effect",
        "schedules": lambda n: {
            # Total zoom: ~3x — aggressive but intentional tunnel effect
            "zoom": f"0:({_fmt(_zoom(3.0, n))}), {n}:({_fmt(_zoom(3.0, n))})",
            "strength": f"0:(0.55), {n}:(0.55)",
            "angle": "0:(0.0)",
            "translation_x": "0:(0.0)",
            "translation_y": "0:(0.0)",
        },
    },
    "shapes-kaleidoscope": {
        "label": "Kaleidoscope",
        "description": "Rotation + zoom creating kaleidoscopic patterns",
        "schedules": lambda n: {
            "zoom": (
                f"0:({_fmt(_zoom(1.5, n))}), "
                f"{n//2}:(1.0), "
                f"{n}:({_fmt(_zoom(1.5, n))})"
            ),
            "strength": f"0:(0.55), {n}:(0.55)",
            # Rotation: ~1 degree per frame regardless of length
            "angle": f"0:(1.0), {n}:(1.0)",
            "translation_x": "0:(0.0)",
            "translation_y": "0:(0.0)",
        },
    },
    "move-warp": {
        "label": "Move Warp",
        "description": "Flowing horizontal movement with warping",
        "schedules": lambda n: {
            "zoom": (
                f"0:({_fmt(_zoom(1.3, n))}), "
                f"{n//2}:({_fmt(_zoom(1.5, n))}), "
                f"{n}:({_fmt(_zoom(1.3, n))})"
            ),
            "strength": f"0:(0.52), {n//2}:(0.60), {n}:(0.52)",
            "angle": f"0:(0.0), {n//2}:(0.3), {n}:(0.0)",
            "translation_x": f"0:(1.5), {n}:(1.5)",
            "translation_y": "0:(0.0)",
        },
    },
    "drift": {
        "label": "Drift",
        "description": "Slow contemplative pan with subtle evolution",
        "schedules": lambda n: {
            "zoom": f"0:({_fmt(_zoom(1.1, n))}), {n}:({_fmt(_zoom(1.1, n))})",
            "strength": f"0:(0.48), {n}:(0.48)",
            "angle": "0:(0.15)",
            "translation_x": f"0:(0.8), {n}:(0.8)",
            "translation_y": "0:(0.0)",
        },
    },
}


def expand_preset(preset_name: str, num_frames: int) -> dict[str, str]:
    """Expand a preset name into schedule strings for the given frame count.

    Returns dict with keys: zoom_schedule, strength_schedule, angle_schedule,
    translation_x_schedule, translation_y_schedule.
    """
    preset = PRESETS.get(preset_name)
    if not preset:
        preset = PRESETS["default"]

    schedules = preset["schedules"](num_frames)
    return {
        "zoom_schedule": schedules["zoom"],
        "strength_schedule": schedules["strength"],
        "angle_schedule": schedules["angle"],
        "translation_x_schedule": schedules["translation_x"],
        "translation_y_schedule": schedules["translation_y"],
    }
