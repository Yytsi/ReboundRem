import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  checkHealth,
  submitGeneration,
  submitMorphImages,
  describeImages,
  srtToKeyframes,
  pollJob,
  cancelJob,
  getVideoUrl,
  getLastFrameBlob,
  generatePlan,
  stitchVideos,
  streamChat,
} from "./api";
import { saveProject, loadProject } from "./projectStore";
import "./App.css";

const FRAME_PRESETS = [15, 20, 30, 45, 60];

const MOTION_PRESETS = {
  default:              { label: "Default" },
  evolve:               { label: "Evolve" },
  "evolve-pulse":       { label: "Evolve Pulse" },
  "fly-through":        { label: "Fly-Through" },
  "shapes-kaleidoscope": { label: "Kaleidoscope" },
  "move-warp":          { label: "Move Warp" },
  drift:                { label: "Drift" },
};

const STYLE_PRESETS = {
  cartoon:       { label: "Cartoon" },
  anime:         { label: "Anime" },
  watercolor:    { label: "Watercolor" },
  "oil-painting": { label: "Oil Painting" },
  cinematic:     { label: "Cinematic" },
  psychedelic:   { label: "Psychedelic" },
};

const DEBUG_PRESETS = [
  {
    name: "Landscape Evolve (264f)",
    keyframes: [
      { frame: 0, prompt: "green meadow, bright rainbow, blue sky with clouds, sunlit trees, oil painting, high quality" },
      { frame: 132, prompt: "green meadow, fading rainbow, golden sunset sky, warm light on trees, oil painting, high quality" },
      { frame: 264, prompt: "dark meadow, stars appearing, deep purple twilight sky, silhouette trees, oil painting, high quality" },
    ],
    motionPreset: "evolve",
  },
  {
    name: "Landscape Pulse (264f)",
    keyframes: [
      { frame: 0, prompt: "green meadow, bright rainbow, blue sky, sunlit trees, oil painting, high quality" },
      { frame: 88, prompt: "green meadow, soft mist rising, warm pink sky, glowing light, oil painting, high quality" },
      { frame: 176, prompt: "green meadow, golden hour, orange and purple sky, long shadows, oil painting, high quality" },
      { frame: 264, prompt: "green meadow, blue dusk, first stars, cool blue tones, oil painting, high quality" },
    ],
    motionPreset: "evolve-pulse",
  },
  {
    name: "Ocean Drift (264f)",
    keyframes: [
      { frame: 0, prompt: "calm ocean surface, golden hour, warm light on water, distant horizon, cinematic, detailed" },
      { frame: 132, prompt: "calm ocean surface, deep blue twilight, soft reflections, distant horizon, cinematic, detailed" },
      { frame: 264, prompt: "calm ocean surface, moonlight silver reflections, dark sky, stars, cinematic, detailed" },
    ],
    motionPreset: "drift",
  },
  {
    name: "Forest Fly-Through (120f)",
    keyframes: [
      { frame: 0, prompt: "dense forest path, green canopy, sunbeams through trees, mystical fog, cinematic lighting" },
      { frame: 60, prompt: "forest path opening, brighter light ahead, golden rays, green leaves, cinematic lighting" },
      { frame: 120, prompt: "forest clearing, bright golden light, open sky through trees, warm atmosphere, cinematic lighting" },
    ],
    motionPreset: "fly-through",
  },
  {
    name: "Abstract Kaleidoscope (120f)",
    keyframes: [
      { frame: 0, prompt: "geometric mandala pattern, deep blue and gold, symmetrical, sacred geometry, abstract art" },
      { frame: 60, prompt: "geometric mandala pattern, warm red and orange, symmetrical, flowing shapes, abstract art" },
      { frame: 120, prompt: "geometric mandala pattern, purple and teal, symmetrical, crystalline forms, abstract art" },
    ],
    motionPreset: "shapes-kaleidoscope",
  },
  {
    name: "City Move-Warp (180f)",
    keyframes: [
      { frame: 0, prompt: "city skyline at dusk, warm amber lights, reflections on river, cinematic, detailed" },
      { frame: 90, prompt: "city skyline at night, blue and pink neon glow, reflections on river, cinematic, detailed" },
      { frame: 180, prompt: "city skyline late night, deep blue darkness, scattered lights, reflections on river, cinematic, detailed" },
    ],
    motionPreset: "move-warp",
  },
  {
    name: "Quick Evolve (30f)",
    keyframes: [
      { frame: 0, prompt: "misty mountain lake, blue morning light, pine trees reflection, fog, oil painting, serene" },
      { frame: 30, prompt: "misty mountain lake, golden sunrise glow, pine trees reflection, clearing fog, oil painting, serene" },
    ],
    motionPreset: "evolve",
  },
];

function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderMarkdown(text) {
  if (!text) return "";
  const parts = text.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part) => {
      if (part.startsWith("```") && part.endsWith("```")) {
        const inner = part.slice(3, -3);
        const nl = inner.indexOf("\n");
        const code = nl >= 0 ? inner.slice(nl + 1) : inner;
        return `<pre class="chat-code-block"><code>${escapeHtml(code)}</code></pre>`;
      }
      let html = escapeHtml(part);
      html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      html = html.replace(/(?<!\*)\*(.+?)\*(?!\*)/g, "<em>$1</em>");
      html = html.replace(/`([^`]+)`/g, '<code class="chat-inline-code">$1</code>');
      html = html.replace(/\n/g, "<br>");
      return html;
    })
    .join("");
}

const CHATS_KEY = "reboundrem-chats";
const ACTIVE_CHAT_KEY = "reboundrem-active-chat";

function loadChats() {
  try {
    const saved = localStorage.getItem(CHATS_KEY);
    return saved ? JSON.parse(saved) : [];
  } catch {
    return [];
  }
}

function saveChats(chats) {
  try {
    localStorage.setItem(CHATS_KEY, JSON.stringify(chats));
  } catch {
    // localStorage full or unavailable
  }
}

function loadActiveChatId() {
  try {
    return localStorage.getItem(ACTIVE_CHAT_KEY) || null;
  } catch {
    return null;
  }
}

function saveActiveChatId(id) {
  try {
    if (id) localStorage.setItem(ACTIVE_CHAT_KEY, id);
    else localStorage.removeItem(ACTIVE_CHAT_KEY);
  } catch {
    // ignore
  }
}

function createKeyframe(id, frame, prompt = "", image = null) {
  return { id, frame, prompt, image }; // image: File/Blob or null
}

function buildSegments(keyframes) {
  const sorted = [...keyframes].sort((a, b) => a.frame - b.frame || a.id.localeCompare(b.id));
  const segments = [];

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const start = sorted[i];
    const end = sorted[i + 1];
    segments.push({
      id: `${start.id}:${end.id}`,
      index: i,
      start,
      end,
      length: end.frame - start.frame,
    });
  }

  return { sorted, segments };
}

function segmentStatusLabel(segmentState) {
  if (!segmentState) return "Not generated";
  if (segmentState.status === "running") {
    const progress = segmentState.totalFrames
      ? ` (${segmentState.progress || 0}/${segmentState.totalFrames})`
      : "";
    return `Generating${progress}`;
  }
  if (segmentState.status === "ready" && segmentState.stale) return "Stale";
  if (segmentState.status === "ready") return "Ready";
  if (segmentState.status === "error") return "Failed";
  return "Not generated";
}

function getSegmentStatusClass(state) {
  if (!state) return "status-empty";
  if (state.status === "running") return "status-running";
  if (state.status === "ready" && state.stale) return "status-stale";
  if (state.status === "ready") return "status-ready";
  if (state.status === "error") return "status-error";
  return "status-empty";
}

export default function App() {
  const keyframeCounter = useRef(3);
  const aliveRef = useRef(true);

  const [connected, setConnected] = useState(null);
  const [startImage, setStartImage] = useState(null);
  const [startImagePreview, setStartImagePreview] = useState(null);

  const [keyframes, setKeyframes] = useState([
    createKeyframe("kf-1", 0, ""),
    createKeyframe("kf-2", 30, ""),
  ]);

  const [defaultStep, setDefaultStep] = useState(30);
  const [customStep, setCustomStep] = useState(30);

  const [fps, setFps] = useState(12);
  const [globalPreset, setGlobalPreset] = useState("default");

  const [segmentSettings, setSegmentSettings] = useState({}); // per-segment preset overrides
  const [segmentState, setSegmentState] = useState({});
  const [selectedSegmentId, setSelectedSegmentId] = useState(null);
  const [selectedKeyframeId, setSelectedKeyframeId] = useState("kf-1");
  const [globalError, setGlobalError] = useState(null);
  const [activeTab, setActiveTab] = useState("keyframe");
  const [playMode, setPlayMode] = useState("segment"); // "segment" | "all"
  const [playAllIndex, setPlayAllIndex] = useState(0);
  const videoRef = useRef(null);
  const timelineScrollRef = useRef(null);
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [stitchedUrl, setStitchedUrl] = useState(null);
  const [stitching, setStitching] = useState(false);
  const [autoContinue, setAutoContinue] = useState(false);
  const autoContinueRef = useRef(false);
  const generateNextSegmentRef = useRef(null);

  const [showDebug, setShowDebug] = useState(false);

  const [chatOpen, setChatOpen] = useState(false);
  const [chats, setChats] = useState(loadChats);
  const [activeChatId, setActiveChatId] = useState(loadActiveChatId);
  const [chatInput, setChatInput] = useState("");
  const [chatStreaming, setChatStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [showChatList, setShowChatList] = useState(false);
  const [editingChatId, setEditingChatId] = useState(null);
  const [editingChatName, setEditingChatName] = useState("");
  const chatMessagesRef = useRef(null);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) || null,
    [chats, activeChatId]
  );

  const [showImportImages, setShowImportImages] = useState(false);
  const [importImageFiles, setImportImageFiles] = useState([]); // File[]
  const [importImagePreviews, setImportImagePreviews] = useState([]); // URL[]
  const [importImageSpacing, setImportImageSpacing] = useState(30);
  const [importImageLoading, setImportImageLoading] = useState(false);
  const [importImageError, setImportImageError] = useState(null);

  const [showMorph, setShowMorph] = useState(false);
  const [morphImageA, setMorphImageA] = useState(null);
  const [morphImageB, setMorphImageB] = useState(null);
  const [morphPreviewA, setMorphPreviewA] = useState(null);
  const [morphPreviewB, setMorphPreviewB] = useState(null);
  const [morphFrames, setMorphFrames] = useState(30);
  const [morphCreativity, setMorphCreativity] = useState(0.35);
  const [morphPreset, setMorphPreset] = useState("evolve");
  const [morphStatus, setMorphStatus] = useState("idle"); // idle | running | ready | error
  const [morphProgress, setMorphProgress] = useState(0);
  const [morphTotalFrames, setMorphTotalFrames] = useState(0);
  const [morphVideoUrl, setMorphVideoUrl] = useState(null);
  const [morphError, setMorphError] = useState(null);
  const [morphPromptA, setMorphPromptA] = useState("");
  const [morphPromptB, setMorphPromptB] = useState("");

  // Import / plan state
  const [showImport, setShowImport] = useState(false);
  const [importLyrics, setImportLyrics] = useState("");
  const [importStyle, setImportStyle] = useState("");
  const [importPlan, setImportPlan] = useState(null); // generated plan array
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState(null);

  const [showSrtPipeline, setShowSrtPipeline] = useState(false);
  const [srtText, setSrtText] = useState("");
  const [srtStyle, setSrtStyle] = useState("cartoon");
  const [srtResult, setSrtResult] = useState(null);
  const [srtLoading, setSrtLoading] = useState(false);
  const [srtError, setSrtError] = useState(null);

  const { sorted: sortedKeyframes, segments } = useMemo(() => buildSegments(keyframes), [keyframes]);

  const selectedSegment = useMemo(
    () => segments.find((segment) => segment.id === selectedSegmentId) || null,
    [segments, selectedSegmentId]
  );

  const selectedSegmentState = selectedSegment ? segmentState[selectedSegment.id] : null;
  // Resolve effective preset name for a segment (per-segment > global)
  const getSegmentPreset = useCallback(
    (segmentId) => segmentSettings[segmentId] || globalPreset,
    [segmentSettings, globalPreset]
  );

  const setSegmentPreset = useCallback(
    (segmentId, presetKey) => {
      if (presetKey === globalPreset) {
        // Remove override — fall back to global
        setSegmentSettings((prev) => {
          const next = { ...prev };
          delete next[segmentId];
          return next;
        });
      } else {
        setSegmentSettings((prev) => ({
          ...prev,
          [segmentId]: presetKey,
        }));
      }
    },
    [globalPreset]
  );

  const isAnyRunning = useMemo(
    () => Object.values(segmentState).some((item) => item?.status === "running"),
    [segmentState]
  );

  const [projectRestored, setProjectRestored] = useState(false);
  const saveTimerRef = useRef(null);

  // Restore on mount
  useEffect(() => {
    loadProject().then((project) => {
      if (!project) return;
      setKeyframes(project.keyframes || []);
      setSegmentSettings(project.segmentSettings || {});
      setSegmentState(project.segmentState || {});
      setFps(project.fps || 12);
      setGlobalPreset(project.globalPreset || "default");
      keyframeCounter.current = project.keyframeCounter || project.keyframes?.length + 1 || 3;
      if (project.keyframes?.length > 0) {
        setSelectedKeyframeId(project.keyframes[0].id);
      }
      setProjectRestored(true);
      setTimeout(() => setProjectRestored(false), 4000);
    });
  }, []);

  // Auto-save on changes (debounced 2s)
  useEffect(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveProject({
        keyframes,
        segmentSettings,
        segmentState,
        fps,
        globalPreset,
        keyframeCounter: keyframeCounter.current,
      });
    }, 2000);
    return () => clearTimeout(saveTimerRef.current);
  }, [keyframes, segmentSettings, segmentState, fps, globalPreset]);

  const totalFrames = useMemo(
    () => (sortedKeyframes.length > 0 ? Math.max(...sortedKeyframes.map((kf) => kf.frame)) : 0),
    [sortedKeyframes]
  );

  // Compute timeline scroll width so every segment gets at least MIN_SEGMENT_WIDTH
  const MIN_SEGMENT_WIDTH = 72;
  const timelineContentWidth = useMemo(() => {
    if (segments.length === 0 || totalFrames === 0) return null;
    const smallestFrac = Math.min(...segments.map((s) => s.length / totalFrames));
    if (smallestFrac <= 0) return null;
    const needed = MIN_SEGMENT_WIDTH / smallestFrac;
    return needed * timelineZoom;
  }, [segments, totalFrames, timelineZoom]);

  // Collect all ready segment video URLs in order for "Play All"
  const readyPlaylist = useMemo(
    () =>
      segments
        .map((seg) => ({ segment: seg, state: segmentState[seg.id] }))
        .filter(({ state }) => state?.status === "ready" && state.videoUrl)
        .map(({ segment, state }) => ({ id: segment.id, url: state.videoUrl, segment, state })),
    [segments, segmentState]
  );

  // Current video URL based on play mode
  const currentVideoUrl = useMemo(() => {
    if (playMode === "all") {
      if (stitchedUrl) return stitchedUrl;
      if (readyPlaylist.length > 0) {
        const idx = Math.min(playAllIndex, readyPlaylist.length - 1);
        return readyPlaylist[idx]?.url || null;
      }
      return null;
    }
    return selectedSegmentState?.videoUrl || null;
  }, [playMode, readyPlaylist, playAllIndex, selectedSegmentState, stitchedUrl]);

  // When a video ends in "play all" mode, advance to next segment
  const onVideoEnded = useCallback(() => {
    if (playMode !== "all") return;
    if (playAllIndex < readyPlaylist.length - 1) {
      setPlayAllIndex((i) => i + 1);
    } else {
      // Loop back to start
      setPlayAllIndex(0);
    }
  }, [playMode, playAllIndex, readyPlaylist.length]);

  // Frame-by-frame navigation
  const stepFrame = useCallback(
    (direction) => {
      const video = videoRef.current;
      if (!video) return;
      video.pause();
      const frameDuration = 1 / fps;
      video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + direction * frameDuration));
    },
    [fps]
  );

  // Stitch all ready segments into a single video
  const handleStitch = useCallback(async () => {
    if (readyPlaylist.length < 1) return;
    // Revoke previous blob URL
    if (stitchedUrl) {
      URL.revokeObjectURL(stitchedUrl);
      setStitchedUrl(null);
    }
    setStitching(true);
    setGlobalError(null);
    try {
      const jobIds = readyPlaylist.map((item) => item.state.jobId).filter(Boolean);
      if (jobIds.length === 0) throw new Error("No job IDs found for ready segments");
      const url = await stitchVideos(jobIds);
      setStitchedUrl(url);
      setPlayMode("all");
    } catch (err) {
      setGlobalError(`Stitch failed: ${err.message}`);
    } finally {
      setStitching(false);
    }
  }, [readyPlaylist, stitchedUrl]);

  // Invalidate stitched video when segments change
  useEffect(() => {
    if (stitchedUrl) {
      URL.revokeObjectURL(stitchedUrl);
      setStitchedUrl(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segmentState]);

  const markDownstreamStale = useCallback(
    (fromIndex) => {
      setSegmentState((prev) => {
        const next = { ...prev };
        for (const segment of segments) {
          if (segment.index <= fromIndex) continue;
          const current = next[segment.id];
          if (current?.status === "ready") {
            next[segment.id] = { ...current, stale: true };
          }
        }
        return next;
      });
    },
    [segments]
  );

  const markStaleFromKeyframe = useCallback((updatedKeyframes, keyframeId) => {
    const { sorted, segments: nextSegments } = buildSegments(updatedKeyframes);
    const keyframeIndex = sorted.findIndex((item) => item.id === keyframeId);
    if (keyframeIndex < 0) return;

    const staleStartIndex = Math.max(0, keyframeIndex - 1);

    setSegmentState((prev) => {
      const next = { ...prev };
      for (const segment of nextSegments) {
        if (segment.index < staleStartIndex) continue;
        const existing = next[segment.id];
        if (existing?.status === "ready") {
          next[segment.id] = { ...existing, stale: true };
        }
      }
      return next;
    });
  }, []);

  // Keep autoContinue ref in sync
  useEffect(() => {
    autoContinueRef.current = autoContinue;
  }, [autoContinue]);

  // Auto-dismiss error toast
  useEffect(() => {
    if (!globalError) return;
    const t = setTimeout(() => setGlobalError(null), 6000);
    return () => clearTimeout(t);
  }, [globalError]);

  useEffect(() => {
    let cancelled = false;

    const refreshHealth = () => {
      checkHealth()
        .then((health) => {
          if (!cancelled) setConnected(health.gpu_server);
        })
        .catch(() => {
          if (!cancelled) setConnected(false);
        });
    };

    refreshHealth();
    const interval = setInterval(refreshHealth, 2000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedSegmentId && segments.length > 0) {
      setSelectedSegmentId(segments[0].id);
      return;
    }

    if (selectedSegmentId && !segments.some((segment) => segment.id === selectedSegmentId)) {
      setSelectedSegmentId(segments[0]?.id || null);
    }
  }, [segments, selectedSegmentId]);

  // Auto-scroll timeline to selected segment
  useEffect(() => {
    if (!selectedSegmentId || !timelineScrollRef.current) return;
    const el = timelineScrollRef.current.querySelector(".tl-segment.selected");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  }, [selectedSegmentId]);

  useEffect(() => {
    saveChats(chats);
  }, [chats]);

  useEffect(() => {
    saveActiveChatId(activeChatId);
  }, [activeChatId]);

  // Auto-scroll chat messages
  useEffect(() => {
    if (chatMessagesRef.current) {
      chatMessagesRef.current.scrollTop = chatMessagesRef.current.scrollHeight;
    }
  }, [activeChat?.messages, streamingText]);

  useEffect(() => {
    const activeIds = new Set(segments.map((segment) => segment.id));
    setSegmentState((prev) => {
      const next = {};
      for (const [id, value] of Object.entries(prev)) {
        if (activeIds.has(id)) next[id] = value;
      }
      return next;
    });
    setSegmentSettings((prev) => {
      const next = {};
      for (const [id, value] of Object.entries(prev)) {
        if (activeIds.has(id)) next[id] = value;
      }
      return next;
    });
  }, [segments]);

  useEffect(() => {
    if (!selectedKeyframeId && sortedKeyframes.length > 0) {
      setSelectedKeyframeId(sortedKeyframes[0].id);
      return;
    }

    if (selectedKeyframeId && !sortedKeyframes.some((kf) => kf.id === selectedKeyframeId)) {
      setSelectedKeyframeId(sortedKeyframes[0]?.id || null);
    }
  }, [selectedKeyframeId, sortedKeyframes]);

  const onStartImageChange = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (startImagePreview) {
      URL.revokeObjectURL(startImagePreview);
    }

    setStartImage(file);
    setStartImagePreview(URL.createObjectURL(file));
  };

  const clearStartImage = () => {
    if (startImagePreview) {
      URL.revokeObjectURL(startImagePreview);
    }
    setStartImage(null);
    setStartImagePreview(null);
  };

  const updateKeyframe = (keyframeId, patch) => {
    setGlobalError(null);
    setKeyframes((prev) => {
      const next = prev.map((keyframe) =>
        keyframe.id === keyframeId ? { ...keyframe, ...patch } : keyframe
      );
      markStaleFromKeyframe(next, keyframeId);
      return next;
    });
  };

  const addKeyframe = (step) => {
    const safeStep = Math.max(1, step || defaultStep);
    const lastFrame = Math.max(...keyframes.map((item) => item.frame));
    const newId = `kf-${keyframeCounter.current}`;
    keyframeCounter.current += 1;
    const newKeyframe = createKeyframe(newId, lastFrame + safeStep, "");

    setKeyframes((prev) => [...prev, newKeyframe]);
    setSelectedKeyframeId(newId);
    setActiveTab("keyframe");
  };

  const removeKeyframe = (keyframeId) => {
    if (keyframes.length <= 2) return;

    setKeyframes((prev) => {
      const next = prev.filter((kf) => kf.id !== keyframeId);
      markStaleFromKeyframe(next, keyframeId);
      return next;
    });
  };

  const pollSegmentUntilDone = useCallback(
    async (segment, jobId) => {
      while (aliveRef.current) {
        let status;
        try {
          status = await pollJob(jobId);
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 3000));
          continue;
        }

        if (!aliveRef.current) return;

        const nextStatus = String(status.status || "").toUpperCase();

        setSegmentState((prev) => ({
          ...prev,
          [segment.id]: {
            ...(prev[segment.id] || {}),
            status: nextStatus === "SUCCESS" ? "ready" : nextStatus === "FAILED" || nextStatus === "ERROR" ? "error" : nextStatus === "CANCELLED" ? "cancelled" : "running",
            jobId,
            jobStatus: status.status,
            progress: status.progress || 0,
            totalFrames: status.total_frames || 0,
            videoUrl: nextStatus === "SUCCESS" ? getVideoUrl(jobId) : prev[segment.id]?.videoUrl || null,
            stale: false,
            error: nextStatus === "FAILED" || nextStatus === "ERROR" ? "Generation failed on the server." : null,
          },
        }));

        if (nextStatus === "SUCCESS") {
          markDownstreamStale(segment.index);
          // Auto-continue: schedule next segment generation
          if (autoContinueRef.current) {
            setTimeout(() => {
              if (autoContinueRef.current && generateNextSegmentRef.current) {
                generateNextSegmentRef.current();
              }
            }, 500);
          }
          return;
        }

        if (nextStatus === "FAILED" || nextStatus === "ERROR" || nextStatus === "CANCELLED") {
          // Stop auto-continue on failure/cancel
          setAutoContinue(false);
          return;
        }

        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    },
    [markDownstreamStale]
  );

  const generateSegment = useCallback(
    async (segmentId) => {
      const segment = segments.find((item) => item.id === segmentId);
      if (!segment) return;

      setGlobalError(null);

      if (isAnyRunning) {
        setGlobalError("Wait for the current segment to finish before starting another one.");
        return;
      }

      if (segment.length <= 0) {
        setGlobalError(
          `Segment ${segment.start.frame}\u2192${segment.end.frame} is invalid. End frame must be greater than start frame.`
        );
        return;
      }

      const startPrompt = segment.start.prompt.trim();
      const endPrompt = segment.end.prompt.trim();
      if (!startPrompt && !endPrompt) {
        setGlobalError(
          `Segment ${segment.start.frame}\u2192${segment.end.frame} needs at least one prompt on its start or end keyframe.`
        );
        return;
      }

      // Detect morph-between mode: both keyframes have images
      const isMorphBetween = !!(segment.start.image && segment.end.image);

      let chainImage = null;

      if (!isMorphBetween) {
        // Regular Deforum: chain from previous segment's last frame
        if (segment.index === 0) {
          chainImage = startImage;
        } else {
          const previousSegment = segments[segment.index - 1];
          const previousState = segmentState[previousSegment.id];

          if (!previousState?.jobId || previousState.status !== "ready") {
            setGlobalError(
              `Generate segment ${previousSegment.start.frame}\u2192${previousSegment.end.frame} first so we can continue from its last frame.`
            );
            return;
          }

          try {
            const previousFrameBlob = await getLastFrameBlob(previousState.jobId);
            chainImage = new File(
              [previousFrameBlob],
              `segment_${segment.start.frame}_start.png`,
              { type: previousFrameBlob.type || "image/png" }
            );
          } catch (error) {
            setGlobalError(error.message);
            return;
          }
        }
      }

      setSegmentState((prev) => ({
        ...prev,
        [segment.id]: {
          ...(prev[segment.id] || {}),
          status: "running",
          stale: false,
          error: null,
          progress: 0,
          totalFrames: segment.length + 1,
          jobStatus: "queued",
        },
      }));

      const presetName = getSegmentPreset(segment.id);

      try {
        let result;

        if (isMorphBetween) {
          // Use morph-between: alpha blend from image A → image B
          result = await submitMorphImages({
            imageA: segment.start.image,
            imageB: segment.end.image,
            numFrames: segment.length + 1,
            fps,
            creativity: morphCreativity,
            motionPreset: presetName,
          });
        } else {
          // Regular Deforum generation
          const animationPrompts = {
            0: startPrompt || endPrompt,
            [segment.length]: endPrompt || startPrompt,
          };

          result = await submitGeneration({
            startImage: chainImage,
            animationPrompts,
            maxFrames: segment.length + 1,
            fps,
            motionPreset: presetName,
          });
        }

        if (!aliveRef.current) return;

        setSegmentState((prev) => ({
          ...prev,
          [segment.id]: {
            ...(prev[segment.id] || {}),
            status: "running",
            jobId: result.job_id,
            jobStatus: "running",
            error: null,
          },
        }));

        pollSegmentUntilDone(segment, result.job_id);
      } catch (error) {
        if (!aliveRef.current) return;

        setSegmentState((prev) => ({
          ...prev,
          [segment.id]: {
            ...(prev[segment.id] || {}),
            status: "error",
            error: error.message,
          },
        }));
      }
    },
    [fps, getSegmentPreset, isAnyRunning, morphCreativity, pollSegmentUntilDone, segmentState, segments, startImage]
  );

  const cancelSegment = async (segmentId) => {
    const state = segmentState[segmentId];
    if (!state?.jobId || state.status !== "running") return;
    try {
      await cancelJob(state.jobId);
    } catch (err) {
      console.error("Cancel failed:", err);
    }
  };

  const deleteSegmentResult = (segmentId) => {
    setSegmentState((prev) => {
      const next = { ...prev };
      delete next[segmentId];
      return next;
    });
  };

  const generateNextSegment = useCallback(() => {
    const nextSegment = segments.find((segment) => {
      const state = segmentState[segment.id];
      if (!state) return true;
      if (state.status !== "ready") return true;
      return Boolean(state.stale);
    });

    if (!nextSegment) {
      setAutoContinue(false);
      if (!autoContinueRef.current) {
        setGlobalError("All segments are already generated and up to date.");
      }
      return;
    }

    generateSegment(nextSegment.id);
    setSelectedSegmentId(nextSegment.id);
    setActiveTab("segment");
  }, [segments, segmentState, generateSegment]);

  // Keep ref updated for auto-continue callback
  useEffect(() => {
    generateNextSegmentRef.current = generateNextSegment;
  }, [generateNextSegment]);

  const handleGeneratePlan = async () => {
    if (!importLyrics.trim()) return;
    setImportLoading(true);
    setImportError(null);
    setImportPlan(null);
    try {
      const result = await generatePlan({
        lyrics: importLyrics,
        fps,
        styleHint: importStyle,
      });
      setImportPlan(result.plan);
    } catch (err) {
      setImportError(err.message);
    } finally {
      setImportLoading(false);
    }
  };

  const handleApplyPlan = () => {
    if (!importPlan || importPlan.length === 0) return;

    const newKeyframes = importPlan.map((kf, i) =>
      createKeyframe(`kf-plan-${i + 1}`, kf.frame, kf.prompt)
    );
    keyframeCounter.current = importPlan.length + 1;

    // Build segment settings from plan presets (store preset name per segment)
    const { segments: planSegments } = buildSegments(newKeyframes);
    const newSegSettings = {};
    for (const seg of planSegments) {
      const planKf = importPlan.find((kf) => kf.frame === seg.start.frame);
      if (planKf?.preset && planKf.preset !== "default" && MOTION_PRESETS[planKf.preset]) {
        newSegSettings[seg.id] = planKf.preset;
      }
    }

    setKeyframes(newKeyframes);
    setSegmentSettings(newSegSettings);
    setSegmentState({});
    setSelectedKeyframeId(newKeyframes[0]?.id || null);
    setSelectedSegmentId(null);
    setActiveTab("keyframe");
    setShowImport(false);
    setImportPlan(null);
  };

  const handleUpdatePlanItem = (index, patch) => {
    setImportPlan((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item))
    );
  };

  const handleRemovePlanItem = (index) => {
    setImportPlan((prev) => prev.filter((_, i) => i !== index));
  };

  const createNewChat = useCallback(() => {
    const id = `chat-${Date.now()}`;
    const newChat = {
      id,
      name: "New Chat",
      messages: [],
      createdAt: new Date().toISOString(),
    };
    setChats((prev) => [newChat, ...prev]);
    setActiveChatId(id);
    setChatInput("");
    return id;
  }, []);

  const deleteChat = useCallback(
    (id) => {
      setChats((prev) => prev.filter((c) => c.id !== id));
      if (activeChatId === id) {
        const remaining = chats.filter((c) => c.id !== id);
        setActiveChatId(remaining[0]?.id || null);
      }
    },
    [activeChatId, chats]
  );

  const renameChat = useCallback((id, name) => {
    setChats((prev) =>
      prev.map((c) => (c.id === id ? { ...c, name } : c))
    );
  }, []);

  const sendChatMessage = useCallback(async () => {
    if (!chatInput.trim() || chatStreaming) return;

    const message = chatInput.trim();
    setChatInput("");
    setChatStreaming(true);
    setStreamingText("");

    // Determine target chat
    let targetId = activeChatId;
    if (!targetId || !chats.find((c) => c.id === targetId)) {
      targetId = `chat-${Date.now()}`;
      const newChat = {
        id: targetId,
        name: message.slice(0, 40) + (message.length > 40 ? "..." : ""),
        messages: [],
        createdAt: new Date().toISOString(),
      };
      setChats((prev) => [newChat, ...prev]);
      setActiveChatId(targetId);
    }

    // Build full message list from current state + new message
    const existingChat = chats.find((c) => c.id === targetId);
    const existingMessages = existingChat?.messages || [];
    const userMsg = { role: "user", content: message };
    const allMessages = [...existingMessages, userMsg];

    // Add user message to state
    setChats((prev) =>
      prev.map((c) => {
        if (c.id !== targetId) return c;
        const next = { ...c, messages: [...c.messages, userMsg] };
        if (c.name === "New Chat" && c.messages.length === 0) {
          next.name =
            message.slice(0, 40) + (message.length > 40 ? "..." : "");
        }
        return next;
      })
    );

    // Build context from current app state
    const context = {
      lyrics: importLyrics || "",
      keyframes: sortedKeyframes.map((kf) => ({
        frame: kf.frame,
        prompt: kf.prompt,
      })),
    };

    try {
      let accumulated = "";
      for await (const chunk of streamChat({ messages: allMessages, context })) {
        accumulated += chunk;
        setStreamingText(accumulated);
      }

      // Add assistant response to chat
      setChats((prev) =>
        prev.map((c) => {
          if (c.id !== targetId) return c;
          return {
            ...c,
            messages: [
              ...c.messages,
              { role: "assistant", content: accumulated },
            ],
          };
        })
      );
    } catch (err) {
      setChats((prev) =>
        prev.map((c) => {
          if (c.id !== targetId) return c;
          return {
            ...c,
            messages: [
              ...c.messages,
              { role: "assistant", content: `Error: ${err.message}` },
            ],
          };
        })
      );
    } finally {
      setChatStreaming(false);
      setStreamingText("");
    }
  }, [activeChatId, chatInput, chatStreaming, chats, importLyrics, sortedKeyframes]);

  const onImportImagesSelect = (event) => {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;
    // Append new files to existing selection
    setImportImageFiles((prev) => [...prev, ...files]);
    setImportImagePreviews((prev) => [
      ...prev,
      ...files.map((f) => URL.createObjectURL(f)),
    ]);
    setImportImageError(null);
    // Reset input so the same file can be re-added if needed
    event.target.value = "";
  };

  const removeImportImage = (index) => {
    URL.revokeObjectURL(importImagePreviews[index]);
    setImportImageFiles((prev) => prev.filter((_, i) => i !== index));
    setImportImagePreviews((prev) => prev.filter((_, i) => i !== index));
  };

  const handleImportImagesToTimeline = useCallback(async () => {
    if (importImageFiles.length < 2) return;
    setImportImageLoading(true);
    setImportImageError(null);

    try {
      // Call backend to describe all images + pick presets
      const result = await describeImages(importImageFiles);

      // Create keyframes: one per image, evenly spaced
      const newKeyframes = result.images.map((img, i) =>
        createKeyframe(
          `kf-img-${i + 1}`,
          i * importImageSpacing,
          img.prompt,
          importImageFiles[i], // store the original File as target image
        )
      );
      keyframeCounter.current = result.images.length + 1;

      // Build segment settings from AI-picked presets
      const { segments: newSegments } = buildSegments(newKeyframes);
      const newSegSettings = {};
      for (let i = 0; i < newSegments.length && i < result.presets.length; i++) {
        const preset = result.presets[i];
        if (preset && preset !== "default" && MOTION_PRESETS[preset]) {
          newSegSettings[newSegments[i].id] = preset;
        }
      }

      setKeyframes(newKeyframes);
      setSegmentSettings(newSegSettings);
      setSegmentState({});
      setSelectedKeyframeId(newKeyframes[0]?.id || null);
      setSelectedSegmentId(null);
      setActiveTab("keyframe");
      setShowImportImages(false);
    } catch (err) {
      setImportImageError(err.message);
    } finally {
      setImportImageLoading(false);
    }
  }, [importImageFiles, importImageSpacing]);

  const onSrtFileSelect = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => setSrtText(e.target.result);
    reader.readAsText(file);
  };

  const handleSrtGenerate = async () => {
    if (!srtText.trim()) return;
    setSrtLoading(true);
    setSrtError(null);
    setSrtResult(null);
    try {
      const result = await srtToKeyframes({
        srtText,
        fps,
        style: srtStyle,
      });
      setSrtResult(result);
    } catch (err) {
      setSrtError(err.message);
    } finally {
      setSrtLoading(false);
    }
  };

  const handleSrtApply = () => {
    if (!srtResult?.keyframes?.length) return;

    const newKeyframes = srtResult.keyframes.map((kf, i) => {
      // Convert base64 to Blob for the image field
      let imageBlob = null;
      if (kf.image_base64) {
        const byteString = atob(kf.image_base64);
        const bytes = new Uint8Array(byteString.length);
        for (let j = 0; j < byteString.length; j++) bytes[j] = byteString.charCodeAt(j);
        imageBlob = new Blob([bytes], { type: "image/png" });
      }
      return createKeyframe(`kf-srt-${i + 1}`, kf.frame, kf.prompt, imageBlob);
    });

    keyframeCounter.current = srtResult.keyframes.length + 1;

    // Build segment settings from presets
    const { segments: newSegments } = buildSegments(newKeyframes);
    const newSegSettings = {};
    for (let i = 0; i < newSegments.length; i++) {
      const kfPreset = srtResult.keyframes[i]?.preset;
      if (kfPreset && kfPreset !== "default" && MOTION_PRESETS[kfPreset]) {
        newSegSettings[newSegments[i].id] = kfPreset;
      }
    }

    setKeyframes(newKeyframes);
    setSegmentSettings(newSegSettings);
    setSegmentState({});
    setSelectedKeyframeId(newKeyframes[0]?.id || null);
    setSelectedSegmentId(null);
    setActiveTab("keyframe");
    setShowSrtPipeline(false);
    setSrtResult(null);
  };

  const onMorphImageChange = (which, event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    if (which === "a") {
      if (morphPreviewA) URL.revokeObjectURL(morphPreviewA);
      setMorphImageA(file);
      setMorphPreviewA(url);
    } else {
      if (morphPreviewB) URL.revokeObjectURL(morphPreviewB);
      setMorphImageB(file);
      setMorphPreviewB(url);
    }
  };

  const pollMorphJob = useCallback(async (jobId) => {
    while (aliveRef.current) {
      let status;
      try {
        status = await pollJob(jobId);
      } catch {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      if (!aliveRef.current) return;

      const s = String(status.status || "").toUpperCase();
      setMorphProgress(status.progress || 0);
      setMorphTotalFrames(status.total_frames || 0);

      if (s === "SUCCESS") {
        setMorphStatus("ready");
        setMorphVideoUrl(getVideoUrl(jobId));
        return;
      }
      if (s === "FAILED" || s === "ERROR") {
        setMorphStatus("error");
        setMorphError("Generation failed on the server.");
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }, []);

  const startMorph = useCallback(async () => {
    if (!morphImageA || !morphImageB) return;
    setMorphStatus("running");
    setMorphError(null);
    setMorphProgress(0);
    setMorphVideoUrl(null);
    setMorphPromptA("");
    setMorphPromptB("");

    try {
      const result = await submitMorphImages({
        imageA: morphImageA,
        imageB: morphImageB,
        numFrames: morphFrames,
        fps,
        creativity: morphCreativity,
        motionPreset: morphPreset,
      });
      if (result.prompt_a) setMorphPromptA(result.prompt_a);
      if (result.prompt_b) setMorphPromptB(result.prompt_b);
      pollMorphJob(result.job_id);
    } catch (err) {
      setMorphStatus("error");
      setMorphError(err.message);
    }
  }, [morphImageA, morphImageB, morphFrames, fps, morphCreativity, morphPreset, pollMorphJob]);

  const selectedKeyframe = sortedKeyframes.find((kf) => kf.id === selectedKeyframeId) || null;

  const loadDebugPreset = (preset) => {
    const newKeyframes = preset.keyframes.map((kf, i) =>
      createKeyframe(`kf-dbg-${i + 1}`, kf.frame, kf.prompt)
    );
    keyframeCounter.current = preset.keyframes.length + 1;

    // Set global preset and apply to all segments
    setGlobalPreset(preset.motionPreset);
    setKeyframes(newKeyframes);
    setSegmentSettings({});
    setSegmentState({});
    setSelectedKeyframeId(newKeyframes[0]?.id || null);
    setSelectedSegmentId(null);
    setActiveTab("keyframe");
    setShowDebug(false);
  };

  const rulerMarks = useMemo(() => {
    if (totalFrames <= 0) return [];
    const step =
      totalFrames <= 60 ? 10 : totalFrames <= 200 ? 20 : totalFrames <= 500 ? 50 : totalFrames <= 2000 ? 100 : 250;
    const marks = [];
    for (let f = 0; f <= totalFrames; f += step) {
      marks.push(f);
    }
    if (marks[marks.length - 1] !== totalFrames) marks.push(totalFrames);
    return marks;
  }, [totalFrames]);

  return (
    <div className="app">
      <header className="header">
        <div className="header-left">
          <span className="logo">ReboundRem</span>
          <span className="header-divider" />
          <button
            className="btn-generate-next"
            onClick={generateNextSegment}
            disabled={isAnyRunning || connected === false || segments.length === 0}
          >
            {isAnyRunning && autoContinue ? "Auto-generating..." : "Generate Next"}
          </button>
          <label className="auto-continue-toggle" title="Automatically generate all remaining segments">
            <input
              type="checkbox"
              checked={autoContinue}
              onChange={(e) => setAutoContinue(e.target.checked)}
            />
            <span>Auto</span>
          </label>
          {isAnyRunning && autoContinue && (
            <button
              className="btn btn-danger btn-sm"
              onClick={() => setAutoContinue(false)}
            >
              Cancel Auto
            </button>
          )}
          <span className="header-divider" />
          <button
            className="btn btn-surface btn-sm"
            onClick={() => setShowImportImages(true)}
          >
            Import Images
          </button>
          <span className="header-divider" />
          <button
            className="btn btn-surface btn-sm"
            onClick={() => setShowMorph(true)}
          >
            Image Morph
          </button>
          <span className="header-divider" />
          <button
            className="btn btn-accent btn-sm"
            onClick={() => setShowSrtPipeline(true)}
          >
            SRT → Video
          </button>
          <span className="header-divider" />
          <button
            className="btn btn-surface btn-sm"
            onClick={() => {
              if (!confirm("Start a new project? Current state is auto-saved.")) return;
              setKeyframes([createKeyframe("kf-1", 0, ""), createKeyframe("kf-2", 30, "")]);
              keyframeCounter.current = 3;
              setSegmentSettings({});
              setSegmentState({});
              setSelectedKeyframeId("kf-1");
              setSelectedSegmentId(null);
              setActiveTab("keyframe");
              setFps(12);
            }}
          >
            New Project
          </button>
          <span className="header-divider" />
          <button
            className="btn btn-surface btn-sm"
            onClick={() => setShowImport(true)}
          >
            Import Lyrics
          </button>
          <span className="header-divider" />
          <button
            className="btn btn-surface btn-sm"
            onClick={() => setShowDebug(true)}
          >
            Examples
          </button>
          <span className="header-divider" />
          <button
            className={`btn btn-surface btn-sm ${chatOpen ? "btn-chat-active" : ""}`}
            onClick={() => setChatOpen((p) => !p)}
          >
            AI Chat
          </button>
        </div>
        <div className="header-actions">
          {isAnyRunning && (
            <span className="gpu-badge checking">Generating...</span>
          )}
          <span
            className={`gpu-badge ${
              connected === true ? "ok" : connected === false ? "err" : "checking"
            }`}
          >
            {connected === null ? "Checking Local" : connected ? "Local Online" : "Local Offline"}
          </span>
        </div>
      </header>

      <div className="workspace">
        <div className="preview-pane">
          <div className="preview-header">
            <span className="preview-label">Preview</span>
            <span className="preview-meta">
              {playMode === "all"
                ? stitchedUrl
                  ? `Stitched \u00b7 ${readyPlaylist.length} segments \u00b7 right-click to download`
                  : `Playing all \u00b7 ${readyPlaylist.length} segments`
                : selectedSegment
                  ? `${selectedSegment.start.frame}\u2192${selectedSegment.end.frame} \u00b7 ${selectedSegment.length}f`
                  : ""}
            </span>
          </div>
          <div className="preview-viewport">
            {currentVideoUrl ? (
              <video
                ref={videoRef}
                key={currentVideoUrl}
                src={currentVideoUrl}
                controls
                autoPlay
                loop={playMode === "segment"}
                onEnded={onVideoEnded}
              />
            ) : (
              <div className="preview-empty">
                <div className="preview-empty-icon">&#9654;</div>
                {playMode === "all"
                  ? "No segments generated yet"
                  : selectedSegment
                    ? "Generate this segment to preview"
                    : "Select a segment on the timeline"}
              </div>
            )}
          </div>
          <div className="preview-controls">
            {/* Play mode toggle */}
            <div className="preview-mode-toggle">
              <button
                className={`preview-mode-btn ${playMode === "segment" ? "active" : ""}`}
                onClick={() => setPlayMode("segment")}
              >
                Segment
              </button>
              <button
                className={`preview-mode-btn ${playMode === "all" ? "active" : ""}`}
                onClick={() => { setPlayMode("all"); setPlayAllIndex(0); }}
                disabled={readyPlaylist.length === 0}
              >
                Play All
              </button>
            </div>

            <span className="controls-divider" />

            {/* Stitch */}
            <button
              className="btn btn-surface btn-sm"
              onClick={handleStitch}
              disabled={readyPlaylist.length < 2 || stitching}
            >
              {stitching ? "Stitching..." : stitchedUrl ? "Re-stitch" : "Stitch All"}
            </button>

            <span className="controls-divider" />

            {/* Frame-by-frame */}
            <div className="frame-nav">
              <button
                className="frame-nav-btn"
                onClick={() => stepFrame(-1)}
                disabled={!currentVideoUrl}
                title="Previous frame"
              >
                &#9664;
              </button>
              <button
                className="frame-nav-btn"
                onClick={() => stepFrame(1)}
                disabled={!currentVideoUrl}
                title="Next frame"
              >
                &#9654;
              </button>
            </div>
          </div>
        </div>

        <div className="props-panel">
          <div className="props-tabs">
            <button
              className={`props-tab ${activeTab === "keyframe" ? "active" : ""}`}
              onClick={() => setActiveTab("keyframe")}
            >
              Keyframe
            </button>
            <button
              className={`props-tab ${activeTab === "segment" ? "active" : ""}`}
              onClick={() => setActiveTab("segment")}
            >
              Segment
            </button>
            <button
              className={`props-tab ${activeTab === "settings" ? "active" : ""}`}
              onClick={() => setActiveTab("settings")}
            >
              Settings
            </button>
          </div>

          <div className="props-body">
            {activeTab === "keyframe" && (
              <>
                {selectedKeyframe ? (
                  <div className="kf-editor">
                    <div className="kf-header">
                      <span className="kf-title">KF {selectedKeyframe.frame}</span>
                      <button
                        className="btn btn-danger btn-sm"
                        onClick={() => removeKeyframe(selectedKeyframe.id)}
                        disabled={keyframes.length <= 2}
                      >
                        Delete
                      </button>
                    </div>

                    <div className="field-group">
                      <span className="field-label">Frame Number</span>
                      <input
                        type="number"
                        className="field-input field-input-mono"
                        min={0}
                        value={selectedKeyframe.frame}
                        onChange={(event) =>
                          updateKeyframe(selectedKeyframe.id, {
                            frame: parseInt(event.target.value, 10) || 0,
                          })
                        }
                      />
                    </div>

                    {selectedKeyframe.image && (
                      <div className="kf-image-preview">
                        <img
                          src={URL.createObjectURL(selectedKeyframe.image)}
                          alt="Keyframe"
                        />
                        <span className="kf-image-badge">Target Image</span>
                      </div>
                    )}

                    <div className="field-group">
                      <span className="field-label">Prompt</span>
                      <textarea
                        className="field-input"
                        rows={5}
                        value={selectedKeyframe.prompt}
                        onChange={(event) =>
                          updateKeyframe(selectedKeyframe.id, { prompt: event.target.value })
                        }
                        placeholder="Describe what this keyframe should look like..."
                      />
                    </div>
                  </div>
                ) : (
                  <div className="empty-state">
                    <span className="empty-state-title">No keyframe selected</span>
                    <span>Click a diamond on the timeline</span>
                  </div>
                )}

                <div className="add-kf-section">
                  <span className="add-kf-label">Add Keyframe</span>
                  <div className="preset-chips">
                    {FRAME_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        className={`chip ${defaultStep === preset ? "active" : ""}`}
                        onClick={() => {
                          setDefaultStep(preset);
                          addKeyframe(preset);
                        }}
                      >
                        +{preset}f
                      </button>
                    ))}
                  </div>
                  <div className="custom-step-row">
                    <input
                      type="number"
                      className="field-input"
                      min={1}
                      value={customStep}
                      placeholder="Custom"
                      onChange={(event) => setCustomStep(parseInt(event.target.value, 10) || 1)}
                    />
                    <button className="btn btn-surface btn-sm" onClick={() => addKeyframe(customStep)}>
                      Add
                    </button>
                  </div>
                </div>
              </>
            )}

            {activeTab === "segment" && (
              <>
                {selectedSegment ? (
                  <div className="segment-info">
                    <div className="segment-info-header">
                      <span className="segment-range">
                        {selectedSegment.start.frame} &rarr; {selectedSegment.end.frame}
                      </span>
                      <span className="segment-frame-count">
                        {selectedSegment.length} frames &middot;{" "}
                        {(selectedSegment.length / fps).toFixed(1)}s
                      </span>
                    </div>

                    <div className="segment-status-row">
                      <span
                        className={`segment-status-dot ${
                          selectedSegmentState
                            ? selectedSegmentState.status === "ready"
                              ? selectedSegmentState.stale
                                ? "stale"
                                : "ready"
                              : selectedSegmentState.status
                            : "empty"
                        }`}
                      />
                      <span className="segment-status-text">
                        {segmentStatusLabel(selectedSegmentState)}
                      </span>
                    </div>

                    {selectedSegmentState?.error && (
                      <div className="segment-error">{selectedSegmentState.error}</div>
                    )}

                    {selectedSegment.length <= 0 && (
                      <div className="segment-error">
                        End frame must be greater than start frame.
                      </div>
                    )}

                    <div className="segment-prompts">
                      <div className="segment-prompt-block">
                        <div className="segment-prompt-label">
                          Start &middot; KF {selectedSegment.start.frame}
                        </div>
                        <div
                          className={`segment-prompt-text ${
                            !selectedSegment.start.prompt ? "empty" : ""
                          }`}
                        >
                          {selectedSegment.start.prompt || "No prompt set"}
                        </div>
                      </div>
                      <div className="segment-prompt-block">
                        <div className="segment-prompt-label">
                          End &middot; KF {selectedSegment.end.frame}
                        </div>
                        <div
                          className={`segment-prompt-text ${
                            !selectedSegment.end.prompt ? "empty" : ""
                          }`}
                        >
                          {selectedSegment.end.prompt || "No prompt set"}
                        </div>
                      </div>
                    </div>

                    {/* Per-segment motion preset */}
                    <div className="segment-motion-section">
                      <span className="field-label">Motion Preset</span>
                      <div className="preset-chips">
                        {Object.entries(MOTION_PRESETS).map(([key, preset]) => (
                          <button
                            key={key}
                            className={`chip chip-sm ${getSegmentPreset(selectedSegment.id) === key ? "active" : ""}`}
                            onClick={() => setSegmentPreset(selectedSegment.id, key)}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {selectedSegmentState?.videoUrl && (
                      <div className="segment-video-mini">
                        <video
                          key={selectedSegmentState.videoUrl}
                          src={selectedSegmentState.videoUrl}
                          controls
                          loop
                          muted
                        />
                      </div>
                    )}

                    <div className="segment-actions-row">
                      <button
                        className="btn btn-accent"
                        style={{ flex: 1 }}
                        onClick={() => generateSegment(selectedSegment.id)}
                        disabled={connected === false || isAnyRunning}
                      >
                        {selectedSegmentState?.status === "ready" ? "Regenerate" : "Generate"}
                      </button>
                      {selectedSegmentState?.status === "running" && (
                        <button
                          className="btn btn-danger"
                          onClick={() => cancelSegment(selectedSegment.id)}
                        >
                          Cancel
                        </button>
                      )}
                      <button
                        className="btn btn-surface"
                        onClick={() => deleteSegmentResult(selectedSegment.id)}
                        disabled={selectedSegmentState?.status === "running" || !selectedSegmentState}
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="empty-state">
                    <span className="empty-state-title">No segment selected</span>
                    <span>Click a segment on the timeline</span>
                  </div>
                )}
              </>
            )}

            {activeTab === "settings" && (
              <>
                <div className="field-group">
                  <span className="field-label">Start Image (optional)</span>
                  <div className="start-image-area">
                    <input
                      type="file"
                      className="field-input"
                      accept="image/*"
                      onChange={onStartImageChange}
                    />
                    {startImagePreview && (
                      <div className="start-image-preview">
                        <img src={startImagePreview} alt="Start" />
                        <button className="btn-icon-remove" onClick={clearStartImage}>
                          &times;
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="field-group">
                  <span className="field-label">Global Motion Preset</span>
                  <span className="field-hint">Applied to segments without a per-segment override</span>
                  <div className="preset-chips">
                    {Object.entries(MOTION_PRESETS).map(([key, preset]) => (
                      <button
                        key={key}
                        className={`chip ${globalPreset === key ? "active" : ""}`}
                        onClick={() => setGlobalPreset(key)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field-group">
                  <span className="field-label">FPS</span>
                  <input
                    type="number"
                    className="field-input field-input-mono"
                    min={1}
                    max={60}
                    value={fps}
                    onChange={(event) => setFps(parseInt(event.target.value, 10) || 12)}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="timeline-dock">
        <div className="timeline-toolbar">
          <span className="timeline-title">Timeline</span>
          <div className="timeline-zoom-controls">
            <button
              className="timeline-zoom-btn"
              onClick={() => setTimelineZoom((z) => Math.max(0.5, z / 1.4))}
              title="Zoom out"
            >
              &minus;
            </button>
            <span className="timeline-zoom-label">
              {Math.round(timelineZoom * 100)}%
            </span>
            <button
              className="timeline-zoom-btn"
              onClick={() => setTimelineZoom((z) => Math.min(5, z * 1.4))}
              title="Zoom in"
            >
              +
            </button>
            <button
              className="timeline-zoom-btn timeline-zoom-fit"
              onClick={() => setTimelineZoom(1)}
              title="Fit all"
            >
              Fit
            </button>
          </div>
          <span className="timeline-stats">
            {sortedKeyframes.length} keyframes &middot; {segments.length} segments &middot;{" "}
            {totalFrames}f total ({(totalFrames / fps).toFixed(1)}s)
          </span>
        </div>

        {totalFrames > 0 && (
          <div className="timeline-scroll-container" ref={timelineScrollRef}>
            <div
              className="timeline-scroll-content"
              style={{
                width: timelineContentWidth ? `${timelineContentWidth}px` : "100%",
              }}
            >
              {/* Ruler */}
              <div className="timeline-ruler-area">
                <div className="timeline-ruler">
                  {rulerMarks.map((frame) => (
                    <div
                      key={frame}
                      className="ruler-mark"
                      style={{ left: `${(frame / totalFrames) * 100}%` }}
                    >
                      <span className="ruler-mark-label">{frame}</span>
                      <span className="ruler-mark-line" />
                    </div>
                  ))}
                </div>
              </div>

              {/* Keyframe diamonds */}
              <div className="timeline-keyframes">
                {sortedKeyframes.map((kf) => (
                  <div
                    key={kf.id}
                    className={`tl-diamond ${selectedKeyframeId === kf.id ? "active" : ""}`}
                    style={{ left: `calc(14px + ${(kf.frame / totalFrames) * (100 - 2.4)}%)` }}
                    onClick={() => {
                      setSelectedKeyframeId(kf.id);
                      setActiveTab("keyframe");
                    }}
                    title={`KF ${kf.frame}${kf.prompt ? `: ${kf.prompt.slice(0, 40)}` : ""}`}
                  />
                ))}
              </div>

              {/* Segment track */}
              <div className="timeline-track-area">
                <div className="timeline-track">
                  {segments.map((segment) => {
                    const state = segmentState[segment.id];
                    const isSelected = selectedSegmentId === segment.id;
                    const statusClass = getSegmentStatusClass(state);
                    const widthPct = totalFrames > 0 ? (segment.length / totalFrames) * 100 : 0;
                    const progress =
                      state?.status === "running" && state.totalFrames
                        ? (state.progress / state.totalFrames) * 100
                        : 0;
                    const segPreset = getSegmentPreset(segment.id);

                    return (
                      <div
                        key={segment.id}
                        className={`tl-segment ${statusClass} ${isSelected ? "selected" : ""}`}
                        style={{ width: `${widthPct}%` }}
                        onClick={() => {
                          setSelectedSegmentId(segment.id);
                          setActiveTab("segment");
                        }}
                        title={`${segment.start.frame}\u2192${segment.end.frame} (${segment.length}f) \u2014 ${segmentStatusLabel(state)} \u2014 ${MOTION_PRESETS[segPreset]?.label || segPreset}`}
                      >
                        <span className="tl-segment-inner">
                          {segment.start.frame}&rarr;{segment.end.frame}
                          {segPreset !== "default" && (
                            <span className="tl-segment-preset">{MOTION_PRESETS[segPreset]?.label || segPreset}</span>
                          )}
                        </span>
                        {state?.status === "running" && (
                          <>
                            <span
                              className="tl-segment-progress"
                              style={{ width: `${progress}%` }}
                            />
                            <span className="tl-segment-pct">
                              {Math.round(progress)}%
                            </span>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {totalFrames === 0 && (
          <div style={{ padding: "14px", textAlign: "center", color: "var(--text-3)", fontSize: 12 }}>
            Add keyframes to build your timeline
          </div>
        )}
      </div>

      {globalError && (
        <div className="toast-container">
          <div className="toast toast-error" onClick={() => setGlobalError(null)}>
            {globalError}
          </div>
        </div>
      )}

      {projectRestored && (
        <div className="toast-container">
          <div className="toast toast-info" onClick={() => setProjectRestored(false)}>
            Project restored from auto-save
          </div>
        </div>
      )}

      {showImport && (
        <div className="modal-backdrop" onClick={() => !importLoading && setShowImport(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">Import Lyrics</span>
              <button
                className="modal-close"
                onClick={() => !importLoading && setShowImport(false)}
              >
                &times;
              </button>
            </div>

            <div className="modal-body">
              {!importPlan ? (
                <>
                  <div className="field-group">
                    <span className="field-label">
                      Paste SRT or lyrics with timestamps
                    </span>
                    <textarea
                      className="field-input import-lyrics-input"
                      rows={10}
                      value={importLyrics}
                      onChange={(e) => setImportLyrics(e.target.value)}
                      placeholder={`1\n00:00:00,000 --> 00:00:05,000\nA quiet city at dawn...\n\n2\n00:00:05,000 --> 00:00:12,000\nPeople walking through busy streets...`}
                    />
                  </div>
                  <div className="field-group">
                    <span className="field-label">
                      Visual style direction (optional)
                    </span>
                    <input
                      type="text"
                      className="field-input"
                      value={importStyle}
                      onChange={(e) => setImportStyle(e.target.value)}
                      placeholder="e.g. cinematic, anime, watercolor, dark moody..."
                    />
                  </div>
                  <div className="import-meta-row">
                    <span className="field-label">
                      FPS: {fps} (from Settings)
                    </span>
                  </div>
                  {importError && (
                    <div className="segment-error">{importError}</div>
                  )}
                  <button
                    className="btn btn-accent btn-block"
                    onClick={handleGeneratePlan}
                    disabled={importLoading || !importLyrics.trim()}
                  >
                    {importLoading ? "Generating plan..." : "Generate Plan"}
                  </button>
                </>
              ) : (
                <>
                  <div className="plan-header">
                    <span className="plan-count">
                      {importPlan.length} keyframes generated
                    </span>
                    <button
                      className="btn btn-surface btn-sm"
                      onClick={() => setImportPlan(null)}
                    >
                      Back
                    </button>
                  </div>

                  <div className="plan-list">
                    {importPlan.map((kf, i) => (
                      <div key={i} className="plan-item">
                        <div className="plan-item-header">
                          <span className="plan-item-frame">F{kf.frame}</span>
                          <span className={`plan-item-preset preset-${kf.preset}`}>
                            {MOTION_PRESETS[kf.preset]?.label || kf.preset}
                          </span>
                          <select
                            className="plan-item-preset-select"
                            value={kf.preset}
                            onChange={(e) =>
                              handleUpdatePlanItem(i, { preset: e.target.value })
                            }
                          >
                            {Object.entries(MOTION_PRESETS).map(([key, p]) => (
                              <option key={key} value={key}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                          <button
                            className="plan-item-remove"
                            onClick={() => handleRemovePlanItem(i)}
                            title="Remove keyframe"
                          >
                            &times;
                          </button>
                        </div>
                        <textarea
                          className="field-input plan-item-prompt"
                          rows={2}
                          value={kf.prompt}
                          onChange={(e) =>
                            handleUpdatePlanItem(i, { prompt: e.target.value })
                          }
                        />
                      </div>
                    ))}
                  </div>

                  <button
                    className="btn btn-accent btn-block"
                    onClick={handleApplyPlan}
                    disabled={importPlan.length < 2}
                  >
                    Apply Plan to Timeline ({importPlan.length} keyframes)
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showDebug && (
        <div className="modal-backdrop" onClick={() => setShowDebug(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">Examples</span>
              <button className="modal-close" onClick={() => setShowDebug(false)}>
                &times;
              </button>
            </div>
            <div className="modal-body">
              <div className="debug-preset-list">
                {DEBUG_PRESETS.map((preset, i) => (
                  <button
                    key={i}
                    className="debug-preset-item"
                    onClick={() => loadDebugPreset(preset)}
                  >
                    <span className="debug-preset-name">{preset.name}</span>
                    <span className="debug-preset-meta">
                      {preset.keyframes.length} keyframes &middot;{" "}
                      {preset.keyframes[preset.keyframes.length - 1].frame}f &middot;{" "}
                      {MOTION_PRESETS[preset.motionPreset]?.label || preset.motionPreset}
                    </span>
                    <span className="debug-preset-prompt">
                      {preset.keyframes[0].prompt.slice(0, 80)}...
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {showSrtPipeline && (
        <div className="modal-backdrop" onClick={() => !srtLoading && setShowSrtPipeline(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">SRT → Video Pipeline</span>
              <button
                className="modal-close"
                onClick={() => !srtLoading && setShowSrtPipeline(false)}
              >
                &times;
              </button>
            </div>

            <div className="modal-body">
              {!srtResult ? (
                <>
                  {/* SRT file upload */}
                  <div className="field-group">
                    <span className="field-label">Upload SRT file</span>
                    <input
                      type="file"
                      accept=".srt,.txt"
                      className="field-input"
                      onChange={onSrtFileSelect}
                    />
                  </div>

                  {/* Or paste SRT text */}
                  <div className="field-group">
                    <span className="field-label">Or paste SRT / lyrics</span>
                    <textarea
                      className="lyrics-textarea"
                      rows={8}
                      value={srtText}
                      onChange={(e) => setSrtText(e.target.value)}
                      placeholder={"1\n00:00:01,000 --> 00:00:04,000\nWalk in your rainbow paradise..."}
                    />
                  </div>

                  {/* Style picker */}
                  <div className="field-group">
                    <span className="field-label">Visual Style</span>
                    <div className="preset-chips">
                      {Object.entries(STYLE_PRESETS).map(([key, style]) => (
                        <button
                          key={key}
                          className={`chip chip-sm ${srtStyle === key ? "active" : ""}`}
                          onClick={() => setSrtStyle(key)}
                        >
                          {style.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {srtError && (
                    <div className="segment-error">{srtError}</div>
                  )}

                  <button
                    className="btn btn-accent btn-block"
                    onClick={handleSrtGenerate}
                    disabled={!srtText.trim() || srtLoading}
                    style={{ marginTop: 12 }}
                  >
                    {srtLoading
                      ? "Analyzing lyrics & generating images..."
                      : "Generate Keyframes from SRT"}
                  </button>
                </>
              ) : (
                <>
                  {/* Results preview */}
                  <div className="field-group">
                    <span className="field-label">
                      Generated {srtResult.keyframes.length} keyframes — Style: {STYLE_PRESETS[srtResult.style]?.label || srtResult.style}
                    </span>
                  </div>

                  <div className="srt-result-grid">
                    {srtResult.keyframes.map((kf, i) => (
                      <div key={i} className="srt-result-card">
                        <img
                          src={`data:image/png;base64,${kf.image_base64}`}
                          alt={kf.scene_description}
                        />
                        <div className="srt-result-info">
                          <div className="srt-result-frame">
                            Frame {kf.frame} ({kf.timestamp_seconds?.toFixed(1)}s)
                          </div>
                          <div className="srt-result-scene">{kf.scene_description}</div>
                          <div className="srt-result-preset">{kf.preset}</div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                    <button
                      className="btn btn-surface"
                      onClick={() => setSrtResult(null)}
                      style={{ flex: 1 }}
                    >
                      Back / Regenerate
                    </button>
                    <button
                      className="btn btn-accent"
                      onClick={handleSrtApply}
                      style={{ flex: 2 }}
                    >
                      Apply to Timeline & Auto-Morph
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showImportImages && (
        <div className="modal-backdrop" onClick={() => !importImageLoading && setShowImportImages(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">Import Images</span>
              <button
                className="modal-close"
                onClick={() => !importImageLoading && setShowImportImages(false)}
              >
                &times;
              </button>
            </div>

            <div className="modal-body">
              <div className="field-group">
                <span className="field-label">Select images (in order)</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="field-input"
                  onChange={onImportImagesSelect}
                />
              </div>

              {importImagePreviews.length > 0 && (
                <>
                  <div className="import-images-grid">
                    {importImagePreviews.map((url, i) => (
                      <div key={i} className="import-image-card">
                        <img src={url} alt={`Image ${i + 1}`} />
                        <div className="import-image-label">{i + 1}</div>
                        <button
                          className="import-image-remove"
                          onClick={() => removeImportImage(i)}
                        >
                          &times;
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="field-group" style={{ marginTop: 12 }}>
                    <span className="field-label">
                      Spacing: {importImageSpacing} frames ({(importImageSpacing / fps).toFixed(1)}s at {fps} fps)
                    </span>
                    <input
                      type="range"
                      min={4}
                      max={120}
                      step={1}
                      value={importImageSpacing}
                      onChange={(e) => setImportImageSpacing(parseInt(e.target.value, 10))}
                      className="morph-slider"
                    />
                    <span className="field-hint">
                      Total: {(importImagePreviews.length - 1) * importImageSpacing} frames
                      = {(((importImagePreviews.length - 1) * importImageSpacing) / fps).toFixed(1)}s video
                    </span>
                  </div>
                </>
              )}

              {importImageError && (
                <div className="segment-error">{importImageError}</div>
              )}

              <button
                className="btn btn-accent btn-block"
                onClick={handleImportImagesToTimeline}
                disabled={importImageFiles.length < 2 || importImageLoading}
                style={{ marginTop: 12 }}
              >
                {importImageLoading
                  ? "Describing images with AI..."
                  : `Import ${importImageFiles.length} Images to Timeline`}
              </button>
            </div>
          </div>
        </div>
      )}

      {showMorph && (
        <div className="modal-backdrop" onClick={() => morphStatus !== "running" && setShowMorph(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">Image Morph</span>
              <button
                className="modal-close"
                onClick={() => morphStatus !== "running" && setShowMorph(false)}
              >
                &times;
              </button>
            </div>

            <div className="modal-body">
              {/* Image uploads */}
              <div className="morph-images-row">
                <div className="morph-image-slot">
                  <span className="field-label">Image A (start)</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="field-input"
                    onChange={(e) => onMorphImageChange("a", e)}
                  />
                  {morphPreviewA && (
                    <div className="morph-image-preview">
                      <img src={morphPreviewA} alt="Image A" />
                    </div>
                  )}
                  {morphPromptA && (
                    <div className="morph-prompt-preview">
                      <span className="field-hint">AI description:</span>
                      <span className="morph-prompt-text">{morphPromptA}</span>
                    </div>
                  )}
                </div>

                <div className="morph-arrow">&#8594;</div>

                <div className="morph-image-slot">
                  <span className="field-label">Image B (target)</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="field-input"
                    onChange={(e) => onMorphImageChange("b", e)}
                  />
                  {morphPreviewB && (
                    <div className="morph-image-preview">
                      <img src={morphPreviewB} alt="Image B" />
                    </div>
                  )}
                  {morphPromptB && (
                    <div className="morph-prompt-preview">
                      <span className="field-hint">AI description:</span>
                      <span className="morph-prompt-text">{morphPromptB}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Settings */}
              <div className="morph-settings">
                <div className="field-group">
                  <span className="field-label">
                    Frames: {morphFrames} ({(morphFrames / fps).toFixed(1)}s at {fps} fps)
                  </span>
                  <input
                    type="range"
                    min={10}
                    max={120}
                    step={5}
                    value={morphFrames}
                    onChange={(e) => setMorphFrames(parseInt(e.target.value, 10))}
                    className="morph-slider"
                  />
                </div>

                <div className="field-group">
                  <span className="field-label">
                    Creativity: {morphCreativity.toFixed(2)}
                    {morphCreativity < 0.2 ? " (very smooth)" : morphCreativity < 0.4 ? " (smooth)" : morphCreativity < 0.6 ? " (balanced)" : " (dreamy)"}
                  </span>
                  <input
                    type="range"
                    min={0.05}
                    max={0.8}
                    step={0.05}
                    value={morphCreativity}
                    onChange={(e) => setMorphCreativity(parseFloat(e.target.value))}
                    className="morph-slider"
                  />
                </div>
              </div>

              {/* Motion preset */}
              <div className="field-group" style={{ marginBottom: 12 }}>
                <span className="field-label">Motion Preset</span>
                <div className="preset-chips">
                  {Object.entries(MOTION_PRESETS).map(([key, preset]) => (
                    <button
                      key={key}
                      className={`chip chip-sm ${morphPreset === key ? "active" : ""}`}
                      onClick={() => setMorphPreset(key)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Status */}
              {morphStatus === "running" && (
                <div className="morph-status">
                  <span className="morph-status-text">
                    Generating... {morphProgress}/{morphTotalFrames} frames
                  </span>
                  <div className="morph-progress-bar">
                    <div
                      className="morph-progress-fill"
                      style={{ width: `${morphTotalFrames ? (morphProgress / morphTotalFrames) * 100 : 0}%` }}
                    />
                  </div>
                </div>
              )}

              {morphError && (
                <div className="segment-error">{morphError}</div>
              )}

              {/* Video preview */}
              {morphVideoUrl && morphStatus === "ready" && (
                <div className="morph-video-preview">
                  <video
                    key={morphVideoUrl}
                    src={morphVideoUrl}
                    controls
                    autoPlay
                    loop
                  />
                </div>
              )}

              {/* Generate button */}
              <button
                className="btn btn-accent btn-block"
                onClick={startMorph}
                disabled={!morphImageA || !morphImageB || morphStatus === "running" || connected === false}
                style={{ marginTop: 12 }}
              >
                {morphStatus === "running"
                  ? "Generating..."
                  : morphStatus === "ready"
                    ? "Regenerate"
                    : "Generate Morph"}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className={`chat-panel ${chatOpen ? "open" : ""}`}>
        <div className="chat-panel-header">
          <span className="chat-panel-title">Assistant</span>
          <div className="chat-panel-actions">
            <button
              className="chat-panel-btn"
              onClick={createNewChat}
              title="New chat"
            >
              +
            </button>
            <button
              className="chat-panel-btn"
              onClick={() => setChatOpen(false)}
              title="Close"
            >
              &times;
            </button>
          </div>
        </div>

        {/* Chat list */}
        <div
          className="chat-list-toggle"
          onClick={() => setShowChatList((p) => !p)}
        >
          <span className="chat-list-arrow">
            {showChatList ? "\u25BE" : "\u25B8"}
          </span>
          <span>Chats ({chats.length})</span>
        </div>

        {showChatList && (
          <div className="chat-list">
            {chats.length === 0 && (
              <div className="chat-list-empty">No chats yet</div>
            )}
            {chats.map((chat) => (
              <div
                key={chat.id}
                className={`chat-list-item ${
                  activeChatId === chat.id ? "active" : ""
                }`}
                onClick={() => setActiveChatId(chat.id)}
              >
                {editingChatId === chat.id ? (
                  <input
                    className="chat-rename-input"
                    value={editingChatName}
                    onChange={(e) => setEditingChatName(e.target.value)}
                    onBlur={() => {
                      renameChat(chat.id, editingChatName || "Untitled");
                      setEditingChatId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        renameChat(chat.id, editingChatName || "Untitled");
                        setEditingChatId(null);
                      }
                      if (e.key === "Escape") setEditingChatId(null);
                    }}
                    autoFocus
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span
                    className="chat-list-name"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setEditingChatId(chat.id);
                      setEditingChatName(chat.name);
                    }}
                  >
                    {chat.name}
                  </span>
                )}
                <button
                  className="chat-list-delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteChat(chat.id);
                  }}
                  title="Delete chat"
                >
                  &times;
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Messages */}
        <div className="chat-messages" ref={chatMessagesRef}>
          {activeChat ? (
            <>
              {activeChat.messages.map((msg, i) => (
                <div key={i} className={`chat-msg chat-msg-${msg.role}`}>
                  <div className="chat-msg-label">
                    {msg.role === "user" ? "You" : "AI"}
                  </div>
                  {msg.role === "assistant" ? (
                    <div
                      className="chat-msg-text"
                      dangerouslySetInnerHTML={{
                        __html: renderMarkdown(msg.content),
                      }}
                    />
                  ) : (
                    <div className="chat-msg-text">{msg.content}</div>
                  )}
                </div>
              ))}
              {chatStreaming && streamingText && (
                <div className="chat-msg chat-msg-assistant">
                  <div className="chat-msg-label">AI</div>
                  <div
                    className="chat-msg-text"
                    dangerouslySetInnerHTML={{
                      __html: renderMarkdown(streamingText),
                    }}
                  />
                </div>
              )}
              {chatStreaming && !streamingText && (
                <div className="chat-msg chat-msg-assistant">
                  <div className="chat-msg-label">AI</div>
                  <div className="chat-msg-text chat-typing">Thinking...</div>
                </div>
              )}
            </>
          ) : (
            <div className="chat-empty">
              <div className="chat-empty-title">Start a conversation</div>
              <div>Ask about prompts, presets, or creative direction</div>
            </div>
          )}
        </div>

        {/* Input */}
        <div className="chat-input-area">
          <textarea
            className="chat-input"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendChatMessage();
              }
            }}
            placeholder="Ask about prompts, presets..."
            rows={2}
            disabled={chatStreaming}
          />
          <button
            className="chat-send-btn"
            onClick={sendChatMessage}
            disabled={chatStreaming || !chatInput.trim()}
          >
            {chatStreaming ? "..." : "Send"}
          </button>
        </div>
      </div>
    </div>
  );
}
