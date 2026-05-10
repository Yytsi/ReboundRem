const BACKEND_URL = import.meta.env.VITE_BACKEND_URL;
if (!BACKEND_URL) {
  throw new Error(
    "Missing VITE_BACKEND_URL. Launch the frontend via ./start.sh, " +
      "or set VITE_BACKEND_URL in frontend/.env when running `npm run dev` directly."
  );
}
const API_BASE = `${BACKEND_URL.replace(/\/$/, "")}/api`;

export async function checkHealth() {
  const res = await fetch(`${API_BASE}/health`);
  return res.json();
}

export async function submitGeneration({
  startImage,
  animationPrompts,
  maxFrames,
  fps,
  motionPreset,
}) {
  const formData = new FormData();
  formData.append("animation_prompts", JSON.stringify(animationPrompts));
  formData.append("max_frames", maxFrames);
  formData.append("fps", fps);
  formData.append("motion_preset", motionPreset || "default");

  if (startImage) {
    formData.append("start_image", startImage);
  }

  const res = await fetch(`${API_BASE}/generate`, {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.detail || "Generation failed");
  }

  return res.json();
}

export async function pollJob(jobId) {
  const res = await fetch(`${API_BASE}/job/${jobId}`);
  return res.json();
}

export async function cancelJob(jobId) {
  const res = await fetch(`${API_BASE}/job/${jobId}/cancel`, { method: "POST" });
  return res.json();
}

export function getVideoUrl(jobId) {
  return `${API_BASE}/video/${jobId}`;
}

export async function generatePlan({ lyrics, fps, styleHint }) {
  const res = await fetch(`${API_BASE}/generate-plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lyrics, fps, style_hint: styleHint || "" }),
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.detail || "Plan generation failed");
  }

  return res.json();
}

export async function stitchVideos(jobIds) {
  const res = await fetch(`${API_BASE}/stitch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ job_ids: jobIds }),
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.detail || "Stitching failed");
  }

  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function* streamChat({ messages, context }) {
  const res = await fetch(`${API_BASE}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages, context }),
  });

  if (!res.ok) {
    let detail = "Chat request failed";
    try {
      const err = await res.json();
      detail = err.detail || detail;
    } catch {
      // non-JSON error
    }
    throw new Error(detail);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (line.startsWith("data: ")) {
        const data = line.slice(6).trim();
        if (data === "[DONE]") return;
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) throw new Error(parsed.error);
          if (parsed.text) yield parsed.text;
        } catch (e) {
          if (e.message && !e.message.includes("JSON")) throw e;
        }
      }
    }
  }
}

export async function submitMorphImages({
  imageA,
  imageB,
  numFrames,
  fps,
  creativity,
  motionPreset,
  width,
  height,
  seed,
}) {
  const formData = new FormData();
  formData.append("image_a", imageA);
  formData.append("image_b", imageB);
  formData.append("num_frames", numFrames || 30);
  formData.append("fps", fps || 12);
  formData.append("creativity", creativity ?? 0.35);
  formData.append("motion_preset", motionPreset || "evolve");
  if (width) formData.append("width", width);
  if (height) formData.append("height", height);
  if (seed != null) formData.append("seed", seed);

  const res = await fetch(`${API_BASE}/morph-images`, {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.detail || "Morph generation failed");
  }

  return res.json();
}

export async function describeImages(files) {
  const formData = new FormData();
  for (const file of files) {
    formData.append("images", file);
  }

  const res = await fetch(`${API_BASE}/describe-images`, {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.detail || "Image description failed");
  }

  return res.json();
}

export async function srtToKeyframes({ srtText, fps, style, width, height, seed }) {
  const res = await fetch(`${API_BASE}/srt-to-keyframes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      srt_text: srtText,
      fps,
      style: style || "cartoon",
      width: width || 512,
      height: height || 512,
      seed: seed ?? 42,
    }),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.detail || "SRT to keyframes failed");
  }
  return res.json();
}

export async function getStylePresets() {
  const res = await fetch(`${API_BASE}/style-presets`);
  return res.json();
}

export async function getLastFrameBlob(jobId) {
  const res = await fetch(`${API_BASE}/frame/${jobId}/last`);
  if (!res.ok) {
    let detail = "Failed to fetch last frame";
    try {
      const err = await res.json();
      detail = err.detail || detail;
    } catch {
      // Non-JSON error response.
    }
    throw new Error(detail);
  }
  return res.blob();
}
