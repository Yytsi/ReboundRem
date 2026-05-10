const DB_NAME = "reboundrem";
const DB_VERSION = 1;
const STORE_NAME = "projects";
const AUTOSAVE_KEY = "autosave";

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function blobToBase64(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(dataUrl) {
  const [header, b64] = dataUrl.split(",");
  const mime = header.match(/:(.*?);/)?.[1] || "image/png";
  const bytes = atob(b64);
  const arr = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

export async function saveProject({
  keyframes,
  segmentSettings,
  segmentState,
  fps,
  globalPreset,
  keyframeCounter,
}) {
  // Serialize keyframe images
  const serializedKeyframes = await Promise.all(
    keyframes.map(async (kf) => ({
      ...kf,
      image: kf.image ? await blobToBase64(kf.image) : null,
    }))
  );

  // Strip non-serializable data from segment state (keep job IDs, status, video URLs)
  const serializedSegmentState = {};
  for (const [id, state] of Object.entries(segmentState)) {
    serializedSegmentState[id] = {
      status: state.status,
      jobId: state.jobId || null,
      videoUrl: state.videoUrl || null,
      progress: state.progress || 0,
      totalFrames: state.totalFrames || 0,
      stale: state.stale || false,
      error: state.error || null,
    };
  }

  const project = {
    keyframes: serializedKeyframes,
    segmentSettings,
    segmentState: serializedSegmentState,
    fps,
    globalPreset,
    keyframeCounter,
    savedAt: Date.now(),
  };

  try {
    const db = await openDB();
    await idbPut(db, AUTOSAVE_KEY, project);
    db.close();
  } catch (err) {
    console.error("Auto-save failed:", err);
  }
}

export async function loadProject() {
  try {
    const db = await openDB();
    const project = await idbGet(db, AUTOSAVE_KEY);
    db.close();

    if (!project) return null;

    // Deserialize keyframe images
    project.keyframes = project.keyframes.map((kf) => ({
      ...kf,
      image: kf.image ? base64ToBlob(kf.image) : null,
    }));

    return project;
  } catch (err) {
    console.error("Auto-load failed:", err);
    return null;
  }
}
