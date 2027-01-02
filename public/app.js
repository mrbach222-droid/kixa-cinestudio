import {
  WORKFLOW_MODES,
  analyzeModelCapabilities,
  estimateLocalShotCost,
  pickRecommendedModelId,
  findFallbackModel,
  collectShotReferenceAssets,
  buildKixaPayload,
} from "./kixa-router.js?v=17";

import {
  formatVnd,
  buildSrtSubtitles,
  getActiveSubtitleCue,
  normalizeSubtitleConfig,
  inspectSingleClipQC,
  proxyMediaUrl,
  createStoredZipBlob,
  triggerBlobDownload,
  mergeFilmInBrowser,
  captureVideoLastFrameBlob,
  VoiceRecorderController,
} from "./film-exporter.js?v=17";

import {
  CINEMA_PROGRESS_STEPS,
  FilmFactoryOrchestrator,
  isJobActiveState,
} from "./film-factory.js?v=17";

/* ======================== IndexedDB Storage ======================== */
const DB_NAME = "KixaCineStudioDB";
const STORE_NAME = "kv";

function openStudioDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGet(key) {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbSet(key, val) {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function uid(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const LEGACY_GRAIN_STYLE = "Điện ảnh 35mm chân thực, ánh sáng chiều sâu Kodak Vision3 500T, hạt phim tự nhiên";
const DEFAULT_4K_VISUAL_STYLE =
  "Điện ảnh thương mại 4K sắc nét chuẩn ARRI Alexa Mini LF, ống kính Master Prime T2.8 độ nét sâu rõ ràng từ tiền cảnh đến hậu cảnh, ánh sáng tản đều phơi sáng hằng định EV0, màu sắc trong trẻo chuẩn ACES, không nhiễu hạt";

function buildCrispLocationImagePrompt(proj, loc) {
  const style = proj?.visualStyle || DEFAULT_4K_VISUAL_STYLE;
  const detail = loc?.imagePrompt || loc?.atmosphere || loc?.name || "Không gian bối cảnh điện ảnh";
  if (proj?.projectKind === "product_ad") {
    return `${style}. Sân khấu studio quảng cáo ${loc?.name || ""}: ${detail}. Bệ trưng bày trung tâm HOÀN TOÀN TRỐNG (chưa đặt bất kỳ sản phẩm hay đồ vật nào ở giữa bệ để chuẩn bị ghép sản phẩm thật lên), đường nét sắc sảo 8K, ánh sáng studio thương mại rim-light & softbox cân bằng EV0 sáng rõ đồng nhất, không có sản phẩm, không có người, không chữ. [8K超清商业TVC广告摄影棚空镜展台，展台正中央完全空白无任何产品物品，全局均匀恒定布光，高锐度无噪点]`;
  }
  return `${style}. Bối cảnh gốc cố định ${loc?.name || ""}: ${detail}. Đường nét kiến trúc và vật dụng mài sắc rõ ràng đồng nhất từ tiền cảnh đến hậu cảnh, ánh sáng trường quay ba điểm tản đều cân bằng phơi sáng hằng định EV0 (vùng tối sáng rõ chi tiết, vùng sáng êm dịu không cháy sáng, không tối bốn góc vignette, không hạt nhiễu, không sương mờ), hoàn toàn không có người, không chữ. [8K超清商业电影级空镜场景概念图，全局均匀恒定布光，曝光均衡无暗部死黑无高光过曝，建筑与陈设边缘锐利清晰高微对比度，无暗角无雾气无噪点]`;
}

/* ======================== Default Showcase Project ======================== */
function createShowcaseProject() {
  return {
    id: "proj_demo_thuthiem",
    title: "Đêm Mưa Thủ Thiêm",
    bgmPreset: "emotional_piano",
    bgmTheme: "Nhạc nền Piano mộc & Strings ấm áp sâu lắng 72 BPM xuyên suốt toàn phim",
    aspectRatio: "16:9",
    visualStyle: DEFAULT_4K_VISUAL_STYLE,
    logline:
      "Lúc 2 giờ sáng trên cầu Thủ Thiêm sau cơn mưa rào, Minh — một nhiếp ảnh gia trẻ cầm chiếc máy ảnh cơ SLR bạc — phát hiện trong ống ngắm của mình hiện lên khung cảnh Sài Gòn ký ức từ 10 năm trước.",
    emotionalHook: "Có những khoảnh khắc chỉ hiện lên khi thành phố đã ngủ say... #PhimNganAI #DemMuaSaiGon #CamDong #BachStudio #ChuaLanh",
    moralMessage: "Ký ức về người thương yêu chưa bao giờ mất đi, nó chỉ chờ ta dừng lại để lắng nghe.",
    characters: [
      {
        id: uid("char"),
        tag: "char_1",
        name: "Minh",
        role: "Nam chính · Nhiếp ảnh gia đường phố (23 tuổi)",
        appearance:
          "Thanh niên Việt Nam 23 tuổi, tóc đen hơi ướt sau mưa, mặc áo khoác gió màu xanh rêu đậm, đeo máy ảnh cơ SLR màu bạc trước ngực, ánh mắt trầm tư.",
        imagePrompt:
          "Chân dung điện ảnh 35mm thanh niên Việt Nam 23 tuổi mặc áo khoác gió màu xanh rêu đậm, đeo máy ảnh cơ SLR màu bạc cổ điển trước ngực, đứng trên cầu đêm Sài Gòn sau cơn mưa, ánh đèn vàng phản chiếu mặt đường ướt, Kodak Vision3 500T",
        imageUrl: "/assets/demo-character.jpg",
        status: "ready",
      },
    ],
    locations: [
      {
        id: uid("loc"),
        tag: "loc_1",
        name: "Cầu Thủ Thiêm lúc 2h sáng",
        atmosphere: "Mặt nhựa đường ướt loáng sau mưa, đèn cao áp vàng ấm phản chiếu, xa xa là đường chân trời Sài Gòn mờ sương đêm.",
        imagePrompt:
          "Đại cảnh góc rộng anamorphic 35mm cầu Thủ Thiêm nhìn về trung tâm Sài Gòn lúc 2 giờ sáng sau cơn mưa nhỏ, mặt đường nhựa ướt phản chiếu ánh đèn vàng ấm, sương đêm điện ảnh, không có người",
        imageUrl: "/assets/demo-scene.jpg",
        status: "ready",
      },
    ],
    shots: [
      {
        id: uid("shot"),
        emotionalBeat: "Hồi 1 · Mở đầu giữ chân",
        title: "Cảnh toàn cầu Thủ Thiêm sau mưa",
        workflowMode: "i2v",
        modelId: "muse-video-2-sv1",
        camera: "Đại cảnh toàn (Wide Establishing Shot) — Flycam đẩy chậm về phía nhịp cầu chính, tiêu cự 24mm anamorphic",
        duration: 5,
        quality: "720p",
        enableAudio: true,
        characterTags: [],
        locationTag: "loc_1",
        startFrameUrl: "/assets/demo-scene.jpg",
        endFrameUrl: "",
        audioUrl: "",
        actionPrompt:
          "Gió đêm thổi nhẹ qua mặt cầu vắng lúc 2 giờ sáng, ánh đèn đường vàng cam rung rinh trên vũng nước mưa dưới mặt nhựa đường, thành phố phía xa lấp lánh trong màn sương mỏng.",
        dialogue: "",
        soundCue: "Tiếng gió đêm nhẹ hòa cùng tiếng mưa rơi tí tách xa xăm",
        estimatedCost: null,
        generationId: null,
        generationCode: null,
        status: "idle",
        progress: 0,
        videoUrl: "",
        errorMsg: "",
      },
      {
        id: uid("shot"),
        emotionalBeat: "Hồi 3 · Chi tiết chạm tim",
        title: "Minh nâng máy ảnh ngắm về phía sông",
        workflowMode: "multi_ref",
        modelId: "muse-video-2-sv1",
        camera: "Trung cảnh (Medium Shot) — Máy quay dolly vòng nhẹ 15 độ quanh nhân vật, tiêu cự 50mm f/1.4 xóa phông bokeh đèn đường",
        duration: 5,
        quality: "720p",
        enableAudio: true,
        characterTags: ["char_1"],
        locationTag: "loc_1",
        startFrameUrl: "",
        endFrameUrl: "",
        audioUrl: "",
        actionPrompt:
          "Minh tựa tay lên lan can sắt ướt mưa trên cầu, chậm rãi đưa chiếc máy ảnh cơ SLR màu bạc lên ngang tầm mắt và bấm cò màn trập, ánh đèn xe lướt nhẹ qua gương mặt.",
        dialogue: "Mỗi tấm phim chụp lúc hai giờ sáng đều giữ lại một điều thành phố đã quên.",
        soundCue: "Tiếng lên phim lách cách và tiếng màn trập cơ học vang rõ trong đêm tĩnh",
        estimatedCost: null,
        generationId: null,
        generationCode: null,
        status: "idle",
        progress: 0,
        videoUrl: "",
        errorMsg: "",
      },
      {
        id: uid("shot"),
        emotionalBeat: "Hồi 5 · Dư âm lắng đọng",
        title: "Cận mặt Minh rưng rưng dưới đèn vàng",
        workflowMode: "multi_ref",
        modelId: "muse-video-2-sv1",
        camera: "Cận cảnh (Close-up) — Ống kính 85mm f/1.4, ánh sáng ven ấm áp trên gương mặt",
        duration: 5,
        quality: "720p",
        enableAudio: true,
        characterTags: ["char_1"],
        locationTag: "loc_1",
        startFrameUrl: "",
        endFrameUrl: "",
        audioUrl: "",
        actionPrompt:
          "Cận cảnh gương mặt Minh nhìn thẳng đầy xúc động dưới ánh đèn vàng đêm mưa, khoé mắt rưng rưng ánh lên sự ngỡ ngàng khi cất lời nói.",
        dialogue: "Hóa ra khung hình năm ấy vẫn chưa từng biến mất.",
        soundCue: "Tiếng piano mộc mạc nhẹ nhàng hòa cùng tiếng mưa đêm",
        estimatedCost: null,
        generationId: null,
        generationCode: null,
        status: "idle",
        progress: 0,
        videoUrl: "",
        errorMsg: "",
      },
    ],
  };
}

function createBlankProject(index = 1) {
  return {
    id: uid("proj"),
    title: `Phim ngắn AI #${index}`,
    bgmPreset: "auto",
    bgmTheme: "",
    aspectRatio: "9:16",
    visualStyle: DEFAULT_4K_VISUAL_STYLE,
    logline: "",
    emotionalHook: "",
    moralMessage: "",
    characters: [],
    locations: [],
    shots: [
      {
        id: uid("shot"),
        emotionalBeat: "Hồi 1 · Mở đầu",
        title: "Cảnh mở đầu",
        workflowMode: "multi_ref",
        modelId: "muse-video-2-sv1",
        camera: "Trung cảnh Master Prime 35mm T2.8 độ nét sâu rõ bối cảnh — Dolly push-in đẩy chậm đều",
        duration: 15,
        quality: "720p",
        enableAudio: true,
        characterTags: [],
        locationTag: "",
        startFrameUrl: "",
        endFrameUrl: "",
        audioUrl: "",
        actionPrompt: "",
        dialogue: "",
        soundCue: "",
        estimatedCost: null,
        generationId: null,
        generationCode: null,
        status: "idle",
        progress: 0,
        videoUrl: "",
        errorMsg: "",
      },
    ],
  };
}

/* ======================== Global Studio State ======================== */
const state = {
  apiKey: localStorage.getItem("kixa_api_key") || "",
  protagonistImageUrl: localStorage.getItem("bach_protagonist_url") || "",
  protagonistThumb: localStorage.getItem("bach_protagonist_thumb") || "",
  protagonistHint: localStorage.getItem("bach_protagonist_hint") || "",
  productImageUrl: localStorage.getItem("bach_product_url") || "",
  productThumb: localStorage.getItem("bach_product_thumb") || "",
  experienceMode: localStorage.getItem("bach_experience_mode") || "auto_film",
  afExportedBlob: null,
  afExportedExt: "mp4",
  afExportedUrl: "",
  creatorMode: "short_film",
  autoEnhanceStoryboard: localStorage.getItem("bach_auto_enhance") !== "0",
  bibleCharsCollapsed: false,
  bibleLocsCollapsed: false,
  collapsedBibleCardIds: new Set(),
  expandedShotIds: new Set(),
  initializedCollapseProjectIds: new Set(),
  dpRefImageUrl: "",
  serverHasDefaultKey: false,
  kvSyncAvailable: false,
  wallet: { balance: null, concurrency: 10, totalUsed: null },
  models: [],
  families: [],
  uploadedAssetCache: {}, // maps local "/assets/..." -> "https://kixa.media/u/..."
  projects: [],
  activeProjectId: null,
  activeTab: "script",
  catalogTargetShotId: null, // if opened from a specific shot card to pick a server
  recordingTargetShotId: null,
  recordedBlob: null,
  recordedFilename: "",
  cinemaPlayingAll: false,
  cinemaCurrentIndex: 0,
  pollTimer: null,
};


function getProjectSubtitleConfig(proj) {
  if (!proj) return normalizeSubtitleConfig(null);
  proj.subtitleConfig = normalizeSubtitleConfig(proj.subtitleConfig);
  return proj.subtitleConfig;
}

function syncSubtitleControlsFromProject(proj) {
  const cfg = getProjectSubtitleConfig(proj);
  const pSel = document.getElementById("cinema-player-sub-mode");
  const bSel = document.getElementById("export-subtitle-mode");
  const sSel = document.getElementById("export-srt-mode");
  if (pSel) pSel.value = cfg.playerMode;
  if (bSel) bSel.value = cfg.burnMode;
  if (sSel) sSel.value = cfg.srtMode;
  if (cfg.playerMode === "none") {
    const ov = document.getElementById("cinema-subtitle-overlay");
    if (ov) ov.innerHTML = "";
  }
}

function getActiveProject() {
  return state.projects.find((p) => p.id === state.activeProjectId) || state.projects[0];
}

function hasEffectiveApiKey() {
  return Boolean(state.apiKey || state.serverHasDefaultKey);
}

/* ======================== Toast & Modal Helpers ======================== */
function showToast(message, type = "info") {
  const stack = document.getElementById("toast-stack");
  const el = document.createElement("div");
  el.className = `toast-item ${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4600);
}

function openModal(id) {
  document.getElementById(id)?.classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id)?.classList.add("hidden");
}

/* ======================== API Client ======================== */
async function apiFetch(path, options = {}) {
  const { timeoutMs = 65000, maxRetries = 2, signal: outerSignal, ...fetchOpts } = options;
  const headers = new Headers(fetchOpts.headers || {});
  if (state.apiKey) {
    headers.set("X-Kixa-Key", state.apiKey);
  }
  if (fetchOpts.body && !(fetchOpts.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let attempt = 0;
  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Quá thời gian kết nối máy chủ (Timeout).")), timeoutMs);
    const onOuterAbort = () => controller.abort(outerSignal?.reason || new Error("Đã huỷ yêu cầu."));
    if (outerSignal) {
      if (outerSignal.aborted) {
        clearTimeout(timer);
        throw new Error("Đã huỷ tiến trình.");
      }
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }

    try {
      const resp = await fetch(path, { ...fetchOpts, headers, signal: controller.signal });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const isTransient = [429, 502, 503, 504].includes(resp.status) && data?.code !== "server_maintenance";
        if (isTransient && attempt < maxRetries && !(fetchOpts.body instanceof FormData)) {
          attempt += 1;
          await new Promise((r) => setTimeout(r, 900 * attempt));
          continue;
        }
        const msg =
          data?.message ||
          data?.error?.message ||
          `Yêu cầu không thành công (HTTP ${resp.status})`;
        const err = new Error(msg);
        err.status = resp.status;
        err.code = data?.code || data?.error?.code || "";
        err.payload = data;
        throw err;
      }
      return data;
    } catch (err) {
      const isAbortByUser = Boolean(outerSignal?.aborted);
      const isNetworkOrTimeout =
        !isAbortByUser &&
        !err.status &&
        (err.name === "AbortError" || err.name === "TypeError" || /timeout|network|fetch/i.test(err.message || ""));
      if (isNetworkOrTimeout && attempt < maxRetries && !(fetchOpts.body instanceof FormData)) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (outerSignal) outerSignal.removeEventListener("abort", onOuterAbort);
    }
  }
}

function sanitizeUploadFilename(name = "asset.jpg", fallbackExt = "jpg") {
  const clean = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!clean || !clean.includes(".")) {
    return `asset_${Date.now()}.${fallbackExt}`;
  }
  return clean;
}

async function normalizeImageFileForKixa(fileOrBlob, filename = "photo.jpg", maxDim = 1600) {
  // Read bytes into RAM immediately so iOS Safari never revokes temporary Photo Library handles
  const rawBuf = await fileOrBlob.arrayBuffer();
  const rawMime = (fileOrBlob.type || "").toLowerCase();
  const isLikelyImage =
    rawMime.startsWith("image/") ||
    /\.(jpg|jpeg|png|webp|heic|heif|avif|bmp|gif)$/i.test(filename || fileOrBlob.name || "");

  if (!isLikelyImage) {
    return {
      blob: new Blob([rawBuf], { type: rawMime || "application/octet-stream" }),
      filename: sanitizeUploadFilename(filename || fileOrBlob.name, "bin"),
      thumbDataUrl: "",
    };
  }

  const memBlob = new Blob([rawBuf], { type: rawMime || "image/jpeg" });
  const objUrl = URL.createObjectURL(memBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = (err) => reject(err);
      el.src = objUrl;
    });

    const w = img.naturalWidth || img.width || 1024;
    const h = img.naturalHeight || img.height || 1024;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    const outW = Math.max(1, Math.round(w * scale));
    const outH = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#101216";
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);

    // Small thumbnail data URL for instant zero-network avatar preview
    const thumbScale = Math.min(1, 240 / Math.max(outW, outH));
    const thumbCanvas = document.createElement("canvas");
    thumbCanvas.width = Math.max(1, Math.round(outW * thumbScale));
    thumbCanvas.height = Math.max(1, Math.round(outH * thumbScale));
    thumbCanvas.getContext("2d").drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
    const thumbDataUrl = thumbCanvas.toDataURL("image/jpeg", 0.82);

    const jpegBlob = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.9)
    );
    if (jpegBlob && jpegBlob.size > 0) {
      return {
        blob: jpegBlob,
        filename: `photo_${Date.now()}.jpg`,
        thumbDataUrl,
      };
    }
  } catch {
    // Fallback to raw buffered bytes if browser cannot canvas-decode (e.g. unrendered HEIC on desktop)
  } finally {
    URL.revokeObjectURL(objUrl);
  }

  if (/\.hei[cf]$/i.test(filename || fileOrBlob.name || "") || rawMime.includes("heic") || rawMime.includes("heif")) {
    throw new Error(
      "Trình duyệt không giải mã được định dạng ảnh HEIC này. Vui lòng chụp màn hình ảnh đó hoặc chọn ảnh JPG/PNG."
    );
  }

  return {
    blob: memBlob,
    filename: sanitizeUploadFilename(filename || fileOrBlob.name, "jpg"),
    thumbDataUrl: "",
  };
}

async function uploadBlobToKixa(fileOrBlob, filename = "asset.jpg", returnMeta = false) {
  const prepared = await normalizeImageFileForKixa(fileOrBlob, filename);
  const fd = new FormData();
  fd.append("file", prepared.blob, prepared.filename);
  const res = await apiFetch("/api/kixa/uploads", {
    method: "POST",
    body: fd,
  });
  const remoteUrl = res?.url || res?.data?.url || "";
  if (!remoteUrl) {
    throw new Error("KIXA không trả về đường dẫn tệp sau khi tải lên.");
  }
  return returnMeta ? { url: remoteUrl, thumbDataUrl: prepared.thumbDataUrl } : remoteUrl;
}

/**
 * Ensures any local demo path (e.g., `/assets/demo-character.jpg`) is uploaded to KIXA once and cached as an HTTPS URL.
 */
async function ensureHttpsUrlsForProjectAssets(urls) {
  for (const u of urls) {
    if (!u || u.startsWith("https://") || u.startsWith("http://")) continue;
    if (state.uploadedAssetCache[u]) continue;
    const resp = await fetch(u);
    if (!resp.ok) continue;
    const blob = await resp.blob();
    const fname = u.split("/").pop() || "reference.jpg";
    const remoteUrl = await uploadBlobToKixa(blob, fname);
    state.uploadedAssetCache[u] = remoteUrl;
  }
}

function resolveHttpsUrlSync(u) {
  if (!u) return "";
  if (state.uploadedAssetCache[u]) return state.uploadedAssetCache[u];
  return u;
}

/* ======================== Persistence & Cloud Sync ======================== */
let saveDebounce = null;
function scheduleSave(pushCloud = false) {
  clearTimeout(saveDebounce);
  saveDebounce = setTimeout(async () => {
    await dbSet("studio_state", {
      projects: state.projects,
      activeProjectId: state.activeProjectId,
      uploadedAssetCache: state.uploadedAssetCache,
    });
    const dot = document.getElementById("sync-dot");
    const label = document.getElementById("sync-label");
    dot?.classList.add("synced");
    if (label) label.textContent = "Đã lưu máy này";

    if (pushCloud && state.kvSyncAvailable && hasEffectiveApiKey()) {
      await pushProjectsToCloud(true);
    }
  }, 250);
}

async function pushProjectsToCloud(silent = false) {
  try {
    const res = await apiFetch("/api/sync", {
      method: "PUT",
      body: JSON.stringify({
        projects: state.projects,
        activeProjectId: state.activeProjectId,
      }),
    });
    if (res.kvAvailable && res.synced) {
      document.getElementById("sync-label").textContent = "Đã đồng bộ Cloud";
      if (!silent) showToast("Đã đẩy toàn bộ dự án lên Cloudflare KV để mở trên thiết bị khác!", "success");
    } else if (!silent) {
      showToast(res.message || "Chưa bật KV trên Worker. Bạn có thể dùng nút Xuất file .kixafilm.json.", "info");
    }
  } catch (err) {
    if (!silent) showToast(err.message, "error");
  }
}

async function pullProjectsFromCloud() {
  try {
    const res = await apiFetch("/api/sync");
    if (!res.kvAvailable) {
      showToast("Worker chưa gắn KV Namespace (PROJECTS_KV). Hãy dùng Xuất/Nhập file .kixafilm.json hoặc chạy npm run deploy:kv.", "info");
      return;
    }
    if (!res.hasData || !res.data?.projects?.length) {
      showToast("Chưa có bản lưu dự án nào trên Cloud ứng với API Key này.", "info");
      return;
    }
    state.projects = res.data.projects;
    state.activeProjectId = res.data.activeProjectId || state.projects[0].id;
    scheduleSave(false);
    renderAll();
    showToast(`Đã tải ${state.projects.length} dự án phim từ Cloud về thiết bị này!`, "success");
  } catch (err) {
    showToast(err.message, "error");
  }
}

/* ======================== KIXA Catalog & Wallet ======================== */
async function loadKixaCatalog() {
  const badge = document.getElementById("catalog-status-badge");
  try {
    const [famRes, modRes] = await Promise.all([
      apiFetch("/api/kixa/families"),
      apiFetch("/api/kixa/models"),
    ]);
    state.families = famRes?.data || [];
    state.models = modRes?.data || [];
    if (badge) {
      badge.textContent = `Xưởng phim AI · ${state.models.length} máy chủ trực tuyến`;
    }
    const catBtn = document.getElementById("btn-open-catalog");
    if (catBtn) {
      catBtn.textContent = `Tra cứu ${state.models.length} Máy chủ KIXA`;
    }
    populateCatalogFilters();
    populateDirectPromptCatalog();
    renderStoryboard();
  } catch (err) {
    if (badge) badge.textContent = "Chế độ ngoại tuyến (chưa tải được danh mục)";
  }
}

async function refreshWalletBalance(silent = true) {
  const dot = document.getElementById("key-status-dot");
  const balText = document.getElementById("wallet-balance-text");
  if (!hasEffectiveApiKey()) {
    dot?.classList.remove("connected");
    if (balText) balText.textContent = "Nhập API Key";
    return;
  }

  try {
    const cred = await apiFetch("/api/kixa/credits");
    state.wallet.balance = cred.balance ?? cred.credits ?? 0;
    state.wallet.concurrency = cred.concurrency || 10;
    state.wallet.totalUsed = cred.totalUsed ?? 0;

    dot?.classList.add("connected");
    if (balText) balText.textContent = formatVnd(state.wallet.balance);

    document.getElementById("modal-balance-val").textContent = formatVnd(state.wallet.balance);
    document.getElementById("modal-concurrency-val").textContent = String(state.wallet.concurrency);
    document.getElementById("modal-totalused-val").textContent = formatVnd(state.wallet.totalUsed);

    if (!silent) {
      showToast(`Kết nối ví KIXA thành công! Số dư: ${formatVnd(state.wallet.balance)}`, "success");
    }
  } catch (err) {
    dot?.classList.remove("connected");
    if (balText) balText.textContent = "Lỗi API Key";
    if (!silent) showToast(err.message, "error");
  }
}

/* ======================== Rendering UI ======================== */
function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".stage-tab, .mob-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.id === `pane-${tabName}`);
  });
  if (tabName === "storyboard") {
    const chk = document.getElementById("chk-auto-enhance-storyboard");
    if (chk) chk.checked = state.autoEnhanceStoryboard;
    if (state.autoEnhanceStoryboard && hasEffectiveApiKey()) {
      autoEnhanceAllStoryboardPrompts(getActiveProject(), { force: false, notify: false });
    }
  }
  if (tabName === "cinema") {
    renderCinemaTab();
  }
}

function renderHeaderAndBadges() {
  const proj = getActiveProject();
  const select = document.getElementById("project-select");
  select.innerHTML = "";
  for (const p of state.projects) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = `${p.title} (${p.aspectRatio})`;
    opt.selected = p.id === proj.id;
    select.appendChild(opt);
  }

  const bibleCount = (proj.characters?.length || 0) + (proj.locations?.length || 0);
  const shotCount = proj.shots?.length || 0;
  const readyCount = (proj.shots || []).filter((s) => Boolean(s.videoUrl)).length;

  document.getElementById("badge-bible-count").textContent = String(bibleCount);
  document.getElementById("badge-shot-count").textContent = String(shotCount);
  document.getElementById("badge-ready-count").textContent = `${readyCount}/${shotCount}`;
}

function renderProtagonistBar() {
  const imgEl = document.getElementById("protagonist-preview-img");
  const placeholderEl = document.getElementById("protagonist-placeholder-text");
  const clearBtn = document.getElementById("btn-clear-protagonist");
  const statusEl = document.getElementById("protagonist-status-note");
  const descInput = document.getElementById("auto-main-char-desc");

  if (descInput && document.activeElement !== descInput) {
    descInput.value = state.protagonistHint || "";
  }

  if (!imgEl || !placeholderEl || !clearBtn || !statusEl) return;

  if (state.protagonistImageUrl) {
    imgEl.src = state.protagonistThumb || proxyMediaUrl(state.protagonistImageUrl);
    imgEl.onerror = () => {
      if (imgEl.src !== state.protagonistImageUrl && state.protagonistImageUrl.startsWith("http")) {
        imgEl.src = state.protagonistImageUrl;
      }
    };
    imgEl.classList.remove("hidden");
    placeholderEl.classList.add("hidden");
    clearBtn.classList.remove("hidden");
    statusEl.textContent = "Đã khoá mặt NV chính · Các nhân vật phụ sẽ tự tạo ngẫu nhiên (0 đ)";
    statusEl.style.color = "var(--accent-gold)";
  } else {
    imgEl.removeAttribute("src");
    imgEl.classList.add("hidden");
    placeholderEl.classList.remove("hidden");
    clearBtn.classList.add("hidden");
    statusEl.textContent = "Chưa chọn ảnh (tải 1 ảnh lên để khoá mặt NV chính, hoặc để AI tự tạo)";
    statusEl.style.color = "";
  }
}

function renderScriptTab() {
  renderProtagonistBar();
  renderProductUploadBar();
  renderCreatorModeBar();
  const proj = getActiveProject();
  const bgmSel = document.getElementById("film-bgm-preset");
  if (bgmSel) bgmSel.value = proj.bgmPreset || "auto";
  document.getElementById("film-title").value = proj.title || "";
  document.getElementById("film-aspect").value = proj.aspectRatio || "16:9";

  const styleSelect = document.getElementById("film-style");
  const hasStyleOption = Array.from(styleSelect.options).some((o) => o.value === proj.visualStyle);
  if (!hasStyleOption && proj.visualStyle) {
    const customOpt = document.createElement("option");
    customOpt.value = proj.visualStyle;
    customOpt.textContent = proj.visualStyle.slice(0, 48);
    styleSelect.appendChild(customOpt);
  }
  styleSelect.value = proj.visualStyle || styleSelect.options[0].value;
  document.getElementById("film-logline").value = proj.logline || "";

  const totalDur = (proj.shots || []).reduce((acc, s) => acc + (Number(s.duration) || 5), 0);
  const totalVideoCost = (proj.shots || []).reduce((acc, s) => {
    const m = state.models.find((x) => x.id === s.modelId);
    return acc + estimateLocalShotCost(s, m);
  }, 0);

  const mins = Math.floor(totalDur / 60);
  const secs = totalDur % 60;
  const durFormatted = mins > 0 ? `${mins}p ${secs}s (${totalDur}s)` : `${totalDur} giây`;

  const statsEl = document.getElementById("project-overview-stats");
  statsEl.innerHTML = `
    <div class="stat-tile">
      <span>Tổng thời lượng phim</span>
      <strong>${durFormatted}</strong>
    </div>
    <div class="stat-tile">
      <span>Nhân vật & Bối cảnh</span>
      <strong>${(proj.characters?.length || 0) + (proj.locations?.length || 0)} hồ sơ</strong>
    </div>
    <div class="stat-tile">
      <span>Dự kiến tiền Video</span>
      <strong style="color:var(--accent-gold)">~${formatVnd(totalVideoCost)}</strong>
    </div>
  `;

  const metaBox = document.getElementById("emotional-meta-box");
  if (metaBox) {
    if (proj.moralMessage || proj.emotionalHook) {
      metaBox.classList.remove("hidden");
      metaBox.innerHTML = `
        ${proj.moralMessage ? `<div class="moral-line"><strong>Thông điệp chạm cảm xúc:</strong> ${escapeHtml(proj.moralMessage)}</div>` : ""}
        ${proj.emotionalHook ? `<div class="hook-line">${escapeHtml(proj.emotionalHook)}</div>` : ""}
        ${
          proj.emotionalHook
            ? `<div><button type="button" id="btn-copy-viral-caption" class="btn btn-secondary btn-xs">Chép Caption &amp; Hashtag đăng TikTok/Reels</button></div>`
            : ""
        }
      `;
      document.getElementById("btn-copy-viral-caption")?.addEventListener("click", () => {
        navigator.clipboard?.writeText(proj.emotionalHook);
        showToast("Đã chép Caption & Hashtag viral vào bộ nhớ tạm!", "success");
      });
    } else {
      metaBox.classList.add("hidden");
      metaBox.innerHTML = "";
    }
  }

  const outlineEl = document.getElementById("script-outline-list");
  if (!proj.shots?.length) {
    outlineEl.innerHTML = `<p class="panel-desc">Chưa có cảnh nào. Hãy bấm nút "Tự Động Sáng Tác Phim 1–2 Phút (Muse 70đ)" ở khung trên cùng!</p>`;
    return;
  }

  outlineEl.innerHTML = proj.shots
    .map((s, idx) => {
      const m = state.models.find((x) => x.id === s.modelId);
      const est = estimateLocalShotCost(s, m);
      return `
      <div class="outline-item">
        <div class="outline-head">
          <span>
            <span class="shot-idx">#${String(idx + 1).padStart(2, "0")}</span>
            ${s.emotionalBeat ? `<span class="beat-badge" style="margin:0 5px">${escapeHtml(s.emotionalBeat)}</span>` : ""}
            ${escapeHtml(s.title || "Cảnh quay")}
          </span>
          <span class="mono">${s.duration || 5}s · ~${formatVnd(est)}</span>
        </div>
        <p class="outline-body">${escapeHtml(s.actionPrompt || "Chưa có mô tả hành động.")}</p>
      </div>
    `;
    })
    .join("");
}

function renderBibleTab() {
  const proj = getActiveProject();
  const charGrid = document.getElementById("characters-grid");
  const locGrid = document.getElementById("locations-grid");
  const charCountEl = document.getElementById("count-bible-chars");
  const locCountEl = document.getElementById("count-bible-locs");
  const charIconEl = document.getElementById("icon-bible-chars");
  const locIconEl = document.getElementById("icon-bible-locs");

  if (charCountEl) charCountEl.textContent = `${proj.characters.length} hồ sơ`;
  if (locCountEl) locCountEl.textContent = `${proj.locations.length} không gian`;
  if (charIconEl) charIconEl.innerHTML = state.bibleCharsCollapsed ? "+" : "&minus;";
  if (locIconEl) locIconEl.innerHTML = state.bibleLocsCollapsed ? "+" : "&minus;";
  charGrid.classList.toggle("hidden", Boolean(state.bibleCharsCollapsed));
  locGrid.classList.toggle("hidden", Boolean(state.bibleLocsCollapsed));

  if (!proj.characters.length) {
    charGrid.innerHTML = `<div class="panel-desc">Chưa có nhân vật nào. Bấm "+ Thêm NV Chính" hoặc "+ Thêm Nhân vật phụ (NPC)" ở trên.</div>`;
  } else {
    charGrid.innerHTML = proj.characters
      .map((c, idx) => {
        const isCollapsed = state.collapsedBibleCardIds.has(c.id);
        const isNpc = Boolean(c.isNpc || /phụ|npc/i.test(c.role || ""));
        const kindLabel = c.isProduct ? "SẢN PHẨM" : isNpc ? `NPC PHỤ` : idx === 0 ? "NV CHÍNH" : `NHÂN VẬT ${idx + 1}`;
        return `
      <article class="bible-card ${isCollapsed ? "collapsed" : ""}" data-char-id="${c.id}">
        <div class="bible-card-collapse-bar js-toggle-bible-card" data-item-id="${c.id}">
          <div style="display:flex;align-items:center;gap:8px;min-width:0">
            <span class="pm-icon">${isCollapsed ? "+" : "&minus;"}</span>
            <span class="${isNpc ? "npc-role-badge" : "shot-number-badge"}">${kindLabel}</span>
            <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(c.name || "Chưa đặt tên")}</strong>
          </div>
          <span class="mono" style="font-size:0.75rem;color:${c.imageUrl ? "#7ddc9a" : "var(--text-secondary)"}">${
            c.imageUrl ? "✓ Đã khoá ảnh" : "Khoá chữ 0đ"
          }</span>
        </div>
        <div class="bible-visual">
          ${
            c.imageUrl
              ? `<img src="${escapeAttr(proxyMediaUrl(c.imageUrl))}" alt="${escapeAttr(c.name)}" />`
              : `<div class="bible-empty-img">${
                  c.status === "rendering"
                    ? "Đang tạo ảnh trên Muse Image..."
                    : isNpc
                    ? "Chưa có ảnh (Có thể để trống khoá ngoại hình bằng chữ 0 đ, hoặc bấm Tạo ảnh 160 đ)"
                    : "Chưa có ảnh nhân vật gốc"
                }</div>`
          }
        </div>
        <div class="bible-body">
          <div class="bible-card-top">
            <input type="text" class="input-text input-sm js-char-field" data-field="name" value="${escapeAttr(c.name)}" placeholder="Tên nhân vật / NPC" />
            <button type="button" class="btn btn-danger-ghost btn-xs js-del-char" title="Xoá nhân vật">&times;</button>
          </div>
          <input type="text" class="input-text input-sm js-char-field" data-field="role" value="${escapeAttr(c.role || "")}" placeholder="Vai trò (VD: Nhân vật phụ NPC - Cô bán trà đá)" />
          <textarea class="input-textarea input-sm js-char-field" data-field="imagePrompt" rows="3" placeholder="Mô tả cố định gương mặt, độ tuổi, trang phục (giữ đồng nhất xuyên suốt các cảnh)...">${escapeHtml(c.imagePrompt || c.appearance || "")}</textarea>
          <div class="bible-actions">
            <button type="button" class="btn btn-primary btn-xs js-gen-char-img" ${c.status === "rendering" ? "disabled" : ""}>
              ${c.status === "rendering" ? "Đang dựng..." : "Tạo ảnh AI (160 đ)"}
            </button>
            <label class="btn btn-secondary btn-xs file-label-btn">
              Tải ảnh lên
              <input type="file" class="js-upload-char-img" accept="image/*" hidden />
            </label>
          </div>
        </div>
        </div>
      </article>
    `;
      })
      .join("");
  }

  if (!proj.locations.length) {
    locGrid.innerHTML = `<div class="panel-desc">Chưa có bối cảnh nào. Bấm "+ Thêm Bối cảnh khác" để thêm không gian quay nối tiếp.</div>`;
  } else {
    locGrid.innerHTML = proj.locations
      .map((l, idx) => {
        const isCollapsed = state.collapsedBibleCardIds.has(l.id);
        return `
      <article class="bible-card ${isCollapsed ? "collapsed" : ""}" data-loc-id="${l.id}">
        <div class="bible-card-collapse-bar js-toggle-bible-card" data-item-id="${l.id}">
          <div style="display:flex;align-items:center;gap:8px;min-width:0">
            <span class="pm-icon">${isCollapsed ? "+" : "&minus;"}</span>
            <span class="shot-number-badge">BỐI CẢNH ${idx + 1}</span>
            <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(l.name || "Không gian quay")}</strong>
          </div>
          <span class="mono" style="font-size:0.75rem;color:${l.imageUrl ? "#7ddc9a" : "var(--text-secondary)"}">${
            l.imageUrl ? "✓ Đã có ảnh 8K" : "Chưa có ảnh"
          }</span>
        </div>
        <div class="bible-visual">
          ${
            l.imageUrl
              ? `<img src="${escapeAttr(proxyMediaUrl(l.imageUrl))}" alt="${escapeAttr(l.name)}" />`
              : `<div class="bible-empty-img">${l.status === "rendering" ? "Đang tạo ảnh bối cảnh 8K..." : "Chưa có ảnh bối cảnh"}</div>`
          }
        </div>
        <div class="bible-body">
          <div class="bible-card-top">
            <input type="text" class="input-text input-sm js-loc-field" data-field="name" value="${escapeAttr(l.name)}" placeholder="Tên bối cảnh" />
            <button type="button" class="btn btn-danger-ghost btn-xs js-del-loc" title="Xoá bối cảnh">&times;</button>
          </div>
          <textarea class="input-textarea input-sm js-loc-field" data-field="imagePrompt" rows="3" placeholder="Mô tả sơ đồ không gian cố định (cửa bên trái/phải, bàn ghế, hướng đường, ánh sáng EV0)...">${escapeHtml(l.imagePrompt || l.atmosphere || "")}</textarea>
          <div class="bible-actions">
            <button type="button" class="btn btn-primary btn-xs js-gen-loc-img" ${l.status === "rendering" ? "disabled" : ""}>
              ${l.status === "rendering" ? "Đang dựng..." : "Tạo ảnh AI (160 đ)"}
            </button>
            <label class="btn btn-secondary btn-xs file-label-btn">
              Tải ảnh lên
              <input type="file" class="js-upload-loc-img" accept="image/*" hidden />
            </label>
          </div>
        </div>
      </article>
    `;
      })
      .join("");
  }
}

function getModelLabel(modelId, shot = null) {
  const m = state.models.find((x) => x.id === modelId);
  if (!m) return modelId;
  const price = shot ? estimateLocalShotCost(shot, m) : m.price_from;
  return `${m.version || m.family_name || ""} · ${m.server || ""} (~${formatVnd(price)})`;
}

function renderStoryboard() {
  const proj = getActiveProject();
  const autoChk = document.getElementById("chk-auto-enhance-storyboard");
  if (autoChk) autoChk.checked = state.autoEnhanceStoryboard;
  updateAutoEnhanceHeaderStatus(proj);
  const container = document.getElementById("shots-container");
  const isPortrait = proj.aspectRatio === "9:16";

  const totalDur = (proj.shots || []).reduce((acc, s) => acc + (Number(s.duration) || 5), 0);
  const totalEstimated = (proj.shots || []).reduce((sum, s) => {
    const m = state.models.find((x) => x.id === s.modelId);
    return sum + estimateLocalShotCost(s, m);
  }, 0);

  const summaryEl = document.getElementById("batch-cost-summary");
  if (summaryEl) {
    summaryEl.textContent = `Tổng ${proj.shots.length} cảnh (${totalDur} giây) · Dự kiến toàn phim ~${formatVnd(totalEstimated)} (ưu tiên Muse 70đ có tiếng · bấm "Báo giá chính xác toàn phim" trước khi chạy).`;
  }

  // Ensure at least Shot 1 is open initially when a project hasn't initialized expandedShotIds
  const shotList = proj.shots || [];
  if (shotList.length > 0 && !state.initializedCollapseProjectIds.has(proj.id)) {
    state.initializedCollapseProjectIds.add(proj.id);
    state.expandedShotIds.add(shotList[0].id);
  }

  const pillsEl = document.getElementById("storyboard-shot-pills");
  if (pillsEl) {
    pillsEl.innerHTML = shotList
      .map((sh, i) => {
        const isOpen = state.expandedShotIds.has(sh.id);
        const isReady = Boolean(sh.videoUrl);
        return `<button type="button" class="shot-jump-pill js-jump-shot-pill ${isOpen ? "open" : ""} ${
          isReady ? "ready" : ""
        }" data-shot-id="${sh.id}">${isOpen ? "−" : "+"} Cảnh ${i + 1}${isReady ? " ✓" : ""}</button>`;
      })
      .join("");
  }

  container.innerHTML = shotList
    .map((shot, idx) => {
      const refs = collectShotReferenceAssets(shot, proj);
      const modelObj = state.models.find((m) => m.id === shot.modelId);
      const localEst = estimateLocalShotCost(shot, modelObj);
      const statusLabels = {
        idle: "Chưa dựng",
        queued: "Đang xếp hàng",
        processing: `Đang dựng ${shot.progress || 0}%`,
        succeeded: "Hoàn tất",
        failed: "Lỗi (Đã hoàn tiền)",
        cancelled: "Đã huỷ",
      };

      const posterImg = shot.startFrameUrl || refs[0]?.url || "";
      const isExpanded = state.expandedShotIds.has(shot.id);
      const pmSign = isExpanded ? "&minus;" : "+";

      return `
      <article class="shot-card shot-v15 ${isExpanded ? "" : "collapsed"}" id="shot-card-${shot.id}" data-shot-id="${shot.id}">
        <div class="shot-accordion-bar js-toggle-shot-collapse">
          <div class="shot-accordion-left">
            <span class="pm-icon js-shot-pm-icon">${pmSign}</span>
            <span class="shot-number-badge">CẢNH ${String(idx + 1).padStart(2, "0")}</span>
            <span class="shot-accordion-title">${escapeHtml(shot.title || `Cảnh ${idx + 1}`)}</span>
            <span class="shot-status-chip ${shot.status || "idle"}" style="position:static">${
              statusLabels[shot.status || "idle"] || shot.status
            }</span>
          </div>
          <div class="shot-accordion-right">
            <span class="mono" style="font-size:0.78rem;color:var(--accent-gold)">${shot.duration || 5}s · ~${formatVnd(
              shot.estimatedCost || localEst
            )}</span>
            <button type="button" class="btn btn-primary btn-xs js-render-shot" ${
              shot.status === "queued" || shot.status === "processing" ? "disabled" : ""
            }>${shot.videoUrl ? "Render lại" : "Render"}</button>
          </div>
        </div>
        <div class="shot-collapsible-grid">
        <div class="shot-preview-col">
          <div class="shot-viewport ${isPortrait ? "portrait" : ""}">
            ${
              shot.videoUrl
                ? `<video src="${escapeAttr(proxyMediaUrl(shot.videoUrl))}" controls playsinline preload="metadata"></video>`
                : posterImg
                ? `<img src="${escapeAttr(proxyMediaUrl(posterImg))}" alt="Keyframe preview" />`
                : `<span class="bible-empty-img">Chưa có video / keyframe</span>`
            }
            <span class="shot-status-chip ${shot.status || "idle"}">${statusLabels[shot.status || "idle"] || shot.status}</span>
          </div>

          ${
            shot.status === "queued" || shot.status === "processing"
              ? `<div class="progress-track"><div class="progress-fill" style="width:${Math.max(8, shot.progress || 10)}%"></div></div>`
              : ""
          }

          ${shot.errorMsg ? `<div class="field-hint" style="color:hsl(4,85%,72%)">${escapeHtml(shot.errorMsg)}</div>` : ""}

          <div class="shot-ref-tray">
            ${refs
              .map(
                (r, rIdx) => `
              <span class="ref-thumb" title="${escapeAttr(r.label)}">
                <img src="${escapeAttr(proxyMediaUrl(r.url))}" alt="" />
                <span>#${rIdx + 1} ${escapeHtml(r.label)}</span>
              </span>
            `
              )
              .join("")}
            ${shot.extendVideoUrl ? `<span class="ref-thumb"><span>Nối trực tiếp video cảnh trước</span></span>` : ""}
            ${shot.audioUrl ? `<span class="ref-thumb"><span>Đã gắn file Thoại</span></span>` : ""}
          </div>

          <div class="bible-actions">
            ${
              idx > 0
                ? `<button type="button" class="btn btn-secondary btn-xs js-chain-prev-shot" title="Lấy đúng khung hình cuối của cảnh ${idx} để khoá nối tiếp không giật (0 đ)">
                    Nối từ cảnh ${idx} (0 đ)
                  </button>`
                : ""
            }
            <button type="button" class="btn btn-ghost btn-xs js-gen-shot-keyframe" title="Tạo ảnh mở đầu cho cảnh này bằng Muse Image (160 đ)">
              Tạo ảnh mở đầu (160 đ)
            </button>
            <label class="btn btn-ghost btn-xs file-label-btn">
              Ảnh đầu
              <input type="file" class="js-upload-start-frame" accept="image/*" hidden />
            </label>
            ${
              shot.workflowMode === "start_end"
                ? `<label class="btn btn-ghost btn-xs file-label-btn">
                    Ảnh cuối
                    <input type="file" class="js-upload-end-frame" accept="image/*" hidden />
                  </label>`
                : ""
            }
            <button type="button" class="btn btn-ghost btn-xs js-open-mic">Thu âm thoại</button>
            <label class="btn btn-ghost btn-xs file-label-btn">
              File thoại
              <input type="file" class="js-upload-shot-audio" accept="audio/*" hidden />
            </label>
          </div>
        </div>

        <div class="shot-editor-col">
          <div class="shot-top-bar">
            <div class="shot-title-cluster">
              <span class="shot-number-badge">CẢNH ${String(idx + 1).padStart(2, "0")}</span>
              ${shot.emotionalBeat ? `<span class="beat-badge">${escapeHtml(shot.emotionalBeat)}</span>` : ""}
              <input type="text" class="input-text input-sm js-shot-field" data-field="title" value="${escapeAttr(shot.title || "")}" placeholder="Tên cảnh quay" />
            </div>
            <div class="bible-actions">
              <button type="button" class="btn btn-ghost btn-xs js-move-shot" data-dir="-1" ${idx === 0 ? "disabled" : ""} title="Đưa lên">&uarr;</button>
              <button type="button" class="btn btn-ghost btn-xs js-move-shot" data-dir="1" ${idx === proj.shots.length - 1 ? "disabled" : ""} title="Đưa xuống">&darr;</button>
              <button type="button" class="btn btn-danger-ghost btn-xs js-del-shot" title="Xoá cảnh">Xoá</button>
            </div>
          </div>

          <div class="shot-controls-grid">
            <div class="field-group">
              <label>Chế độ quay</label>
              <select class="input-select input-sm js-shot-mode">
                ${WORKFLOW_MODES.map(
                  (wm) => `<option value="${wm.id}" ${shot.workflowMode === wm.id ? "selected" : ""}>${escapeHtml(wm.label)}</option>`
                ).join("")}
              </select>
            </div>

            <div class="field-group">
              <label>Máy chủ KIXA</label>
              <button type="button" class="btn btn-secondary btn-sm js-pick-shot-server" style="justify-content:space-between;overflow:hidden">
                <span style="overflow:hidden;text-overflow:ellipsis">${escapeHtml(getModelLabel(shot.modelId, shot))}</span>
                <span>&#9662;</span>
              </button>
            </div>

            <div class="field-group">
              <label>Thời lượng (giây)</label>
              <select class="input-select input-sm js-shot-field" data-field="duration">
                ${[3, 4, 5, 6, 8, 10, 12, 15, 20, 30]
                  .map((d) => `<option value="${d}" ${Number(shot.duration) === d ? "selected" : ""}>${d} giây${shot.modelId === "muse-video-2-sv1" && d === 3 ? " (70 đ)" : shot.modelId === "muse-video-2-sv1" && d === 5 ? " (120 đ)" : shot.modelId === "muse-video-2-sv1" && d === 8 ? " (190 đ)" : ""}</option>`)
                  .join("")}
              </select>
            </div>

            <div class="field-group">
              <label>Độ phân giải</label>
              <select class="input-select input-sm js-shot-field" data-field="quality">
                ${[
                  { v: "720p", l: "720p HD Gốc (Tiết kiệm nhất)" },
                  { v: "1080p", l: "Full HD 1080p" },
                  { v: "2k", l: "2K Điện ảnh" },
                  { v: "4k", l: "4K Ultra HD" },
                ]
                  .map((q) => `<option value="${q.v}" ${(shot.quality || "720p") === q.v ? "selected" : ""}>${q.l}</option>`)
                  .join("")}
              </select>
            </div>
          </div>

          <!-- Character & Location Tag Chips -->
          <div class="tag-selector-row">
            <span class="field-hint" style="margin:0">Khoá Nhân vật & Bối cảnh:</span>
            ${proj.characters
              .map((c) => {
                const active = (shot.characterTags || []).includes(c.tag);
                const pfx = c.isProduct ? "SP" : (c.isNpc || /phụ|npc/i.test(c.role || "")) ? "NPC" : "NV"; return `<button type="button" class="tag-chip js-toggle-char-tag ${active ? "selected" : ""}" data-tag="${escapeAttr(c.tag)}">${active ? "✓ " : "+ "}${pfx}: ${escapeHtml(c.name)}</button>`;
              })
              .join("")}
            ${proj.locations
              .map((l) => {
                const active = shot.locationTag === l.tag;
                return `<button type="button" class="tag-chip js-toggle-loc-tag ${active ? "selected" : ""}" data-tag="${escapeAttr(l.tag)}">${active ? "✓ " : "+ "}BC: ${escapeHtml(l.name)}</button>`;
              })
              .join("")}
          </div>

          <div class="field-group">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <label>Góc máy &amp; Mô tả diễn xuất (Prompt Đạo diễn)</label>
              <div style="display:flex;align-items:center;gap:6px">
                <span class="prompt-polish-badge js-polish-badge ${
                  shot._enhancing ? "polishing" : shot.promptEnhanced ? "polished" : ""
                }">${
                  shot._enhancing
                    ? "AI đang trau chuốt..."
                    : shot.promptEnhanced
                    ? "✓ Đã trau chuốt Đỉnh Cao"
                    : "Bản thảo gốc"
                }</span>
                <button type="button" class="btn btn-ghost btn-xs js-ai-enhance-shot" ${shot._enhancing ? "disabled" : ""}>
                  ${shot._enhancing ? "Đang viết..." : "AI Trau chuốt lại"}
                </button>
              </div>
            </div>
            <input type="text" class="input-text input-sm js-shot-field" data-field="camera" value="${escapeAttr(shot.camera || "")}" placeholder="Cỡ cảnh & chuyển động camera (VD: Trung cảnh Master Prime 35mm T2.8 — Dolly push-in chậm đều)" />
            <textarea class="input-textarea input-sm js-shot-field" data-field="actionPrompt" rows="3" placeholder="Mô tả hành động, biểu cảm, ánh sáng, chuyển động cuốn hút của cảnh...">${escapeHtml(shot.actionPrompt || "")}</textarea>
          </div>

          <div class="form-grid">
            <div class="field-group">
              <label>Lời thoại Tiếng Việt (Ngăn cách từng lượt nói bằng dấu | )</label>
              <input type="text" class="input-text input-sm js-shot-field" data-field="dialogue" value="${escapeAttr(shot.dialogue || "")}" placeholder="VD: Bà chủ: Tiền phòng đâu? | Bách: Cho cháu khất vài hôm..." />
            </div>
            <div class="field-group">
              <label>Phụ đề Tiếng Anh Song ngữ (Khớp từng lượt nói bằng dấu | )</label>
              <input type="text" class="input-text input-sm js-shot-field" data-field="dialogueEn" value="${escapeAttr(shot.dialogueEn || "")}" placeholder="Tự động dịch khi xuất Song ngữ (hoặc tự gõ English)..." />
            </div>
            <div class="field-group full-width">
              <label>Nhạc nền BGM (Đồng nhất xuyên suốt)</label>
              <input type="text" class="input-text input-sm js-shot-field" data-field="soundCue" value="${escapeAttr(shot.soundCue || "")}" placeholder="VD: Nhạc nền Piano & Strings 72 BPM xuyên suốt..." />
            </div>
          </div>

          <div class="shot-footer-bar">
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
              <label class="checkbox-inline">
                <input type="checkbox" class="js-shot-audio-chk" ${shot.enableAudio !== false ? "checked" : ""} />
                <span>Tạo âm thanh tự động</span>
              </label>
              <span class="price-readout">
                ${shot.estimatedCost ? `Giá báo chính xác: ${formatVnd(shot.estimatedCost)}` : `Dự kiến: ~${formatVnd(localEst)}`}
              </span>
            </div>

            <div class="bible-actions">
              <button type="button" class="btn btn-ghost btn-sm js-estimate-shot">Báo giá</button>
              ${
                shot.status === "queued"
                  ? `<button type="button" class="btn btn-danger-ghost btn-sm js-cancel-shot">Huỷ &amp; Hoàn tiền</button>`
                  : ""
              }
              ${
                shot.videoUrl
                  ? `<a class="btn btn-secondary btn-sm" href="${escapeAttr(proxyMediaUrl(shot.videoUrl, true, `Canh_${String(idx + 1).padStart(2, "0")}.mp4`))}" download="Canh_${String(idx + 1).padStart(2, "0")}.mp4">Tải MP4</a>`
                  : ""
              }
              <button type="button" class="btn btn-primary btn-sm js-render-shot" ${
                shot.status === "queued" || shot.status === "processing" ? "disabled" : ""
              }>
                ${shot.videoUrl ? "Render lại" : "Render Cảnh này"}
              </button>
            </div>
          </div>
        </div>
      </article>
    `;
    })
    .join("");
}

function renderCinemaTab() {
  const proj = getActiveProject();
  syncSubtitleControlsFromProject(proj);
  const readyShots = (proj.shots || []).filter((s) => Boolean(s.videoUrl));
  const emptyEl = document.getElementById("cinema-empty-state");
  const player = document.getElementById("cinema-player");
  const strip = document.getElementById("cinema-timeline-strip");
  const indicator = document.getElementById("cinema-shot-indicator");

  if (!readyShots.length) {
    emptyEl.classList.remove("hidden");
    player.removeAttribute("src");
    strip.innerHTML = "";
    indicator.textContent = "Cảnh 0 / 0";
    document.getElementById("cinema-subtitle-overlay").textContent = "";
    return;
  }

  emptyEl.classList.add("hidden");
  if (state.cinemaCurrentIndex >= readyShots.length) {
    state.cinemaCurrentIndex = 0;
  }

  const currentShot = readyShots[state.cinemaCurrentIndex];
  const targetSrc = proxyMediaUrl(currentShot.videoUrl);
  if (player.getAttribute("data-raw-url") !== currentShot.videoUrl) {
    player.setAttribute("data-raw-url", currentShot.videoUrl);
    player.src = targetSrc;
  }

  updateLiveCinemaSubtitleOverlay();
  indicator.textContent = `Cảnh ${state.cinemaCurrentIndex + 1} / ${readyShots.length}`;

  strip.innerHTML = readyShots
    .map(
      (s, i) => `
      <div class="timeline-clip ${i === state.cinemaCurrentIndex ? "playing" : ""}" data-ready-idx="${i}">
        <strong class="mono">#${String(i + 1).padStart(2, "0")} · ${s.duration || 5}s</strong>
        <div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:3px">${escapeHtml(s.title || "Cảnh phim")}</div>
      </div>
    `
    )
    .join("");
}

function renderAll() {
  try { renderAutoFactoryPane(); } catch {}
  try { renderSeriesPlan(); } catch {}
  renderHeaderAndBadges();
  renderScriptTab();
  renderBibleTab();
  renderStoryboard();
  if (state.activeTab === "cinema") {
    renderCinemaTab();
  }
}

/* ======================== Actions: AI Screenwriter & Prompts ======================== */
async function runAiScriptBreakdown() {
  if (!hasEffectiveApiKey()) {
    openModal("modal-wallet");
    showToast("Hãy nhập KIXA API Key trước để gọi AI Biên kịch.", "info");
    return;
  }

  const proj = getActiveProject();
  const idea = document.getElementById("film-logline").value.trim();
  if (idea.length < 6) {
    showToast("Vui lòng nhập ý tưởng hoặc cốt truyện ít nhất 1 câu ở ô Ý tưởng / Kịch bản gốc.", "error");
    return;
  }

  const btn = document.getElementById("btn-run-ai-breakdown");
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "AI Đạo diễn đang phân cảnh (~5-12 giây)...";

  try {
    const res = await apiFetch("/api/ai/script-breakdown", {
      method: "POST",
      body: JSON.stringify({
        idea,
        shotCount: Number(document.getElementById("ai-shot-count").value) || 5,
        defaultDuration: Number(document.getElementById("ai-default-dur").value) || 5,
        aspectRatio: proj.aspectRatio,
        visualStyle: proj.visualStyle,
        llmModel: document.getElementById("ai-llm-model").value,
      }),
    });

    const bd = res.breakdown;
    if (bd.title) proj.title = bd.title;
    if (bd.logline) proj.logline = `${idea}\n\n[Tóm tắt]: ${bd.logline}`;

    const preset = document.getElementById("global-preset-select")?.value || "muse_70d";

    proj.characters = (bd.characters || []).map((c, i) => ({
      id: uid("char"),
      tag: c.tag || `char_${i + 1}`,
      name: c.name || `Nhân vật ${i + 1}`,
      role: c.role || "",
      appearance: c.appearance || "",
      imagePrompt: c.imagePrompt || c.appearance || "",
      imageUrl: "",
      status: "idle",
    }));

    const prevLocsForCarry = proj.locations || [];
    proj.locations = (bd.locations || []).map((l, i) => ({
      id: uid("loc"),
      tag: l.tag || `loc_${i + 1}`,
      name: l.name || `Bối cảnh ${i + 1}`,
      atmosphere: l.atmosphere || "",
      imagePrompt: l.imagePrompt || l.atmosphere || "",
      imageUrl: "",
      status: "idle",
    }));

    proj.shots = (bd.shots || []).map((s, i) => {
      const mode = WORKFLOW_MODES.some((w) => w.id === s.workflowMode) ? s.workflowMode : "multi_ref";
      return {
        id: uid("shot"),
        emotionalBeat: s.emotionalBeat || "",
        title: s.title || `Cảnh ${i + 1}`,
        workflowMode: mode,
        modelId: pickRecommendedModelId(mode, preset, state.models),
        camera: s.camera || "",
        duration: Number(s.duration) || 5,
        quality: "720p",
        enableAudio: true,
        characterTags: Array.isArray(s.characterTags) ? s.characterTags : [],
        locationTag: s.locationTag || "",
        startFrameUrl: "",
        endFrameUrl: "",
        audioUrl: "",
        actionPrompt: s.actionPrompt || "",
        dialogue: s.dialogue || "",
        dialogueEn: s.dialogueEn || "",
        soundCue: s.soundCue || "",
        estimatedCost: null,
        generationId: null,
        generationCode: null,
        status: "idle",
        progress: 0,
        videoUrl: "",
        errorMsg: "",
      };
    });

    scheduleSave(true);
    renderAll();
    const costNote = res.cost_vnd ? ` (Chi phí AI: ${res.cost_vnd < 1 ? "< 1" : Math.ceil(res.cost_vnd)} đ)` : "";
    showToast(`Đã tạo kịch bản "${proj.title}"! Đang tự động AI trau chuốt Prompt đỉnh cao cho ${proj.shots.length} cảnh...${costNote}`, "success");
    refreshWalletBalance(true);
    if (state.autoEnhanceStoryboard) autoEnhanceAllStoryboardPrompts(proj, { force: true, notify: true });
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
}

async function runAutoEmotionalFilm() {
  if (!hasEffectiveApiKey()) {
    openModal("modal-wallet");
    showToast("Hãy nhập KIXA API Key trước để AI tự sáng tác phim ngắn 1–2 phút.", "info");
    return;
  }

  const proj = getActiveProject();
  const btn = document.getElementById("btn-auto-emotional-film");
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Đạo diễn AI đang đọc ảnh NV chính & sáng tác kịch bản 5 hồi (~10–18 giây)...";

  try {
    const theme = document.getElementById("auto-emotion-theme").value;
    const pacingPlan = document.getElementById("auto-pacing-plan").value;
    const customHint = (proj.pendingEpisodeHint || document.getElementById("auto-custom-hint").value.trim());
    const npcMode = document.getElementById("auto-npc-mode")?.value || "main_plus_loc";
    const mainCharacterHint = document.getElementById("auto-main-char-desc")?.value.trim() || "";
    const uploadedMainUrl = state.protagonistImageUrl || "";

    const res = await apiFetch("/api/ai/auto-emotional-film", {
      method: "POST",
      body: JSON.stringify({
        theme,
        pacingPlan,
        customHint,
        mainCharacterHint,
        hasUploadedMainImage: Boolean(uploadedMainUrl),
        mainCharacterImageUrl: uploadedMainUrl,
        npcMode,
        bgmPreset: document.getElementById("auto-bgm-preset")?.value || proj.bgmPreset || "auto",
        cnPromptMode: true,
        aspectRatio: proj.aspectRatio,
        visualStyle: proj.visualStyle,
        llmModel: document.getElementById("ai-llm-model").value,
      }),
    });

    const bd = res.breakdown;
    const defaultShotDur = Number(res.shotDuration) || 15;

    proj.title = bd.title || "Phim Ngắn AI Đa Chủ Đề";
    proj.logline = bd.logline || "";
    proj.emotionalHook = bd.emotionalHook || "";
    proj.projectKind = "short_film";
    proj.moralMessage = bd.moralMessage || "";
    proj.bgmPreset = document.getElementById("auto-bgm-preset")?.value || proj.bgmPreset || "auto";
    proj.bgmTheme = bd.bgmTheme || proj.bgmTheme || "";
    proj.sceneContinuityAnchor = bd.sceneContinuityAnchor || "";
    proj.cnPromptMode = true;
    state.initializedCollapseProjectIds.delete(proj.id);
    state.expandedShotIds.clear();
    proj.pendingEpisodeHint = "";
    if (proj.series && proj.series.currentEp) {
      const ep = proj.series.episodes.find((e) => e.no === proj.series.currentEp);
      if (ep) { ep.status = "done"; ep.recap = `${bd.title || ""}: ${bd.logline || ""}`; }
      proj.title = `${proj.series.title} · Tập ${proj.series.currentEp}${ep?.title ? " – " + ep.title : ""}`;
    }

    // Force global preset selector to Muse 70đ
    const presetEl = document.getElementById("global-preset-select");
    if (presetEl) presetEl.value = "muse_70d";

    let rawChars = (bd.characters || []).map((c, i) => ({
      id: uid("char"),
      tag: c.tag || `char_${i + 1}`,
      name: c.name || `Nhân vật ${i + 1}`,
      role: c.role || "",
      appearance: c.appearance || "",
      imagePrompt: c.imagePrompt || c.appearance || "",
      imageUrl: "",
      status: "idle",
    }));

    if (rawChars.length === 0) {
      rawChars = [
        {
          id: uid("char"),
          tag: "char_1",
          name: mainCharacterHint ? mainCharacterHint.split("-")[0].trim() : "Nhân vật chính",
          role: "Nhân vật chính",
          appearance: mainCharacterHint || "Nhân vật chính xuyên suốt bộ phim",
          imagePrompt: mainCharacterHint || "Chân dung điện ảnh nhân vật chính",
          imageUrl: "",
          status: "idle",
        },
      ];
    }

    const mainChar = rawChars.find((c) => c.tag === "char_1") || rawChars[0];
    mainChar.tag = "char_1";
    if (uploadedMainUrl) {
      mainChar.imageUrl = uploadedMainUrl;
      mainChar.status = "ready";
    }

    // In random-NPC modes, keep only the protagonist in the Bible so NPCs cost 0đ and spawn organically per shot
    proj.characters = npcMode === "draw_all_bible" ? rawChars : [mainChar];
    const validCharTagSet = new Set(proj.characters.map((c) => c.tag));

    const prevLocsForCarry = proj.locations || [];
    proj.locations = (bd.locations || []).map((l, i) => ({
      id: uid("loc"),
      tag: l.tag || `loc_${i + 1}`,
      name: l.name || `Bối cảnh ${i + 1}`,
      atmosphere: l.atmosphere || "",
      imagePrompt: l.imagePrompt || l.atmosphere || "",
      imageUrl: "",
      status: "idle",
    }));
    proj.locations.forEach((nl) => {
      const old = prevLocsForCarry.find((o) => o.imageUrl && o.name && o.name.trim().toLowerCase() === String(nl.name).trim().toLowerCase());
      if (old) { nl.imageUrl = old.imageUrl; nl.status = "ready"; }
    });

    const defaultLocTag = proj.locations[0]?.tag || "";

    proj.shots = (bd.shots || []).map((s, i) => {
      const mode = s.workflowMode === "i2v" ? "i2v" : "multi_ref";
      const rawTags = Array.isArray(s.characterTags) ? s.characterTags : [];
      const filteredCharTags = rawTags.filter((t) => validCharTagSet.has(t));
      return {
        id: uid("shot"),
        emotionalBeat: s.emotionalBeat || `Cảnh ${i + 1}`,
        title: s.title || `Cảnh ${i + 1}`,
        workflowMode: mode,
        modelId: pickRecommendedModelId(mode, "muse_70d", state.models),
        camera: s.camera || "Trung cảnh 35mm f/1.4 — Dolly push-in đẩy chậm đều",
        duration: Number(s.duration) || defaultShotDur,
        quality: "720p",
        enableAudio: true,
        characterTags: filteredCharTags,
        locationTag: s.locationTag || defaultLocTag,
        startFrameUrl: "",
        endFrameUrl: "",
        extendVideoUrl: "",
        audioUrl: "",
        actionPrompt: s.actionPrompt || "",
        cnCinemaTag: s.cnCinemaTag || "",
        dialogue: s.dialogue || "",
        dialogueEn: s.dialogueEn || "",
        soundCue: s.soundCue || "",
        estimatedCost: null,
        generationId: null,
        generationCode: null,
        status: "idle",
        progress: 0,
        videoUrl: "",
        errorMsg: "",
      };
    });

    scheduleSave(true);
    renderAll();

    const totalSec = proj.shots.reduce((acc, s) => acc + (Number(s.duration) || 5), 0);
    refreshWalletBalance(true);
    if (state.autoEnhanceStoryboard) {
      autoEnhanceAllStoryboardPrompts(proj, { force: true, notify: true });
    }

    // Determine which Bible reference images actually need to be drawn via Muse Image (160 đ/image)
    const charsToDraw =
      npcMode === "draw_all_bible"
        ? proj.characters.filter((c) => !c.imageUrl)
        : !mainChar.imageUrl
        ? [mainChar]
        : [];

    const locsToDraw =
      npcMode === "draw_all_bible"
        ? proj.locations.filter((l) => !l.imageUrl)
        : npcMode === "main_plus_loc"
        ? proj.locations.slice(0, 2).filter((l) => !l.imageUrl)
        : [];

    const totalToDraw = charsToDraw.length + locsToDraw.length;
    if (totalToDraw > 0) {
      btn.textContent = `Đang tự vẽ ${totalToDraw} ảnh bối cảnh gốc khoá không gian (160 đ/ảnh)...`;
      showToast(`Đang tạo ${totalToDraw} ảnh mẫu bằng Muse Image (160 đ/ảnh)...`, "info");

      await Promise.all([
        ...charsToDraw.map(async (c) => {
          c.status = "rendering";
          renderBibleTab();
          try {
            c.imageUrl = await generateMuseImage({
              prompt: `${proj.visualStyle}. Nhân vật ${c.name} (${c.role || ""}): ${c.imagePrompt || c.appearance}`,
              aspectRatio: proj.aspectRatio,
            });
            c.status = "ready";
          } catch {
            c.status = "idle";
          }
        }),
        ...locsToDraw.map(async (l) => {
          l.status = "rendering";
          renderBibleTab();
          try {
            l.imageUrl = await generateMuseImage({
              prompt: buildCrispLocationImagePrompt(proj, l),
              aspectRatio: proj.aspectRatio,
            });
            l.status = "ready";
          } catch {
            l.status = "idle";
          }
        }),
      ]);
    }

    scheduleSave(true);
    renderAll();
    switchTab("storyboard");

    if (uploadedMainUrl && totalToDraw === 0) {
      showToast(
        `Đã sáng tác "${proj.title}" (${proj.shots.length} cảnh · ${totalSec}s · Muse 70đ)! Đã khoá mặt ảnh NV chính & NPC ngẫu nhiên 0đ.`,
        "success"
      );
    } else {
      showToast(
        `Đã sẵn sàng "${proj.title}" (${proj.shots.length} cảnh · ${totalSec}s · Muse 70đ)! Bấm "Render các cảnh chưa dựng" để xuất phim.`,
        "success"
      );
    }
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
}

/* ======================== Actions: Muse Image & Video Generation ======================== */
async function generateMuseImage({ prompt, aspectRatio = "16:9", refUrls = [] }) {
  const imageModel = state.models.find((m) => analyzeModelCapabilities(m).isImage) || { id: "muse-image-sv1" };
  const supportedRatios = ["16:9", "9:16", "1:1"];
  const ratio = supportedRatios.includes(aspectRatio) ? aspectRatio : "16:9";

  await ensureHttpsUrlsForProjectAssets(refUrls);
  const httpsRefs = refUrls.map(resolveHttpsUrlSync).filter((u) => u.startsWith("http")).slice(0, 4);

  const payload = {
    model: imageModel.id,
    prompt: prompt.slice(0, 5000),
    aspect_ratio: ratio,
    ...(httpsRefs.length ? { image_urls: httpsRefs } : {}),
  };

  const gen = await apiFetch("/api/kixa/generations", {
    method: "POST",
    headers: { "Idempotency-Key": uid("img") },
    body: JSON.stringify(payload),
  });

  // Poll until image finishes
  let current = gen;
  let attempts = 0;
  while ((current.status === "queued" || current.status === "processing") && attempts < 45) {
    await new Promise((r) => setTimeout(r, 4000));
    current = await apiFetch(`/api/kixa/generations/${encodeURIComponent(gen.id)}`);
    attempts += 1;
  }

  if (current.status !== "succeeded") {
    throw new Error(current?.error?.message || current?.error || "Tạo ảnh không thành công (đã hoàn tiền vào ví).");
  }

  const fileUrl = current?.output?.files?.[0]?.url;
  if (!fileUrl) throw new Error("Không tìm thấy đường dẫn ảnh trả về.");
  refreshWalletBalance(true);
  return fileUrl;
}

async function estimateSingleShot(shot, silent = false) {
  if (!hasEffectiveApiKey()) {
    if (!silent) {
      openModal("modal-wallet");
      showToast("Vui lòng nhập KIXA API Key để lấy báo giá chính xác.", "info");
    }
    return null;
  }
  const proj = getActiveProject();
  const model = state.models.find((m) => m.id === shot.modelId);
  if (!model) throw new Error(`Không tìm thấy cấu hình máy chủ ${shot.modelId}`);

  const refs = collectShotReferenceAssets(shot, proj);
  await ensureHttpsUrlsForProjectAssets([...refs.map((r) => r.url), shot.audioUrl].filter(Boolean));

  const payload = buildKixaPayload({
    shot,
    project: proj,
    model,
    resolveHttpsUrl: resolveHttpsUrlSync,
  });

  const est = await apiFetch("/api/kixa/estimate", {
    method: "POST",
    body: JSON.stringify(payload),
  });

  shot.estimatedCost = est.cost;
  scheduleSave(false);
  renderStoryboard();
  if (!silent) {
    showToast(`Báo giá cảnh "${shot.title}": ${formatVnd(est.cost)}`, "success");
  }
  return est.cost;
}

async function submitSingleShotGeneration(shot, allowFailover = true) {
  if (!hasEffectiveApiKey()) {
    openModal("modal-wallet");
    showToast("Hãy nhập KIXA API Key để bắt đầu render video.", "info");
    return;
  }

  const proj = getActiveProject();
  let model = state.models.find((m) => m.id === shot.modelId);
  if (!model) {
    shot.modelId = pickRecommendedModelId(shot.workflowMode, "balanced", state.models);
    model = state.models.find((m) => m.id === shot.modelId);
  }

  const cap = analyzeModelCapabilities(model);
  if (cap.isLipSync && !shot.audioUrl) {
    showToast(`Cảnh "${shot.title}" đang chọn chế độ Khớp môi (Lip-Sync) — hãy bấm "Thu âm thoại" hoặc tải "File thoại" trước!`, "error");
    return;
  }

  shot.errorMsg = "";
  shot.status = "queued";
  shot.progress = 5;
  renderStoryboard();

  try {
    if (state.autoEnhanceStoryboard && !shot.promptEnhanced && !shot.promptUserEdited && (shot.actionPrompt || shot.title)) {
      try {
        await enhanceSingleShotPrompt(shot, proj, { force: false, silent: true });
      } catch {
        // Proceed cleanly with existing prompt if LLM transient timeout occurs
      }
    }
    const refs = collectShotReferenceAssets(shot, proj);
    await ensureHttpsUrlsForProjectAssets([...refs.map((r) => r.url), shot.audioUrl].filter(Boolean));

    const payload = buildKixaPayload({
      shot,
      project: proj,
      model,
      resolveHttpsUrl: resolveHttpsUrlSync,
    });

    if (!shot.pendingIdempotencyKey) {
      shot.pendingIdempotencyKey = uid("idem");
      shot.submittedAt = Date.now();
      scheduleSave(false);
    }
    const headers = { "Idempotency-Key": shot.pendingIdempotencyKey };
    if (shot.estimatedCost) {
      headers["X-Expected-Price"] = String(shot.estimatedCost);
    }

    const gen = await apiFetch("/api/kixa/generations", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });

    shot.generationId = gen.id;
    shot.pendingIdempotencyKey = "";
    shot.submittedAt = Date.now();
    shot.generationCode = gen.code || gen.id;
    shot.status = gen.status || "queued";
    shot.progress = gen.progress || 8;
    if (gen.cost) shot.estimatedCost = gen.cost;

    scheduleSave(true);
    renderHeaderAndBadges();
    renderStoryboard();
    ensurePollingActive();
    refreshWalletBalance(true);
  } catch (err) {
    // Price protection trigger: update price and notify user safely without charging
    if (err.status === 409 && err.code === "price_changed" && err.payload?.price) {
      shot.status = "idle";
      shot.estimatedCost = err.payload.price;
      shot.errorMsg = `Giá máy chủ vừa đổi thành ${formatVnd(err.payload.price)} (chưa trừ tiền). Bấm Render lần nữa để xác nhận giá mới.`;
      scheduleSave(false);
      renderStoryboard();
      return;
    }

    // Automatic Server Maintenance Failover
    if (allowFailover && (err.code === "server_maintenance" || err.status === 503)) {
      const alt = findFallbackModel(shot.modelId, state.models, shot.workflowMode);
      if (alt) {
        showToast(`Máy chủ ${shot.modelId} đang bảo trì, tự động chuyển sang ${alt.id}...`, "info");
        shot.modelId = alt.id;
        shot.estimatedCost = null;
        return await submitSingleShotGeneration(shot, false);
      }
    }

    shot.status = "failed";
    shot.pendingIdempotencyKey = "";
    shot.errorMsg = err.message;
    scheduleSave(false);
    renderStoryboard();
    showToast(err.message, "error");
  }
}

function ensurePollingActive() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(pollRunningGenerations, 6000);
}

async function pollRunningGenerations() {
  const activeShots = [];
  for (const p of state.projects) {
    for (const s of p.shots || []) {
      if ((s.status === "queued" || s.status === "processing") && s.generationId) {
        activeShots.push(s);
      }
    }
  }

  if (activeShots.length === 0) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
    return;
  }

  let changed = false;
  await Promise.all(
    activeShots.map(async (shot) => {
      try {
        if (shot.submittedAt && Date.now() - shot.submittedAt > 20 * 60 * 1000) {
          shot.status = "failed";
          shot.errorMsg = "Quá thời gian xử lý 20 phút trên máy chủ (Timeout). Có thể thử lại với máy chủ dự phòng.";
          changed = true;
          return;
        }
        const res = await apiFetch(`/api/kixa/generations/${encodeURIComponent(shot.generationId)}`, { timeoutMs: 25000, maxRetries: 1 });
        shot.status = res.status;
        shot.progress = res.progress ?? shot.progress;
        if (res.status === "succeeded") {
          const url = res?.output?.files?.[0]?.url || "";
          shot.videoUrl = url;
          shot.progress = 100;
          shot.errorMsg = "";
          showToast(`Cảnh "${shot.title}" đã render xong!`, "success");
          refreshWalletBalance(true);
        } else if (res.status === "failed") {
          shot.errorMsg =
            (typeof res.error === "string" ? res.error : res.error?.message) ||
            "Render thất bại (đã hoàn tiền tự động về ví KIXA).";
          refreshWalletBalance(true);
        }
        changed = true;
      } catch {
        // Ignore transient network hiccup during polling
      }
    })
  );

  if (changed) {
    scheduleSave(true);
    renderAll();
  }
}

/* ======================== Catalog Explorer Modal ======================== */
function populateCatalogFilters() {
  const famSelect = document.getElementById("catalog-family-filter");
  famSelect.innerHTML = `<option value="">Tất cả dòng model (${state.models.length} SV)</option>`;
  for (const f of state.families) {
    const opt = document.createElement("option");
    opt.value = f.id;
    opt.textContent = `${f.name} (từ ${formatVnd(f.price_from)})`;
    famSelect.appendChild(opt);
  }
}

function renderCatalogModalList() {
  const q = (document.getElementById("catalog-search").value || "").toLowerCase().trim();
  const fam = document.getElementById("catalog-family-filter").value;
  const audioOnly = document.getElementById("catalog-audio-only").checked;
  const refOnly = document.getElementById("catalog-ref-only").checked;

  const filtered = state.models
    .filter((m) => {
      const cap = analyzeModelCapabilities(m);
      if (cap.isImage && state.catalogTargetShotId) return false;
      if (fam && m.family !== fam) return false;
      if (audioOnly && !cap.hasNativeAudio && !cap.isLipSync) return false;
      if (refOnly && !cap.supportsMultiRef && !cap.supportsI2V) return false;
      if (q) {
        const hay = `${m.id} ${m.name} ${m.version || ""} ${m.label || ""} ${(m.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .slice(0, 120);

  const listEl = document.getElementById("catalog-results-list");
  if (!filtered.length) {
    listEl.innerHTML = `<p class="panel-desc">Không tìm thấy máy chủ phù hợp bộ lọc.</p>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((m) => {
      const cap = analyzeModelCapabilities(m);
      const badges = [];
      if (cap.supportsMultiRef) badges.push("Đa ảnh mẫu");
      if (cap.supportsStartEnd) badges.push("Start & End");
      if (cap.isLipSync) badges.push("Khớp môi");
      if (cap.hasNativeAudio) badges.push("Có tiếng");

      return `
        <div class="catalog-row">
          <div class="catalog-row-meta">
            <div class="catalog-row-title">${escapeHtml(m.name || m.id)}</div>
            <div class="catalog-row-sub">
              <span class="mono">${escapeHtml(m.id)}</span> · Giá từ <strong class="mono" style="color:var(--accent-gold)">${formatVnd(m.price_from)}</strong>
              ${badges.length ? ` · ${badges.join(" · ")}` : ""}
            </div>
          </div>
          ${
            state.catalogTargetShotId
              ? `<button type="button" class="btn btn-primary btn-xs js-select-catalog-model" data-model-id="${escapeAttr(m.id)}">Chọn SV này</button>`
              : `<span class="mono" style="font-size:0.8rem;color:var(--accent-gold)">${formatVnd(m.price_from)}</span>`
          }
        </div>
      `;
    })
    .join("");
}

/* ======================== Escape Utilities ======================== */
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/"/g, "&quot;");
}

/* ======================== Event Wiring ======================== */
function bindEvents() {
  // Navigation tabs (Desktop + Mobile)
  document.querySelectorAll(".stage-tab, .mob-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.getElementById("btn-goto-bible").addEventListener("click", () => switchTab("bible"));

  // Close modal buttons & backdrop click
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll(".modal-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd) bd.classList.add("hidden");
    });
  });

  // Project switcher & creation
  document.getElementById("project-select").addEventListener("change", (e) => {
    state.activeProjectId = e.target.value;
    state.cinemaCurrentIndex = 0;
    scheduleSave(false);
    renderAll();
  });

  // Experience Mode Switcher (AUTO FILM vs PRO STUDIO)
  document.getElementById("btn-exp-auto-film")?.addEventListener("click", () => setExperienceMode("auto_film"));
  document.getElementById("btn-exp-pro-studio")?.addEventListener("click", () => setExperienceMode("pro_studio"));
  document.getElementById("btn-af-open-pro")?.addEventListener("click", () => setExperienceMode("pro_studio"));
  document.getElementById("btn-af-inspect-pro")?.addEventListener("click", () => {
    setExperienceMode("pro_studio");
    switchTab("storyboard");
  });

  document.getElementById("af-duration")?.addEventListener("change", updateAutoFactoryCostPreview);

  document.getElementById("btn-af-random-idea")?.addEventListener("click", async () => {
    const btn = document.getElementById("btn-af-random-idea");
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Đang tạo ý tưởng...";
    try {
      const genre = document.getElementById("af-genre")?.value || "auto";
      const res = hasEffectiveApiKey()
        ? await apiFetch("/api/ai/random-idea", {
            method: "POST",
            timeoutMs: 20000,
            maxRetries: 0,
            body: JSON.stringify({ genre }),
          }).catch(() => apiFetch(`/api/ai/random-idea?genre=${encodeURIComponent(genre)}`, { method: "GET", maxRetries: 0 }))
        : await apiFetch(`/api/ai/random-idea?genre=${encodeURIComponent(genre)}`, { method: "GET", maxRetries: 0 });
      const box = document.getElementById("af-idea-input");
      if (box && res?.idea) {
        box.value = res.title ? `${res.title} — ${res.idea}` : res.idea;
      }
      if (genre === "auto" && res?.genre) {
        const gSel = document.getElementById("af-genre");
        if (gSel && Array.from(gSel.options).some((o) => o.value === res.genre)) {
          gSel.value = res.genre;
        }
      }
    } catch {
      const localIdeas = [
        { genre: "detective", text: "Ly Trà Đá Chưa Tan — Trong căn phòng khoá kín, nghi phạm khai ông chủ đã rời đi một tiếng trước, nhưng thám tử nhận ra ly trà đá trên bàn vẫn còn nguyên viên đá lạnh giữa trưa hè." },
        { genre: "family", text: "Tờ Biên Lai Dưới Đáy Hộp Cơm — Chàng trai trẻ trách cha quê hà tiện tắt điều hoà, cho tới khi mở hộp cơm cha để lại thấy biên lai cầm chiếc xe máy cũ để đóng viện phí cho anh." },
        { genre: "romance", text: "Chuyến Tàu Cuối 23:40 — Hai người lạ ngồi đối diện suốt một năm chưa từng nói chuyện; đêm cuối trước khi cô chuyển đi, cuốn sổ rơi xuống lộ hàng chục bức ký hoạ gương mặt anh." },
        { genre: "horror", text: "Ba Tiếng Gõ Cửa Tầng 5 — Nửa đêm mất điện, cô nhận tin nhắn thoại từ hàng xóm dặn tuyệt đối đừng mở cửa nếu nghe đúng 3 tiếng gõ, ngay khi tiếng gõ thứ ba vang lên." },
        { genre: "ancient", text: "Quán Trà Biên Ải — Nữ chủ quán trà bình thản lau bàn giữa bão tuyết; khi thích khách đặt lệnh bài triều đình lên bàn, thanh đoản kiếm dưới quầy hé lộ kiếm khách ẩn danh 10 năm." },
      ];
      const gCur = document.getElementById("af-genre")?.value || "auto";
      const pool = gCur !== "auto" ? localIdeas.filter((x) => x.genre === gCur) : localIdeas;
      const pick = (pool.length ? pool : localIdeas)[Math.floor(Math.random() * (pool.length ? pool.length : localIdeas.length))];
      const box = document.getElementById("af-idea-input");
      if (box) box.value = pick.text;
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  document.getElementById("input-af-hero-photo")?.addEventListener("change", async (e) => {
    const inp = e.target;
    const file = inp.files?.[0];
    if (!file) return;
    if (!hasEffectiveApiKey()) {
      inp.value = "";
      openModal("modal-wallet");
      return;
    }
    const note = document.getElementById("af-hero-photo-note");
    if (note) note.textContent = "Đang tải ảnh nhân vật lên...";
    try {
      const { url: uploadedUrl, thumbDataUrl } = await uploadBlobToKixa(file, file.name || "hero.jpg", true);
      state.protagonistImageUrl = uploadedUrl;
      state.protagonistThumb = thumbDataUrl || "";
      localStorage.setItem("bach_protagonist_url", uploadedUrl);
      if (thumbDataUrl) {
        try { localStorage.setItem("bach_protagonist_thumb", thumbDataUrl); } catch {}
      }
      renderProtagonistBar();
      renderAutoFactoryPane();
      showToast("Đã gắn ảnh mẫu nhân vật chính!", "success");
    } catch (err) {
      renderAutoFactoryPane();
      showToast(err.message, "error");
    } finally {
      inp.value = "";
    }
  });

  document.getElementById("btn-af-clear-hero")?.addEventListener("click", () => {
    state.protagonistImageUrl = "";
    state.protagonistThumb = "";
    localStorage.removeItem("bach_protagonist_url");
    localStorage.removeItem("bach_protagonist_thumb");
    renderProtagonistBar();
    renderAutoFactoryPane();
  });

  document.getElementById("btn-af-produce")?.addEventListener("click", () => startOrResumeAutoFilmProduction(false));
  document.getElementById("btn-af-resume")?.addEventListener("click", () => startOrResumeAutoFilmProduction(true));
  document.getElementById("btn-af-cancel")?.addEventListener("click", async () => {
    await getStudioOrchestrator().cancel(getActiveProject());
  });
  document.getElementById("btn-af-discard-job")?.addEventListener("click", () => {
    const proj = getActiveProject();
    if (proj?.factoryJob) {
      proj.factoryJob.state = "cancelled";
      scheduleSave(false);
      renderAutoFactoryPane();
    }
  });

  document.getElementById("btn-af-download-mp4")?.addEventListener("click", () => {
    if (!state.afExportedBlob) return;
    const safe = (getActiveProject()?.title || "BachStudio_Film").replace(/\s+/g, "_");
    triggerBlobDownload(state.afExportedBlob, `${safe}.${state.afExportedExt || "mp4"}`);
  });

  document.getElementById("btn-af-download-srt")?.addEventListener("click", async () => {
    const proj = getActiveProject();
    const srtMode = getProjectSubtitleConfig(proj).srtMode || "vi_only";
    if ((srtMode === "bilingual" || srtMode === "en_only") && hasEffectiveApiKey()) {
      await ensureProjectEnglishSubtitles(proj, { force: false, silent: true });
    }
    const srt = buildSrtSubtitles(proj.shots || [], srtMode);
    if (!srt.trim()) {
      showToast("Phim không có lời thoại để xuất file .SRT.", "info");
      return;
    }
    triggerBlobDownload(new Blob([srt], { type: "text/plain;charset=utf-8" }), `${(proj.title || "Film").replace(/\s+/g, "_")}.srt`);
  });

  document.getElementById("btn-new-project").addEventListener("click", () => {
    const p = createBlankProject(state.projects.length + 1);
    state.projects.unshift(p);
    state.activeProjectId = p.id;
    scheduleSave(true);
    renderAll();
    switchTab("script");
    showToast("Đã tạo dự án phim ngắn mới!", "success");
  });

  document.getElementById("btn-delete-project").addEventListener("click", () => {
    if (state.projects.length <= 1) {
      state.projects = [createBlankProject(1)];
    } else {
      state.projects = state.projects.filter((p) => p.id !== state.activeProjectId);
    }
    state.activeProjectId = state.projects[0].id;
    scheduleSave(true);
    renderAll();
    showToast("Đã xoá dự án phim.", "info");
  });

  // Script Tab live bindings
  document.getElementById("film-title").addEventListener("input", (e) => {
    getActiveProject().title = e.target.value;
    renderHeaderAndBadges();
    scheduleSave(false);
  });
  document.getElementById("film-aspect").addEventListener("change", (e) => {
    getActiveProject().aspectRatio = e.target.value;
    renderHeaderAndBadges();
    renderStoryboard();
    scheduleSave(true);
  });
  document.getElementById("film-bgm-preset")?.addEventListener("change", (e) => {
    getActiveProject().bgmPreset = e.target.value;
    const autoBgm = document.getElementById("auto-bgm-preset");
    if (autoBgm && Array.from(autoBgm.options).some((o) => o.value === e.target.value)) {
      autoBgm.value = e.target.value;
    }
    scheduleSave(true);
    showToast("Đã khoá nhạc nền BGM đồng nhất cho toàn bộ cảnh!", "success");
  });
  document.getElementById("auto-bgm-preset")?.addEventListener("change", (e) => {
    getActiveProject().bgmPreset = e.target.value;
    const filmBgm = document.getElementById("film-bgm-preset");
    if (filmBgm) filmBgm.value = e.target.value;
    scheduleSave(true);
  });
  document.querySelectorAll(".js-creator-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchCreatorMode(btn.dataset.mode));
  });
  document.getElementById("btn-create-product-ad")?.addEventListener("click", runProductCommercial);

  const prodFileInput = document.getElementById("input-product-file");
  const prodAvatarBox = document.getElementById("product-avatar-box");
  if (prodAvatarBox && prodFileInput) {
    prodAvatarBox.style.cursor = "pointer";
    prodAvatarBox.addEventListener("click", () => prodFileInput.click());
  }
  prodFileInput?.addEventListener("change", async (e) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    if (!hasEffectiveApiKey()) {
      inputEl.value = "";
      openModal("modal-wallet");
      showToast("Hãy nhập KIXA API Key trước để tải ảnh sản phẩm lên.", "info");
      return;
    }
    const statusEl = document.getElementById("product-status-note");
    if (statusEl) {
      statusEl.textContent = "Đang chuẩn hoá HD & tải ảnh Sản phẩm lên KIXA...";
      statusEl.style.color = "var(--accent-gold)";
    }
    try {
      const { url: uploadedUrl, thumbDataUrl } = await uploadBlobToKixa(file, file.name || "product.jpg", true);
      state.productImageUrl = uploadedUrl;
      state.productThumb = thumbDataUrl || "";
      localStorage.setItem("bach_product_url", uploadedUrl);
      if (thumbDataUrl) {
        try { localStorage.setItem("bach_product_thumb", thumbDataUrl); } catch {}
      }
      renderProductUploadBar();
      showToast("Đã tải & khoá mẫu Sản phẩm gốc thành công!", "success");
    } catch (err) {
      renderProductUploadBar();
      showToast(`Lỗi tải ảnh sản phẩm: ${err.message}`, "error");
    } finally {
      inputEl.value = "";
    }
  });
  document.getElementById("btn-clear-product")?.addEventListener("click", () => {
    state.productImageUrl = "";
    state.productThumb = "";
    localStorage.removeItem("bach_product_url");
    localStorage.removeItem("bach_product_thumb");
    renderProductUploadBar();
    showToast("Đã xoá ảnh sản phẩm.", "info");
  });

  document.getElementById("film-style").addEventListener("change", (e) => {
    getActiveProject().visualStyle = e.target.value;
    scheduleSave(true);
  });
  document.getElementById("film-logline").addEventListener("input", (e) => {
    getActiveProject().logline = e.target.value;
    scheduleSave(false);
  });
  document.getElementById("btn-run-ai-breakdown").addEventListener("click", runAiScriptBreakdown);
  document.getElementById("btn-auto-emotional-film").addEventListener("click", runAutoEmotionalFilm);
  document.getElementById("btn-series-plan").addEventListener("click", generateSeriesPlan);
  document.getElementById("btn-next-episode").addEventListener("click", makeNextEpisode);
  document.getElementById("series-plan-view").addEventListener("click", (e) => {
    const b = e.target.closest(".js-make-episode");
    if (b) startEpisode(Number(b.dataset.ep));
  });

  // 1-Click Protagonist Photo Upload & Lock bindings
  const protFileInput = document.getElementById("input-protagonist-file");
  const protAvatarBox = document.getElementById("protagonist-avatar-box");
  if (protAvatarBox && protFileInput) {
    protAvatarBox.style.cursor = "pointer";
    protAvatarBox.addEventListener("click", () => protFileInput.click());
  }

  protFileInput?.addEventListener("change", async (e) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;

    if (!hasEffectiveApiKey()) {
      inputEl.value = "";
      openModal("modal-wallet");
      showToast("Hãy nhập KIXA API Key trước để tải ảnh Nhân vật chính lên máy chủ.", "info");
      return;
    }

    const statusEl = document.getElementById("protagonist-status-note");
    if (statusEl) {
      statusEl.textContent = "Đang nén chuẩn HD & tải ảnh Nhân vật chính lên KIXA...";
      statusEl.style.color = "var(--accent-gold)";
    }

    try {
      const { url: uploadedUrl, thumbDataUrl } = await uploadBlobToKixa(
        file,
        file.name || "protagonist.jpg",
        true
      );
      state.protagonistImageUrl = uploadedUrl;
      state.protagonistThumb = thumbDataUrl || "";
      localStorage.setItem("bach_protagonist_url", uploadedUrl);
      if (thumbDataUrl) {
        try {
          localStorage.setItem("bach_protagonist_thumb", thumbDataUrl);
        } catch {}
      }
      renderProtagonistBar();
      showToast("Đã tải & khoá mặt Nhân vật chính thành công!", "success");
    } catch (err) {
      renderProtagonistBar();
      showToast(`Lỗi tải ảnh: ${err.message}`, "error");
    } finally {
      inputEl.value = "";
    }
  });

  document.getElementById("btn-clear-protagonist")?.addEventListener("click", () => {
    state.protagonistImageUrl = "";
    state.protagonistThumb = "";
    localStorage.removeItem("bach_protagonist_url");
    localStorage.removeItem("bach_protagonist_thumb");
    renderProtagonistBar();
    showToast("Đã bỏ ảnh Nhân vật chính.", "info");
  });

  document.getElementById("auto-main-char-desc")?.addEventListener("input", (e) => {
    state.protagonistHint = e.target.value;
    localStorage.setItem("bach_protagonist_hint", state.protagonistHint);
  });

  // Wallet & Cloud Sync Modal
  document.getElementById("btn-open-wallet").addEventListener("click", () => {
    document.getElementById("input-kixa-key").value = state.apiKey;
    openModal("modal-wallet");
    if (hasEffectiveApiKey()) refreshWalletBalance(true);
  });
  document.getElementById("btn-sync-cloud").addEventListener("click", () => openModal("modal-wallet"));

  document.getElementById("btn-toggle-key-vis").addEventListener("click", (e) => {
    const inp = document.getElementById("input-kixa-key");
    const isPwd = inp.type === "password";
    inp.type = isPwd ? "text" : "password";
    e.target.textContent = isPwd ? "Ẩn" : "Hiện";
  });

  document.getElementById("btn-save-verify-key").addEventListener("click", async () => {
    state.apiKey = document.getElementById("input-kixa-key").value.trim();
    localStorage.setItem("kixa_api_key", state.apiKey);
    await refreshWalletBalance(false);
  });

  document.getElementById("btn-clear-key").addEventListener("click", () => {
    state.apiKey = "";
    localStorage.removeItem("kixa_api_key");
    document.getElementById("input-kixa-key").value = "";
    refreshWalletBalance(true);
    showToast("Đã xoá API Key khỏi trình duyệt này.", "info");
  });

  document.getElementById("btn-cloud-push").addEventListener("click", () => pushProjectsToCloud(false));
  document.getElementById("btn-cloud-pull").addEventListener("click", () => pullProjectsFromCloud());

  document.getElementById("btn-import-kixa-orders").addEventListener("click", async () => {
    if (!hasEffectiveApiKey()) {
      showToast("Vui lòng lưu KIXA API Key trước.", "error");
      return;
    }
    const drawer = document.getElementById("kixa-orders-drawer");
    drawer.classList.remove("hidden");
    drawer.innerHTML = `<span class="field-hint">Đang tải 15 đơn gần nhất từ ví KIXA...</span>`;
    try {
      const res = await apiFetch("/api/kixa/generations?page=1&limit=15");
      const items = res.data || [];
      if (!items.length) {
        drawer.innerHTML = `<span class="field-hint">Chưa có đơn tạo video/ảnh nào trên tài khoản KIXA này.</span>`;
        return;
      }
      drawer.innerHTML = items
        .map((g) => {
          const fileUrl = g?.output?.files?.[0]?.url || "";
          return `
            <div class="catalog-row">
              <div class="catalog-row-meta">
                <div class="catalog-row-title mono">${escapeHtml(g.code || g.id.slice(0, 8))} · ${escapeHtml(g.model)}</div>
                <div class="catalog-row-sub">${escapeHtml(g.status)} · ${formatVnd(g.cost)}</div>
              </div>
              ${
                fileUrl && g.output?.type === "video"
                  ? `<button type="button" class="btn btn-secondary btn-xs js-import-order-shot" data-url="${escapeAttr(fileUrl)}" data-model="${escapeAttr(g.model)}">+ Đưa vào Phim</button>`
                  : ""
              }
            </div>
          `;
        })
        .join("");
    } catch (err) {
      drawer.innerHTML = `<span class="field-hint" style="color:var(--status-err)">${escapeHtml(err.message)}</span>`;
    }
  });

  document.getElementById("kixa-orders-drawer").addEventListener("click", (e) => {
    const btn = e.target.closest(".js-import-order-shot");
    if (!btn) return;
    const proj = getActiveProject();
    const newShotId = uid("shot");
    state.expandedShotIds.add(newShotId);
    proj.shots.push({
      id: newShotId,
      title: `Cảnh nhập từ KIXA (${proj.shots.length + 1})`,
      workflowMode: "multi_ref",
      modelId: btn.dataset.model || "seedance-2-6-sv1",
      camera: "",
      duration: 5,
      quality: "720p",
      enableAudio: true,
      characterTags: [],
      locationTag: "",
      startFrameUrl: "",
      endFrameUrl: "",
      audioUrl: "",
      actionPrompt: "",
      dialogue: "",
      soundCue: "",
      estimatedCost: null,
      generationId: null,
      generationCode: null,
      status: "succeeded",
      progress: 100,
      videoUrl: btn.dataset.url,
      errorMsg: "",
    });
    scheduleSave(true);
    renderAll();
    showToast("Đã thêm video từ lịch sử KIXA vào dự án hiện tại!", "success");
  });

  // Direct Prompt & Model Test Lab events
  document.getElementById("dp-family-select")?.addEventListener("change", () => {
    const val = document.getElementById("dp-family-select").value;
    document.querySelectorAll(".dp-family-chip").forEach((c) => c.classList.toggle("active", c.dataset.fam === val));
    refreshDirectPromptServerList();
  });
  document.getElementById("dp-quick-family-chips")?.addEventListener("click", (e) => {
    const chip = e.target.closest(".dp-family-chip");
    if (!chip) return;
    const famSel = document.getElementById("dp-family-select");
    if (famSel) {
      famSel.value = chip.dataset.fam || "";
      document.querySelectorAll(".dp-family-chip").forEach((c) => c.classList.toggle("active", c === chip));
      refreshDirectPromptServerList();
    }
  });
  ["dp-sort-select", "dp-search-input"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", refreshDirectPromptServerList);
    document.getElementById(id)?.addEventListener("change", refreshDirectPromptServerList);
  });
  ["dp-model-select", "dp-duration", "dp-quality", "dp-parse-mode", "dp-raw-prompt"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", updateDirectPromptLivePrice);
    document.getElementById(id)?.addEventListener("change", updateDirectPromptLivePrice);
  });
  document.getElementById("input-dp-ref-file")?.addEventListener("change", async (e) => {
    const inp = e.target;
    const file = inp.files?.[0];
    if (!file) return;
    if (!hasEffectiveApiKey()) {
      inp.value = "";
      openModal("modal-wallet");
      return;
    }
    const st = document.getElementById("dp-ref-status");
    if (st) st.textContent = "Đang tải ảnh mẫu lên KIXA...";
    try {
      state.dpRefImageUrl = await uploadBlobToKixa(file, file.name || "test_ref.jpg");
      if (st) {
        st.textContent = "✓ Đã gắn Ảnh mẫu Test";
        st.style.color = "#7ddc9a";
      }
      document.getElementById("btn-clear-dp-ref")?.classList.remove("hidden");
      refreshDirectPromptServerList();
    } catch (err) {
      if (st) st.textContent = "Lỗi tải ảnh mẫu";
      showToast(err.message, "error");
    } finally {
      inp.value = "";
    }
  });
  document.getElementById("btn-clear-dp-ref")?.addEventListener("click", () => {
    state.dpRefImageUrl = "";
    document.getElementById("btn-clear-dp-ref")?.classList.add("hidden");
    const st = document.getElementById("dp-ref-status");
    if (st) {
      st.textContent = "Không đính kèm ảnh = Chạy Text-to-Video thuần";
      st.style.color = "";
    }
    refreshDirectPromptServerList();
  });
  document.getElementById("btn-dp-estimate")?.addEventListener("click", async () => {
    if (!hasEffectiveApiKey()) {
      openModal("modal-wallet");
      return;
    }
    const modelId = document.getElementById("dp-model-select")?.value;
    const model = (state.models || []).find((m) => m.id === modelId);
    if (!model) return;
    const dur = Number(document.getElementById("dp-duration")?.value) || 5;
    const qual = document.getElementById("dp-quality")?.value || "720p";
    const aspect = document.getElementById("dp-aspect")?.value || "9:16";
    const promptTxt = (document.getElementById("dp-raw-prompt")?.value || "Test video prompt").trim();
    const cap = analyzeModelCapabilities(model);
    const wfMode = state.dpRefImageUrl ? (cap.supportsMultiRef ? "multi_ref" : "i2v") : "t2v";
    try {
      const payload = buildKixaPayload({
        shot: {
          workflowMode: wfMode,
          duration: dur,
          quality: qual,
          aspectRatio: aspect,
          enableAudio: true,
          actionPrompt: promptTxt,
          rawPromptOnly: true,
          startFrameUrl: state.dpRefImageUrl || "",
          characterTags: [],
        },
        project: { aspectRatio: aspect, rawPromptMode: true, characters: [], locations: [] },
        model,
        resolveHttpsUrl: (u) => u,
      });
      const est = await apiFetch("/api/kixa/estimate", { method: "POST", body: JSON.stringify(payload) });
      const box = document.getElementById("dp-live-price-box");
      if (box && est?.cost !== undefined) {
        box.textContent = `Báo giá chính xác từ KIXA (${model.id}): ${formatVnd(est.cost)} / cảnh`;
      }
      showToast(`Giá chính xác máy chủ ${model.id}: ${formatVnd(est.cost)}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });
  document.getElementById("btn-dp-to-storyboard")?.addEventListener("click", () =>
    buildProjectFromDirectPrompt({ autoRenderNow: false })
  );
  document.getElementById("btn-dp-render-now")?.addEventListener("click", () =>
    buildProjectFromDirectPrompt({ autoRenderNow: true })
  );

  // Tab 2: Character, NPC & World Bible +/- Accordions & Add NPC / Location events
  document.getElementById("btn-toggle-bible-chars")?.addEventListener("click", () => {
    state.bibleCharsCollapsed = !state.bibleCharsCollapsed;
    renderBibleTab();
  });
  document.getElementById("btn-toggle-bible-locs")?.addEventListener("click", () => {
    state.bibleLocsCollapsed = !state.bibleLocsCollapsed;
    renderBibleTab();
  });
  document.getElementById("pane-bible")?.addEventListener("click", (e) => {
    const bar = e.target.closest(".js-toggle-bible-card");
    if (!bar) return;
    const id = bar.dataset.itemId;
    if (!id) return;
    if (state.collapsedBibleCardIds.has(id)) state.collapsedBibleCardIds.delete(id);
    else state.collapsedBibleCardIds.add(id);
    renderBibleTab();
  });
  document.getElementById("btn-add-npc")?.addEventListener("click", () => {
    const proj = getActiveProject();
    state.bibleCharsCollapsed = false;
    proj.characters.push({
      id: uid("char"),
      tag: `npc_${Date.now().toString(36)}`,
      isNpc: true,
      name: `Nhân vật phụ ${proj.characters.length}`,
      role: "Nhân vật phụ (NPC)",
      appearance: "",
      imagePrompt: "",
      imageUrl: "",
      status: "idle",
    });
    scheduleSave(false);
    renderAll();
    showToast("Đã thêm hồ sơ Nhân vật phụ (NPC)! Gắn vào cảnh nào ở Storyboard là tự khoá ngoại hình.", "success");
  });
  document.getElementById("btn-add-npc-template")?.addEventListener("click", () => {
    const key = document.getElementById("npc-quick-template")?.value;
    const tpl = NPC_TEMPLATES[key];
    if (!tpl) {
      showToast("Hãy chọn 1 mẫu NPC trong ô bên trái trước.", "info");
      return;
    }
    const proj = getActiveProject();
    state.bibleCharsCollapsed = false;
    proj.characters.push({
      id: uid("char"),
      tag: `npc_${Date.now().toString(36)}`,
      isNpc: true,
      name: tpl.name,
      role: tpl.role,
      appearance: tpl.appearance,
      imagePrompt: tpl.appearance,
      imageUrl: "",
      status: "idle",
    });
    scheduleSave(true);
    renderAll();
    showToast(`Đã thêm NPC "${tpl.name}"!`, "success");
  });
  document.getElementById("btn-add-loc-template")?.addEventListener("click", () => {
    const key = document.getElementById("loc-quick-template")?.value;
    const tpl = LOCATION_TEMPLATES[key];
    if (!tpl) {
      showToast("Hãy chọn 1 mẫu bối cảnh nối tiếp trong ô bên trái trước.", "info");
      return;
    }
    const proj = getActiveProject();
    state.bibleLocsCollapsed = false;
    proj.locations.push({
      id: uid("loc"),
      tag: `loc_${Date.now().toString(36)}`,
      name: tpl.name,
      atmosphere: tpl.atmosphere,
      imagePrompt: tpl.atmosphere,
      imageUrl: "",
      status: "idle",
    });
    scheduleSave(true);
    renderAll();
    showToast(`Đã thêm bối cảnh "${tpl.name}"!`, "success");
  });

  document.getElementById("btn-add-character").addEventListener("click", () => {
    const proj = getActiveProject();
    proj.characters.push({
      id: uid("char"),
      tag: `char_${Date.now().toString(36)}`,
      name: `Nhân vật ${proj.characters.length + 1}`,
      role: "",
      appearance: "",
      imagePrompt: "",
      imageUrl: "",
      status: "idle",
    });
    scheduleSave(false);
    renderAll();
  });

  document.getElementById("btn-add-location").addEventListener("click", () => {
    const proj = getActiveProject();
    proj.locations.push({
      id: uid("loc"),
      tag: `loc_${Date.now().toString(36)}`,
      name: `Bối cảnh ${proj.locations.length + 1}`,
      atmosphere: "",
      imagePrompt: "",
      imageUrl: "",
      status: "idle",
    });
    scheduleSave(false);
    renderAll();
  });

  document.getElementById("btn-render-all-bible").addEventListener("click", async () => {
    if (!hasEffectiveApiKey()) {
      openModal("modal-wallet");
      showToast("Hãy nhập KIXA API Key để tạo ảnh nhân vật & bối cảnh (160 đ/ảnh).", "info");
      return;
    }
    const proj = getActiveProject();
    const pendingChars = proj.characters.filter((c) => !c.imageUrl && (c.imagePrompt || c.name));
    const pendingLocs = proj.locations.filter((l) => !l.imageUrl && (l.imagePrompt || l.name));
    if (!pendingChars.length && !pendingLocs.length) {
      showToast("Tất cả nhân vật và bối cảnh đều đã có ảnh gốc!", "info");
      return;
    }

    showToast(`Bắt đầu tạo ${pendingChars.length + pendingLocs.length} ảnh gốc qua Muse Image...`, "info");
    await Promise.all([
      ...pendingChars.map(async (c) => {
        c.status = "rendering";
        renderBibleTab();
        try {
          c.imageUrl = await generateMuseImage({
            prompt: `${proj.visualStyle}. Nhân vật ${c.name}: ${c.imagePrompt || c.role}`,
            aspectRatio: proj.aspectRatio,
          });
          c.status = "ready";
        } catch (err) {
          c.status = "idle";
          showToast(`Lỗi tạo ảnh ${c.name}: ${err.message}`, "error");
        }
        renderAll();
      }),
      ...pendingLocs.map(async (l) => {
        l.status = "rendering";
        renderBibleTab();
        try {
          l.imageUrl = await generateMuseImage({
            prompt: `${proj.visualStyle}. Bối cảnh không gian ${l.name}: ${l.imagePrompt}`,
            aspectRatio: proj.aspectRatio,
          });
          l.status = "ready";
        } catch (err) {
          l.status = "idle";
          showToast(`Lỗi tạo ảnh ${l.name}: ${err.message}`, "error");
        }
        renderAll();
      }),
    ]);
    scheduleSave(true);
  });

  // Delegated events for Character & Location cards
  document.getElementById("pane-bible").addEventListener("input", (e) => {
    const proj = getActiveProject();
    const charCard = e.target.closest("[data-char-id]");
    if (charCard && e.target.classList.contains("js-char-field")) {
      const c = proj.characters.find((x) => x.id === charCard.dataset.charId);
      if (c) {
        c[e.target.dataset.field] = e.target.value;
        scheduleSave(false);
      }
    }
    const locCard = e.target.closest("[data-loc-id]");
    if (locCard && e.target.classList.contains("js-loc-field")) {
      const l = proj.locations.find((x) => x.id === locCard.dataset.locId);
      if (l) {
        l[e.target.dataset.field] = e.target.value;
        scheduleSave(false);
      }
    }
  });

  document.getElementById("pane-bible").addEventListener("click", async (e) => {
    const proj = getActiveProject();
    const charCard = e.target.closest("[data-char-id]");
    if (charCard) {
      const c = proj.characters.find((x) => x.id === charCard.dataset.charId);
      if (!c) return;
      if (e.target.closest(".js-del-char")) {
        proj.characters = proj.characters.filter((x) => x.id !== c.id);
        scheduleSave(true);
        renderAll();
        return;
      }
      if (e.target.closest(".js-gen-char-img")) {
        if (!hasEffectiveApiKey()) {
          openModal("modal-wallet");
          return;
        }
        c.status = "rendering";
        renderBibleTab();
        try {
          c.imageUrl = await generateMuseImage({
            prompt: `${proj.visualStyle}. Nhân vật ${c.name} (${c.role || ""}): ${c.imagePrompt || c.name}`,
            aspectRatio: proj.aspectRatio,
            refUrls: c.imageUrl ? [c.imageUrl] : [],
          });
          c.status = "ready";
          scheduleSave(true);
          showToast(`Đã tạo ảnh gốc cho nhân vật ${c.name}!`, "success");
        } catch (err) {
          c.status = "idle";
          showToast(err.message, "error");
        }
        renderAll();
      }
    }

    const locCard = e.target.closest("[data-loc-id]");
    if (locCard) {
      const l = proj.locations.find((x) => x.id === locCard.dataset.locId);
      if (!l) return;
      if (e.target.closest(".js-del-loc")) {
        proj.locations = proj.locations.filter((x) => x.id !== l.id);
        scheduleSave(true);
        renderAll();
        return;
      }
      if (e.target.closest(".js-gen-loc-img")) {
        if (!hasEffectiveApiKey()) {
          openModal("modal-wallet");
          return;
        }
        l.status = "rendering";
        renderBibleTab();
        try {
          l.imageUrl = await generateMuseImage({
            prompt: buildCrispLocationImagePrompt(proj, l),
            aspectRatio: proj.aspectRatio,
            refUrls: l.imageUrl ? [l.imageUrl] : [],
          });
          l.status = "ready";
          scheduleSave(true);
          showToast(`Đã tạo ảnh gốc cho bối cảnh ${l.name}!`, "success");
        } catch (err) {
          l.status = "idle";
          showToast(err.message, "error");
        }
        renderAll();
      }
    }
  });

  document.getElementById("pane-bible").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!hasEffectiveApiKey()) {
      openModal("modal-wallet");
      showToast("Vui lòng nhập KIXA API Key để tải tệp tham chiếu lên KIXA.", "info");
      e.target.value = "";
      return;
    }

    const proj = getActiveProject();
    const charCard = e.target.closest("[data-char-id]");
    const locCard = e.target.closest("[data-loc-id]");

    try {
      showToast("Đang tải ảnh lên máy chủ KIXA...", "info");
      const remoteUrl = await uploadBlobToKixa(file, file.name);
      if (charCard) {
        const c = proj.characters.find((x) => x.id === charCard.dataset.charId);
        if (c) c.imageUrl = remoteUrl;
      } else if (locCard) {
        const l = proj.locations.find((x) => x.id === locCard.dataset.locId);
        if (l) l.imageUrl = remoteUrl;
      }
      scheduleSave(true);
      renderAll();
      showToast("Tải ảnh tham chiếu lên thành công!", "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      e.target.value = "";
    }
  });

  // Tab 3: Storyboard Batch Commands
  document.getElementById("btn-add-shot").addEventListener("click", () => {
    const proj = getActiveProject();
    const preset = document.getElementById("global-preset-select").value;
    proj.shots.push({
      id: uid("shot"),
      title: `Cảnh ${proj.shots.length + 1}`,
      workflowMode: "multi_ref",
      modelId: pickRecommendedModelId("multi_ref", preset, state.models),
      camera: "Trung cảnh — Máy quay chuyển động mượt",
      duration: 5,
      quality: "720p",
      enableAudio: true,
      characterTags: proj.characters[0] ? [proj.characters[0].tag] : [],
      locationTag: proj.locations[0] ? proj.locations[0].tag : "",
      startFrameUrl: "",
      endFrameUrl: "",
      audioUrl: "",
      actionPrompt: "",
      dialogue: "",
      soundCue: "",
      estimatedCost: null,
      generationId: null,
      generationCode: null,
      status: "idle",
      progress: 0,
      videoUrl: "",
      errorMsg: "",
    });
    scheduleSave(false);
    renderAll();
  });

  document.getElementById("btn-apply-preset-all").addEventListener("click", () => {
    const proj = getActiveProject();
    const preset = document.getElementById("global-preset-select").value;
    for (const s of proj.shots) {
      s.modelId = pickRecommendedModelId(s.workflowMode, preset, state.models);
      s.estimatedCost = null;
    }
    scheduleSave(false);
    renderStoryboard();
    showToast("Đã cập nhật máy chủ tối ưu cho toàn bộ các cảnh!", "success");
  });

  document.getElementById("chk-auto-enhance-storyboard")?.addEventListener("change", (e) => {
    state.autoEnhanceStoryboard = Boolean(e.target.checked);
    localStorage.setItem("bach_auto_enhance", state.autoEnhanceStoryboard ? "1" : "0");
    const proj = getActiveProject();
    updateAutoEnhanceHeaderStatus(proj);
    if (state.autoEnhanceStoryboard && hasEffectiveApiKey()) {
      autoEnhanceAllStoryboardPrompts(proj, { force: false, notify: true });
    }
  });

  document.getElementById("btn-enhance-all-shots")?.addEventListener("click", async () => {
    if (!hasEffectiveApiKey()) {
      openModal("modal-wallet");
      showToast("Hãy nhập KIXA API Key trước để AI trau chuốt toàn bộ Prompt.", "info");
      return;
    }
    await autoEnhanceAllStoryboardPrompts(getActiveProject(), { force: true, notify: true });
  });

  document.getElementById("btn-open-catalog").addEventListener("click", () => {
    state.catalogTargetShotId = null;
    renderCatalogModalList();
    openModal("modal-catalog");
  });

  document.getElementById("btn-estimate-all").addEventListener("click", async () => {
    if (!hasEffectiveApiKey()) {
      openModal("modal-wallet");
      showToast("Hãy nhập KIXA API Key để tính báo giá chính xác cho cả phim.", "info");
      return;
    }
    const proj = getActiveProject();
    showToast(`Đang lấy báo giá chính xác cho ${proj.shots.length} cảnh từ KIXA...`, "info");
    let sum = 0;
    for (const s of proj.shots) {
      try {
        const c = await estimateSingleShot(s, true);
        if (c) sum += c;
      } catch (err) {
        showToast(`Cảnh "${s.title}": ${err.message}`, "error");
      }
    }
    showToast(`Tổng chi phí chính xác toàn phim (${proj.shots.length} cảnh): ${formatVnd(sum)}`, "success");
  });

  document.getElementById("btn-render-seamless-chain")?.addEventListener("click", async () => {
    if (!hasEffectiveApiKey()) {
      openModal("modal-wallet");
      showToast("Hãy nhập KIXA API Key để chạy Render Nối Liền Mạch.", "info");
      return;
    }
    const proj = getActiveProject();
    const pendingCount = proj.shots.filter((s) => !s.videoUrl).length;
    if (!pendingCount) {
      showToast("Tất cả các cảnh đã dựng xong! Hãy qua tab 04 Xuất phim để ghép MP4 liền mạch.", "info");
      return;
    }

    const btn = document.getElementById("btn-render-seamless-chain");
    const prevText = btn.textContent;
    btn.disabled = true;
    showToast(
      "Bắt đầu Render Nối Liền Mạch chuẩn Studio TQ: dựng từng cảnh & tự trích khung cuối khoá nối sang cảnh sau!",
      "info"
    );

    try {
      for (let i = 0; i < proj.shots.length; i++) {
        const shot = proj.shots[i];
        btn.textContent = `Đang nối cảnh ${i + 1}/${proj.shots.length}...`;

        // Chain continuity from previous shot if in same space
        if (i > 0 && !shot.videoUrl) {
          const prevShot = proj.shots[i - 1];
          const sameLocation =
            !shot.locationTag || !prevShot?.locationTag || shot.locationTag === prevShot.locationTag;

          if (prevShot?.videoUrl && sameLocation) {
            if (shot.workflowMode === "extend") {
              shot.extendVideoUrl = prevShot.videoUrl;
            } else if (!shot.startFrameUrl) {
              try {
                const lastFrameBlob = await captureVideoLastFrameBlob(prevShot.videoUrl, state.apiKey);
                const frameUrl = await uploadBlobToKixa(lastFrameBlob, `chain_shot_${i}.jpg`);
                shot.startFrameUrl = frameUrl;
                scheduleSave(false);
                renderStoryboard();
              } catch {
                // Continue cleanly with @Image1 + @Image2 dual-anchor if frame extraction fails
              }
            }
          }
        }

        if (!shot.videoUrl && shot.status !== "queued" && shot.status !== "processing") {
          await submitSingleShotGeneration(shot, true);
        }

        // Wait until this shot completes so we can chain its exact final frame into shot i+1
        let guard = 0;
        while ((shot.status === "queued" || shot.status === "processing") && guard < 120) {
          await new Promise((r) => setTimeout(r, 5000));
          await pollRunningGenerations();
          guard += 1;
        }

        if (shot.status === "failed" || shot.status === "cancelled") {
          showToast(`Dừng chuỗi tại Cảnh ${i + 1} (${shot.errorMsg || "đã huỷ"}).`, "error");
          break;
        }
      }

      const allReady = proj.shots.length > 0 && proj.shots.every((s) => Boolean(s.videoUrl));
      if (allReady) {
        showToast("Đã dựng nối liền mạch xong toàn bộ phim! Đang mở Phòng chiếu để xuất MP4...", "success");
        switchTab("cinema");
      }
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  });

  document.getElementById("btn-render-pending").addEventListener("click", async () => {
    if (!hasEffectiveApiKey()) {
      openModal("modal-wallet");
      showToast("Hãy nhập KIXA API Key để bắt đầu render hàng loạt.", "info");
      return;
    }
    const proj = getActiveProject();
    const pending = proj.shots.filter(
      (s) => !s.videoUrl && s.status !== "queued" && s.status !== "processing"
    );
    if (!pending.length) {
      showToast("Tất cả các cảnh đều đã dựng xong hoặc đang chạy trong hàng đợi!", "info");
      return;
    }

    const maxParallel = Math.min(state.wallet.concurrency || 10, 6);
    showToast(`Đang gửi ${pending.length} cảnh vào hàng đợi KIXA (tối đa ${maxParallel} luồng song song)...`, "info");

    const queue = [...pending];
    const workers = Array.from({ length: Math.min(maxParallel, queue.length) }, async () => {
      while (queue.length > 0) {
        const nextShot = queue.shift();
        if (nextShot) await submitSingleShotGeneration(nextShot, true);
      }
    });
    await Promise.all(workers);
  });

  // Delegated events inside Storyboard shots
  const shotsContainer = document.getElementById("shots-container");

  shotsContainer.addEventListener("input", (e) => {
    const card = e.target.closest("[data-shot-id]");
    if (!card) return;
    const shot = getActiveProject().shots.find((s) => s.id === card.dataset.shotId);
    if (!shot) return;

    if (e.target.classList.contains("js-shot-field")) {
      const field = e.target.dataset.field;
      shot[field] = field === "duration" ? Number(e.target.value) : e.target.value;
      if (field === "actionPrompt") {
        shot.promptUserEdited = Boolean(shot.promptEnhanced);
      }
      if (field === "duration" || field === "quality") {
        shot.estimatedCost = null;
      }
      scheduleSave(false);
    }
  });

  shotsContainer.addEventListener("change", async (e) => {
    const card = e.target.closest("[data-shot-id]");
    if (!card) return;
    const proj = getActiveProject();
    const shot = proj.shots.find((s) => s.id === card.dataset.shotId);
    if (!shot) return;

    if (e.target.classList.contains("js-shot-mode")) {
      shot.workflowMode = e.target.value;
      const preset = document.getElementById("global-preset-select").value;
      shot.modelId = pickRecommendedModelId(shot.workflowMode, preset, state.models);
      shot.estimatedCost = null;
      scheduleSave(false);
      renderStoryboard();
      return;
    }

    if (e.target.classList.contains("js-shot-audio-chk")) {
      shot.enableAudio = e.target.checked;
      shot.estimatedCost = null;
      scheduleSave(false);
      return;
    }

    // File uploads on Shot card (start frame, end frame, audio track)
    if (
      e.target.classList.contains("js-upload-start-frame") ||
      e.target.classList.contains("js-upload-end-frame") ||
      e.target.classList.contains("js-upload-shot-audio")
    ) {
      const file = e.target.files?.[0];
      if (!file) return;
      if (!hasEffectiveApiKey()) {
        openModal("modal-wallet");
        e.target.value = "";
        return;
      }
      try {
        showToast(`Đang tải tệp "${file.name}" lên KIXA...`, "info");
        const remoteUrl = await uploadBlobToKixa(file, file.name);
        if (e.target.classList.contains("js-upload-start-frame")) shot.startFrameUrl = remoteUrl;
        if (e.target.classList.contains("js-upload-end-frame")) shot.endFrameUrl = remoteUrl;
        if (e.target.classList.contains("js-upload-shot-audio")) shot.audioUrl = remoteUrl;
        scheduleSave(true);
        renderStoryboard();
        showToast("Đã đính kèm tệp vào cảnh quay!", "success");
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        e.target.value = "";
      }
    }
  });

  document.getElementById("btn-expand-all-shots")?.addEventListener("click", () => {
    const proj = getActiveProject();
    (proj.shots || []).forEach((sh) => state.expandedShotIds.add(sh.id));
    renderStoryboard();
  });
  document.getElementById("btn-collapse-all-shots")?.addEventListener("click", () => {
    state.expandedShotIds.clear();
    renderStoryboard();
  });
  document.getElementById("storyboard-shot-pills")?.addEventListener("click", (e) => {
    const pill = e.target.closest(".js-jump-shot-pill");
    if (!pill) return;
    const shotId = pill.dataset.shotId;
    if (!shotId) return;
    if (state.expandedShotIds.has(shotId)) {
      state.expandedShotIds.delete(shotId);
    } else {
      state.expandedShotIds.add(shotId);
    }
    renderStoryboard();
    if (state.expandedShotIds.has(shotId)) {
      document.getElementById(`shot-card-${shotId}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });

  shotsContainer.addEventListener("click", async (e) => {
    if (e.target.closest(".js-toggle-shot-collapse") && !e.target.closest(".js-render-shot")) {
      const card = e.target.closest("[data-shot-id]");
      if (!card) return;
      const shotId = card.dataset.shotId;
      const nowOpen = !state.expandedShotIds.has(shotId);
      if (nowOpen) state.expandedShotIds.add(shotId);
      else state.expandedShotIds.delete(shotId);
      card.classList.toggle("collapsed", !nowOpen);
      const pm = card.querySelector(".js-shot-pm-icon");
      if (pm) pm.innerHTML = nowOpen ? "&minus;" : "+";
      const pill = document.querySelector(`.js-jump-shot-pill[data-shot-id="${shotId}"]`);
      if (pill) {
        pill.classList.toggle("open", nowOpen);
        pill.textContent = pill.textContent.replace(/^[+−-]/, nowOpen ? "−" : "+");
      }
      return;
    }
    const card = e.target.closest("[data-shot-id]");
    if (!card) return;
    const proj = getActiveProject();
    const shotIdx = proj.shots.findIndex((s) => s.id === card.dataset.shotId);
    const shot = proj.shots[shotIdx];
    if (!shot) return;

    if (e.target.closest(".js-del-shot")) {
      proj.shots.splice(shotIdx, 1);
      scheduleSave(true);
      renderAll();
      return;
    }

    const moveBtn = e.target.closest(".js-move-shot");
    if (moveBtn) {
      const dir = Number(moveBtn.dataset.dir);
      const targetIdx = shotIdx + dir;
      if (targetIdx >= 0 && targetIdx < proj.shots.length) {
        const [item] = proj.shots.splice(shotIdx, 1);
        proj.shots.splice(targetIdx, 0, item);
        scheduleSave(true);
        renderAll();
      }
      return;
    }

    const charChip = e.target.closest(".js-toggle-char-tag");
    if (charChip) {
      const tag = charChip.dataset.tag;
      const set = new Set(shot.characterTags || []);
      if (set.has(tag)) set.delete(tag);
      else set.add(tag);
      shot.characterTags = Array.from(set);
      scheduleSave(false);
      renderStoryboard();
      return;
    }

    const locChip = e.target.closest(".js-toggle-loc-tag");
    if (locChip) {
      const tag = locChip.dataset.tag;
      shot.locationTag = shot.locationTag === tag ? "" : tag;
      scheduleSave(false);
      renderStoryboard();
      return;
    }

    if (e.target.closest(".js-pick-shot-server")) {
      state.catalogTargetShotId = shot.id;
      renderCatalogModalList();
      openModal("modal-catalog");
      return;
    }

    if (e.target.closest(".js-estimate-shot")) {
      try {
        await estimateSingleShot(shot, false);
      } catch (err) {
        showToast(err.message, "error");
      }
      return;
    }

    if (e.target.closest(".js-render-shot")) {
      await submitSingleShotGeneration(shot, true);
      return;
    }

    if (e.target.closest(".js-cancel-shot") && shot.generationId) {
      try {
        await apiFetch(`/api/kixa/generations/${encodeURIComponent(shot.generationId)}/cancel`, {
          method: "POST",
        });
        shot.status = "cancelled";
        scheduleSave(false);
        renderStoryboard();
        refreshWalletBalance(true);
        showToast("Đã huỷ đơn và hoàn tiền về ví KIXA!", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
      return;
    }

    if (e.target.closest(".js-chain-prev-shot")) {
      if (!hasEffectiveApiKey()) {
        openModal("modal-wallet");
        return;
      }
      const prevShot = shotIdx > 0 ? proj.shots[shotIdx - 1] : null;
      if (!prevShot?.videoUrl) {
        showToast(`Cảnh ${shotIdx} chưa có video hoàn tất. Hãy render Cảnh ${shotIdx} trước hoặc bấm "Render Nối Liền Mạch" ở thanh trên!`, "info");
        return;
      }
      const btn = e.target.closest(".js-chain-prev-shot");
      const oldLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Đang trích khung cuối...";
      try {
        if (shot.workflowMode === "extend") {
          shot.extendVideoUrl = prevShot.videoUrl;
          scheduleSave(true);
          renderStoryboard();
          showToast(`Đã gắn video Cảnh ${shotIdx} để kéo dài liền mạch trực tiếp (Extend)!`, "success");
        } else {
          const frameBlob = await captureVideoLastFrameBlob(prevShot.videoUrl, state.apiKey);
          const frameUrl = await uploadBlobToKixa(frameBlob, `chain_from_shot_${shotIdx}.jpg`);
          shot.startFrameUrl = frameUrl;
          scheduleSave(true);
          renderStoryboard();
          showToast(`Đã khoá khung hình cuối Cảnh ${shotIdx} sang Cảnh ${shotIdx + 1} (0 đ) — chuyển cảnh mượt không giật!`, "success");
        }
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
      return;
    }

    if (e.target.closest(".js-gen-shot-keyframe")) {
      if (!hasEffectiveApiKey()) {
        openModal("modal-wallet");
        return;
      }
      const btn = e.target.closest(".js-gen-shot-keyframe");
      btn.disabled = true;
      btn.textContent = "Đang vẽ ảnh (160 đ)...";
      try {
        const refs = collectShotReferenceAssets(shot, proj).map((r) => r.url);
        const url = await generateMuseImage({
          prompt: `${proj.visualStyle}. ${shot.camera || ""}. ${shot.actionPrompt || shot.title}`,
          aspectRatio: proj.aspectRatio,
          refUrls: refs,
        });
        shot.startFrameUrl = url;
        scheduleSave(true);
        renderStoryboard();
        showToast("Đã tạo ảnh mở đầu cho cảnh! Bạn có thể duyệt bố cục trước khi dựng video.", "success");
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "Tạo ảnh mở đầu (160 đ)";
      }
      return;
    }

    if (e.target.closest(".js-ai-enhance-shot")) {
      if (!hasEffectiveApiKey()) {
        openModal("modal-wallet");
        return;
      }
      await enhanceSingleShotPrompt(shot, proj, { force: true, silent: false });
      return;
    }

    if (e.target.closest(".js-open-mic")) {
      state.recordingTargetShotId = shot.id;
      state.recordedBlob = null;
      document.getElementById("recorder-dialogue-text").textContent =
        shot.dialogue || "Đọc lời thoại của nhân vật cho cảnh quay này...";
      document.getElementById("recorder-timer").textContent = "00:00";
      document.getElementById("recorder-preview-audio").classList.add("hidden");
      document.getElementById("btn-rec-upload").classList.add("hidden");
      document.getElementById("btn-rec-toggle").textContent = "Bắt đầu thu âm";
      openModal("modal-recorder");
    }
  });

  // Catalog Filters & Server Selection
  ["catalog-search", "catalog-family-filter", "catalog-audio-only", "catalog-ref-only"].forEach((id) => {
    document.getElementById(id).addEventListener("input", renderCatalogModalList);
    document.getElementById(id).addEventListener("change", renderCatalogModalList);
  });

  document.getElementById("catalog-results-list").addEventListener("click", (e) => {
    const btn = e.target.closest(".js-select-catalog-model");
    if (!btn || !state.catalogTargetShotId) return;
    const shot = getActiveProject().shots.find((s) => s.id === state.catalogTargetShotId);
    if (shot) {
      shot.modelId = btn.dataset.modelId;
      shot.estimatedCost = null;
      scheduleSave(false);
      renderStoryboard();
      showToast(`Đã chọn máy chủ ${shot.modelId} cho cảnh "${shot.title}"`, "success");
    }
    closeModal("modal-catalog");
  });

  // Voice Recorder Modal Controls
  const voiceRecorder = new VoiceRecorderController({
    onTick: (sec) => {
      const m = String(Math.floor(sec / 60)).padStart(2, "0");
      const s = String(sec % 60).padStart(2, "0");
      document.getElementById("recorder-timer").textContent = `${m}:${s}`;
    },
    onFinished: (blob, filename) => {
      state.recordedBlob = blob;
      state.recordedFilename = filename;
      const audioEl = document.getElementById("recorder-preview-audio");
      audioEl.src = URL.createObjectURL(blob);
      audioEl.classList.remove("hidden");
      document.getElementById("btn-rec-upload").classList.remove("hidden");
      document.getElementById("btn-rec-toggle").textContent = "Thu lại";
    },
  });

  document.getElementById("btn-rec-toggle").addEventListener("click", async () => {
    if (voiceRecorder.isRecording) {
      voiceRecorder.stop();
    } else {
      try {
        await voiceRecorder.start();
        document.getElementById("btn-rec-toggle").textContent = "Dừng thu âm";
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  });

  document.getElementById("btn-rec-upload").addEventListener("click", async () => {
    if (!state.recordedBlob || !state.recordingTargetShotId) return;
    if (!hasEffectiveApiKey()) {
      closeModal("modal-recorder");
      openModal("modal-wallet");
      return;
    }
    const btn = document.getElementById("btn-rec-upload");
    btn.disabled = true;
    btn.textContent = "Đang tải bản thu lên KIXA...";
    try {
      const remoteUrl = await uploadBlobToKixa(state.recordedBlob, state.recordedFilename);
      const shot = getActiveProject().shots.find((s) => s.id === state.recordingTargetShotId);
      if (shot) {
        shot.audioUrl = remoteUrl;
        scheduleSave(true);
        renderStoryboard();
      }
      closeModal("modal-recorder");
      showToast("Đã gắn bản thu âm thoại vào cảnh quay!", "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Dùng bản thu này cho cảnh";
    }
  });

  // Tab 4: Cinema Continuous Playback & Exports
  const player = document.getElementById("cinema-player");

  player.addEventListener("timeupdate", updateLiveCinemaSubtitleOverlay);
  player.addEventListener("loadedmetadata", updateLiveCinemaSubtitleOverlay);
  document.getElementById("export-subtitle-mode")?.addEventListener("change", (e) => {
    const proj = getActiveProject();
    getProjectSubtitleConfig(proj).burnMode = e.target.value;
    scheduleSave(false);
  });
  document.getElementById("btn-auto-translate-subs")?.addEventListener("click", async () => {
    if (!hasEffectiveApiKey()) {
      openModal("modal-wallet");
      return;
    }
    await ensureProjectEnglishSubtitles(getActiveProject(), { force: true, silent: false });
  });

  player.addEventListener("ended", () => {
    if (!state.cinemaPlayingAll) return;
    const readyShots = (getActiveProject().shots || []).filter((s) => Boolean(s.videoUrl));
    if (state.cinemaCurrentIndex + 1 < readyShots.length) {
      state.cinemaCurrentIndex += 1;
      renderCinemaTab();
      player.play().catch(() => {});
    } else {
      state.cinemaPlayingAll = false;
    }
  });

  document.getElementById("btn-play-all-film").addEventListener("click", () => {
    const readyShots = (getActiveProject().shots || []).filter((s) => Boolean(s.videoUrl));
    if (!readyShots.length) {
      showToast("Chưa có cảnh video nào đã render để chiếu.", "info");
      return;
    }
    state.cinemaPlayingAll = true;
    state.cinemaCurrentIndex = 0;
    renderCinemaTab();
    player.play().catch(() => {});
  });

  document.getElementById("btn-stop-film").addEventListener("click", () => {
    state.cinemaPlayingAll = false;
    player.pause();
    player.currentTime = 0;
  });

  document.getElementById("cinema-player-sub-mode")?.addEventListener("change", async (e) => {
    const proj = getActiveProject();
    getProjectSubtitleConfig(proj).playerMode = e.target.value;
    scheduleSave(false);
    if ((e.target.value === "bilingual" || e.target.value === "en_only") && hasEffectiveApiKey()) {
      await ensureProjectEnglishSubtitles(proj, { force: false, silent: true });
    }
    updateLiveCinemaSubtitleOverlay();
  });
  document.getElementById("export-srt-mode")?.addEventListener("change", (e) => {
    const proj = getActiveProject();
    getProjectSubtitleConfig(proj).srtMode = e.target.value;
    scheduleSave(false);
  });

  document.getElementById("cinema-timeline-strip").addEventListener("click", (e) => {
    const clip = e.target.closest("[data-ready-idx]");
    if (!clip) return;
    state.cinemaCurrentIndex = Number(clip.dataset.readyIdx);
    renderCinemaTab();
    player.play().catch(() => {});
  });

  document.getElementById("btn-merge-movie").addEventListener("click", async () => {
    const proj = getActiveProject();
    const wrap = document.getElementById("merge-progress-wrap");
    const bar = document.getElementById("merge-progress-bar");
    const txt = document.getElementById("merge-progress-text");
    const btn = document.getElementById("btn-merge-movie");

    btn.disabled = true;
    wrap.classList.remove("hidden");
    try {
      const subCfg = getProjectSubtitleConfig(proj);
      const burnMode = subCfg.burnMode;
      if ((burnMode === "bilingual" || burnMode === "en_only") && hasEffectiveApiKey()) {
        bar.style.width = "4%";
        txt.textContent = "Đang chuẩn bị & đồng bộ phụ đề Song ngữ Việt – Anh...";
        await ensureProjectEnglishSubtitles(proj, { force: false, silent: true });
      }
      const { blob, extension, qcSummary } = await mergeFilmInBrowser({
        shots: proj.shots,
        project: proj,
        targetShortEdge: Number(document.getElementById("export-resolution").value) || 1080,
        burnSubtitles: burnMode !== "none",
        subtitleMode: burnMode,
        masterClarity: document.getElementById("chk-master-clarity")?.checked !== false,
        apiKey: state.apiKey,
        onProgress: (pct, caption) => {
          bar.style.width = `${pct}%`;
          txt.textContent = caption;
        },
      });
      const safeName = (proj.title || "Phim_Ngan_AI").replace(/\s+/g, "_");
      triggerBlobDownload(blob, `${safeName}_Full.${extension}`);
      const qcWarnCount = qcSummary?.warnings?.length || 0;
      showToast(`Đã xuất & kiểm định thành công file phim (.${extension})${qcWarnCount ? ` (${qcWarnCount} lưu ý QC)` : ""}!`, "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      setTimeout(() => wrap.classList.add("hidden"), 4000);
    }
  });

  document.getElementById("btn-download-srt").addEventListener("click", async () => {
    const proj = getActiveProject();
    const srtMode = getProjectSubtitleConfig(proj).srtMode || "bilingual";
    if ((srtMode === "bilingual" || srtMode === "en_only") && hasEffectiveApiKey()) {
      await ensureProjectEnglishSubtitles(proj, { force: false, silent: true });
    }
    const srt = buildSrtSubtitles(proj.shots || [], srtMode);
    if (!srt.trim()) {
      showToast("Chưa có cảnh nào có lời thoại để xuất file phụ đề .SRT.", "info");
      return;
    }
    const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
    triggerBlobDownload(blob, `${(proj.title || "Phim").replace(/\s+/g, "_")}.srt`);
  });

  document.getElementById("btn-download-zip").addEventListener("click", async () => {
    const proj = getActiveProject();
    const readyShots = (proj.shots || []).filter((s) => Boolean(s.videoUrl));
    if (!readyShots.length) {
      showToast("Hãy render ít nhất 1 cảnh video trước khi tải gói .ZIP.", "info");
      return;
    }

    const btn = document.getElementById("btn-download-zip");
    const orig = btn.textContent;
    btn.disabled = true;

    try {
      const entries = [];
      for (let i = 0; i < readyShots.length; i++) {
        btn.textContent = `Đang đóng gói cảnh ${i + 1}/${readyShots.length}...`;
        const resp = await fetch(proxyMediaUrl(readyShots[i].videoUrl), {
          headers: state.apiKey ? { "X-Kixa-Key": state.apiKey } : {},
        });
        if (!resp.ok) throw new Error(`Không tải được cảnh ${i + 1}`);
        const buf = new Uint8Array(await resp.arrayBuffer());
        const slug = (readyShots[i].title || `Shot_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32);
        entries.push({
          name: `${String(i + 1).padStart(2, "0")}_${slug}.mp4`,
          data: buf,
        });
      }

      const srt = buildSrtSubtitles(readyShots);
      if (srt.trim()) {
        entries.push({ name: "Phu_De_Phim.srt", data: srt });
      }
      entries.push({ name: "Du_An.kixafilm.json", data: JSON.stringify(proj, null, 2) });

      const zipBlob = createStoredZipBlob(entries);
      triggerBlobDownload(zipBlob, `${(proj.title || "Kixa_ShortFilm").replace(/\s+/g, "_")}_Pack.zip`);
      showToast("Đã tải trọn gói cảnh gốc chất lượng 100% + phụ đề .SRT!", "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  // Project JSON Export (with Mobile Native Web Share support!) & Import
  document.getElementById("btn-export-project-json").addEventListener("click", async () => {
    const proj = getActiveProject();
    const jsonStr = JSON.stringify(proj, null, 2);
    const filename = `${(proj.title || "kixa_film").replace(/\s+/g, "_")}.kixafilm.json`;
    const blob = new Blob([jsonStr], { type: "application/json" });
    const file = new File([blob], filename, { type: "application/json" });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          title: proj.title,
          text: `Dự án phim ngắn AI: ${proj.title}`,
          files: [file],
        });
        return;
      } catch {
        // Fallback to direct download if share sheet dismissed
      }
    }
    triggerBlobDownload(blob, filename);
  });

  document.getElementById("input-import-project").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = JSON.parse(text);
      if (!imported || !Array.isArray(imported.shots)) {
        throw new Error("Tệp không đúng định dạng dự án .kixafilm.json");
      }
      imported.id = uid("proj");
      state.projects.unshift(imported);
      state.activeProjectId = imported.id;
      scheduleSave(true);
      renderAll();
      showToast(`Đã nhập dự án "${imported.title}" thành công!`, "success");
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      e.target.value = "";
    }
  });
}

/* ======================== Bootstrap ======================== */

/* ===== PHIM NHIỀU TẬP ===== */
function buildEpisodeHint(series, ep) {
  const prev = series.episodes.find((e) => e.no === ep.no - 1);
  const isFinale = ep.no === series.episodes[series.episodes.length - 1].no;
  const cast = (series.cast || []).map((c) => `${c.name} (${c.role}; ${c.look})`).join("; ");
  return [
    `PHIM NHIỀU TẬP "${series.title}" — TẬP ${ep.no}/${series.episodes[series.episodes.length - 1].no}: "${ep.title}". Giữ đúng nhân vật, trang phục, giọng phim đã có.`,
    series.world ? `Thế giới: ${series.world}.` : "",
    cast ? `Dàn nhân vật cố định: ${cast}.` : "",
    series.seasonArc ? `Tuyến chính cả bộ: ${series.seasonArc}.` : "",
    prev ? `TẬP TRƯỚC: ${prev.recap || prev.synopsis} — Điểm treo cần nối tiếp ngay đầu tập này: ${prev.cliffhanger}.` : "",
    `HOOK MỞ TẬP (3 giây đầu): ${ep.hook || ""}`,
    `DIỄN BIẾN TẬP NÀY: ${ep.synopsis}`,
    ep.beats?.length ? `Các hồi: ${ep.beats.join(" | ")}` : "",
    ep.location ? `Bối cảnh chính (dùng đúng tên này, tái sử dụng): ${ep.location}.` : "",
    isFinale
      ? `ĐÂY LÀ TẬP CUỐI: giải quyết trọn vẹn mọi tuyến, kết thấm thía. Kết: ${ep.cliffhanger}`
      : `CUỐI TẬP PHẢI KẾT BẰNG ĐIỂM TREO: ${ep.cliffhanger} (cảnh cuối dừng đúng khoảnh khắc gây tò mò để người xem muốn xem tập sau).`,
  ].filter(Boolean).join("\n");
}

function renderSeriesPlan() {
  const view = document.getElementById("series-plan-view");
  if (!view) return;
  const proj = getActiveProject();
  const sr = proj?.series;
  if (!sr) { view.innerHTML = ""; return; }
  view.innerHTML = `
    <div class="series-ep-card"><h4>${escapeHtml(sr.title)}</h4>
      <p>${escapeHtml(sr.logline || "")}</p>
      <p><strong>Tuyến chính:</strong> ${escapeHtml(sr.seasonArc || "")}</p></div>
    ${sr.episodes.map((e) => `
      <div class="series-ep-card">
        <h4>Tập ${e.no}: ${escapeHtml(e.title)} ${e.status === "done" ? '<span class="ep-done">✓ đã dựng kịch bản</span>' : ""}</h4>
        <p>${escapeHtml(e.synopsis || "")}</p>
        <p><em>Điểm treo:</em> ${escapeHtml(e.cliffhanger || "")}</p>
        <button type="button" class="btn btn-ghost btn-xs js-make-episode" data-ep="${e.no}">Làm tập ${e.no}</button>
      </div>`).join("")}`;
}

async function generateSeriesPlan() {
  if (!hasEffectiveApiKey()) { openModal("modal-wallet"); return; }
  const proj = getActiveProject();
  const btn = document.getElementById("btn-series-plan");
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Biên kịch AI đang lên đề cương trọn bộ...";
  try {
    const seconds = Number(document.getElementById("series-seconds").value) || 90;
    const themeSel = document.getElementById("auto-emotion-theme");
    const res = await apiFetch("/api/ai/series-plan", {
      method: "POST",
      body: JSON.stringify({
        idea: document.getElementById("series-idea").value.trim(),
        genre: themeSel.options[themeSel.selectedIndex]?.text || "",
        episodes: Number(document.getElementById("series-episodes").value) || 6,
        episodeSeconds: seconds,
        mainCharacterHint: document.getElementById("auto-main-char-desc")?.value.trim() || "",
        llmModel: document.getElementById("ai-llm-model").value,
      }),
    });
    const p = res.plan;
    proj.series = {
      title: p.seriesTitle || "Bộ phim nhiều tập",
      logline: p.logline || "", world: p.world || "", seasonArc: p.seasonArc || "",
      cast: p.cast || [], seconds, currentEp: 0,
      episodes: (p.episodes || []).map((e, i) => ({ ...e, no: Number(e.no) || i + 1, status: "idle" })),
    };
    scheduleSave(true);
    switchCreatorMode("series");
    renderSeriesPlan();
    showToast(`Đã lên đề cương ${proj.series.episodes.length} tập!`, "success");
  } catch (err) {
    showToast(err.message || "Lỗi lên đề cương", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}

function pacingForSeconds(sec) {
  return sec <= 60 ? "60s_cn_seamless" : sec >= 120 ? "120s_cn_seamless" : "90s_cn_seamless";
}

async function startEpisode(no) {
  let proj = getActiveProject();
  const series = proj.series;
  if (!series) return;
  const ep = series.episodes.find((e) => e.no === no);
  if (!ep) return;
  const hasWork = proj.shots.some((s) => s.videoUrl || s.actionPrompt);
  if (hasWork && proj.series.currentEp !== no) {
    // mỗi tập là 1 dự án riêng, kế thừa nhân vật + bối cảnh + ảnh
    const np = createBlankProject(state.projects.length + 1);
    np.aspectRatio = proj.aspectRatio;
    np.visualStyle = proj.visualStyle;
    np.characters = JSON.parse(JSON.stringify(proj.characters || []));
    np.locations = JSON.parse(JSON.stringify(proj.locations || []));
    np.shots = [];
    np.series = JSON.parse(JSON.stringify(series));
    state.projects.unshift(np);
    state.activeProjectId = np.id;
    proj = np;
  }
  proj.series.currentEp = no;
  proj.pendingEpisodeHint = buildEpisodeHint(proj.series, ep);
  document.getElementById("auto-pacing-plan").value = pacingForSeconds(proj.series.seconds || 90);
  scheduleSave(true);
  renderAll();
  switchTab("script");
  showToast(`Đang dựng kịch bản Tập ${no}...`, "info");
  await runAutoEmotionalFilm();
  // đồng bộ trạng thái tập về mọi dự án cùng bộ
  state.projects.forEach((pr) => {
    if (pr.series && pr.series.title === proj.series.title) {
      pr.series.episodes = JSON.parse(JSON.stringify(proj.series.episodes));
    }
  });
  scheduleSave(true);
  renderSeriesPlan();
}

async function makeNextEpisode() {
  if (!hasEffectiveApiKey()) { openModal("modal-wallet"); return; }
  const proj = getActiveProject();
  if (!proj.shots.some((s) => s.actionPrompt)) { showToast("Hãy dựng xong tập hiện tại trước.", "info"); return; }
  if (proj.series) {
    const next = proj.series.episodes.find((e) => e.no === (proj.series.currentEp || 0) + 1);
    if (next) { await startEpisode(next.no); return; }
    showToast("Đã hết tập trong đề cương. Hãy lên đề cương mới.", "info");
    return;
  }
  // Phim lẻ -> tạo đề cương tiếp nối từ tập hiện có
  const btn = document.getElementById("btn-next-episode");
  const prevTxt = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Biên kịch AI đang nghĩ tập tiếp theo...";
  try {
    const seconds = Number(document.getElementById("series-seconds").value) || 90;
    const recap = `Tập 1 "${proj.title}": ${proj.logline}\nNhân vật: ${(proj.characters || []).map((c) => `${c.name} (${c.appearance})`).join("; ")}\nBối cảnh: ${(proj.locations || []).map((l) => l.name).join(", ")}\nDiễn biến: ${proj.shots.map((s) => s.title + (s.dialogue ? ` — "${s.dialogue}"` : "")).join(" | ")}\nCảnh cuối: ${proj.shots[proj.shots.length - 1]?.actionPrompt || ""}`;
    const res = await apiFetch("/api/ai/series-plan", {
      method: "POST",
      body: JSON.stringify({
        idea: "Viết các tập TIẾP THEO cho phim đã có, phải nối thẳng từ kết thúc tập 1, nâng xung đột và mở rộng bí mật.",
        episodes: 4, startNo: 2, episodeSeconds: seconds, recap,
        llmModel: document.getElementById("ai-llm-model").value,
      }),
    });
    const p = res.plan;
    const ep1 = { no: 1, title: proj.title, synopsis: proj.logline, recap: `${proj.title}: ${proj.logline}`, cliffhanger: proj.moralMessage || proj.shots[proj.shots.length - 1]?.title || "", status: "done" };
    proj.series = {
      title: p.seriesTitle || proj.title, logline: p.logline || proj.logline, world: p.world || "", seasonArc: p.seasonArc || "",
      cast: p.cast || [], seconds, currentEp: 1,
      episodes: [ep1, ...(p.episodes || []).map((e, i) => ({ ...e, no: Number(e.no) || i + 2, status: "idle" }))],
    };
    scheduleSave(true);
    await startEpisode(2);
  } catch (err) {
    showToast(err.message || "Lỗi tạo tập tiếp theo", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = prevTxt;
  }
}


/* ===== CHẾ ĐỘ SÁNG TẠO & XƯỞNG QUẢNG CÁO SẢN PHẨM HIGHLIGHT CỦ NGHỆ ===== */
function switchCreatorMode(mode) {
  state.creatorMode = mode || "short_film";
  renderCreatorModeBar();
}

function renderCreatorModeBar() {
  const mode = state.creatorMode || "short_film";
  document.querySelectorAll(".js-creator-mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });
  const shortPanel = document.querySelector(".auto-composer-panel");
  const prodPanel = document.getElementById("product-ad-panel");
  const seriesPanel = document.getElementById("series-panel");
  const dpPanel = document.getElementById("direct-prompt-panel");
  shortPanel?.classList.toggle("hidden", mode !== "short_film");
  prodPanel?.classList.toggle("hidden", mode !== "product_ad");
  seriesPanel?.classList.toggle("hidden", mode !== "series");
  dpPanel?.classList.toggle("hidden", mode !== "direct_prompt");
  if (mode === "direct_prompt") {
    populateDirectPromptCatalog();
  }
}

function renderProductUploadBar() {
  const imgEl = document.getElementById("product-preview-img");
  const placeholderEl = document.getElementById("product-placeholder-text");
  const clearBtn = document.getElementById("btn-clear-product");
  const statusEl = document.getElementById("product-status-note");
  if (!imgEl || !placeholderEl || !clearBtn || !statusEl) return;

  if (state.productImageUrl) {
    imgEl.src = state.productThumb || proxyMediaUrl(state.productImageUrl);
    imgEl.onerror = () => {
      if (imgEl.src !== state.productImageUrl && state.productImageUrl.startsWith("http")) {
        imgEl.src = state.productImageUrl;
      }
    };
    imgEl.classList.remove("hidden");
    placeholderEl.classList.add("hidden");
    clearBtn.classList.remove("hidden");
    statusEl.textContent = "Đã khoá mẫu Sản phẩm gốc (@Image1) · Sẵn sàng dựng TVC Highlight củ nghệ!";
    statusEl.style.color = "var(--accent-gold)";
  } else {
    imgEl.removeAttribute("src");
    imgEl.classList.add("hidden");
    placeholderEl.classList.remove("hidden");
    clearBtn.classList.add("hidden");
    statusEl.textContent = "Bấm để chụp ảnh sản phẩm trực tiếp hoặc chọn ảnh từ thư viện";
    statusEl.style.color = "";
  }
}

async function runProductCommercial() {
  if (!hasEffectiveApiKey()) {
    openModal("modal-wallet");
    showToast("Hãy nhập KIXA API Key trước để dựng video quảng cáo sản phẩm.", "info");
    return;
  }
  if (!state.productImageUrl) {
    document.getElementById("input-product-file")?.click();
    showToast("Hãy chụp hoặc chọn 1 ảnh sản phẩm trước để AI khoá đúng mẫu sản phẩm!", "info");
    return;
  }

  const btn = document.getElementById("btn-create-product-ad");
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Đạo diễn TVC đang phân tích sản phẩm & thiết kế góc quay Highlight 4K...";

  try {
    const concept = document.getElementById("product-ad-concept").value;
    const pacingPlan = document.getElementById("product-ad-pacing").value;
    const audioMode = document.getElementById("product-ad-audio").value;
    const bgmPreset = document.getElementById("product-ad-bgm").value;
    const aspectRatio = document.getElementById("product-ad-aspect").value || "9:16";
    const stageMode = document.getElementById("product-ad-stage").value || "product_plus_stage";
    const productName = document.getElementById("product-name-input").value.trim();
    const productHighlights = document.getElementById("product-usp-input").value.trim();

    const res = await apiFetch("/api/ai/product-commercial", {
      method: "POST",
      body: JSON.stringify({
        concept,
        pacingPlan,
        productName,
        productHighlights,
        productImageUrl: state.productImageUrl,
        audioMode,
        bgmPreset,
        aspectRatio,
        llmModel: document.getElementById("ai-llm-model").value,
      }),
    });

    const bd = res.breakdown;
    const defaultShotDur = Number(res.shotDuration) || 8;

    // Create a dedicated fresh TVC project if current project already has rendered videos, else reuse active blank project
    let proj = getActiveProject();
    if (proj.shots && proj.shots.some((sh) => Boolean(sh.videoUrl))) {
      proj = createBlankProject(state.projects.length + 1);
      state.projects.unshift(proj);
      state.activeProjectId = proj.id;
    }

    proj.projectKind = "product_ad";
    state.initializedCollapseProjectIds.delete(proj.id);
    state.expandedShotIds.clear();
    proj.title = bd.title || (productName ? `TVC Highlight · ${productName}` : "TVC Quảng Cáo Sản Phẩm");
    proj.aspectRatio = aspectRatio;
    proj.visualStyle = res.visualStyle || DEFAULT_4K_VISUAL_STYLE;
    proj.logline = bd.logline || "";
    proj.emotionalHook = bd.emotionalHook || "";
    proj.moralMessage = bd.moralMessage || "";
    proj.bgmPreset = audioMode === "bgm_only" ? "bgm_only_no_voice" : bgmPreset;
    proj.bgmTheme = res.bgmTheme || bd.bgmTheme || "";
    proj.sceneContinuityAnchor = bd.sceneContinuityAnchor || "";
    proj.cnPromptMode = true;

    const presetEl = document.getElementById("global-preset-select");
    if (presetEl) presetEl.value = "muse_70d";

    const rawProd = (bd.characters || [])[0] || {};
    const productHero = {
      id: uid("char"),
      tag: "char_1",
      isProduct: true,
      name: rawProd.name || productName || "Sản phẩm chính",
      role: rawProd.role || "Sản phẩm chính (Khoá 100% mẫu gốc @Image1)",
      appearance: rawProd.appearance || productHighlights || "Giữ nguyên 100% thiết kế, logo và chất liệu sản phẩm gốc",
      imagePrompt: rawProd.imagePrompt || "",
      imageUrl: state.productImageUrl,
      status: "ready",
    };
    proj.characters = [productHero];

    proj.locations = (bd.locations || []).slice(0, 1).map((l, i) => ({
      id: uid("loc"),
      tag: l.tag || `loc_${i + 1}`,
      name: l.name || "Sân khấu Studio Highlight",
      atmosphere: l.atmosphere || "",
      imagePrompt: l.imagePrompt || l.atmosphere || "",
      imageUrl: "",
      status: "idle",
    }));

    const defaultLocTag = proj.locations[0]?.tag || "";
    proj.shots = (bd.shots || []).map((sh, i) => ({
      id: uid("shot"),
      emotionalBeat: sh.emotionalBeat || `Highlight ${i + 1}`,
      title: sh.title || `Cảnh Highlight ${i + 1}`,
      workflowMode: "multi_ref",
      modelId: pickRecommendedModelId("multi_ref", "muse_70d", state.models),
      camera: sh.camera || "Macro Master Prime 50mm T2.8 — Orbit xoay vòng cung êm ái + tia sáng rim-light lướt mượt",
      duration: Number(sh.duration) || defaultShotDur,
      quality: "720p",
      enableAudio: true,
      characterTags: ["char_1"],
      locationTag: sh.locationTag || defaultLocTag,
      startFrameUrl: "",
      endFrameUrl: "",
      extendVideoUrl: "",
      audioUrl: "",
      actionPrompt: sh.actionPrompt || "",
      cnCinemaTag: sh.cnCinemaTag || "",
      dialogue: audioMode === "bgm_only" ? "" : (sh.dialogue || ""),
      dialogueEn: audioMode === "bgm_only" ? "" : (sh.dialogueEn || ""),
      soundCue: sh.soundCue || proj.bgmTheme || "",
      estimatedCost: null,
      generationId: null,
      generationCode: null,
      status: "idle",
      progress: 0,
      videoUrl: "",
      errorMsg: "",
    }));

    scheduleSave(true);
    renderAll();
    refreshWalletBalance(true);

    // Optionally draw the 8K empty studio stage plate (@Image2) so every highlight cut shares the exact same luxury stage
    if (stageMode === "product_plus_stage" && proj.locations.length > 0) {
      const stageLoc = proj.locations[0];
      stageLoc.status = "rendering";
      renderBibleTab();
      btn.textContent = "Đang dựng Sân khấu Studio 8K đặt sản phẩm (160 đ)...";
      try {
        stageLoc.imageUrl = await generateMuseImage({
          prompt: buildCrispLocationImagePrompt(proj, stageLoc),
          aspectRatio: proj.aspectRatio,
        });
        stageLoc.status = "ready";
      } catch {
        stageLoc.status = "idle";
      }
      scheduleSave(true);
      renderAll();
      refreshWalletBalance(true);
    }

    if (state.autoEnhanceStoryboard) {
      autoEnhanceAllStoryboardPrompts(proj, { force: true, notify: false });
    }
    switchTab("storyboard");
    showToast(
      `Đã dựng xong TVC "${proj.title}" (${proj.shots.length} cảnh Highlight)! Bấm "Render Nối Liền Mạch" để xuất video ngay.`,
      "success"
    );
  } catch (err) {
    showToast(err.message || "Lỗi tạo kịch bản quảng cáo sản phẩm", "error");
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
}


/* ===== TỰ ĐỘNG KÍCH HOẠT AI TRAU CHUỐT PROMPT ĐỈNH CAO CHO STORYBOARD ===== */
function updateAutoEnhanceHeaderStatus(proj) {
  const el = document.getElementById("auto-enhance-status-text");
  const btn = document.getElementById("btn-enhance-all-shots");
  if (!el || !proj) return;
  const shots = proj.shots || [];
  if (!shots.length) {
    el.textContent = "Chưa có cảnh nào";
    return;
  }
  const running = shots.filter((x) => x._enhancing).length;
  const done = shots.filter((x) => x.promptEnhanced).length;
  if (running > 0) {
    el.textContent = `AI đang trau chuốt Prompt đỉnh cao: xong ${done}/${shots.length} cảnh...`;
    el.style.color = "var(--accent-gold)";
    if (btn) {
      btn.disabled = true;
      btn.textContent = `Đang trau chuốt (${done}/${shots.length})...`;
    }
  } else {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "AI Trau Chuốt Lại Toàn Bộ Cảnh";
    }
    if (done === shots.length) {
      el.textContent = `✓ Đã tự động AI trau chuốt Đỉnh Cao ${done}/${shots.length} cảnh`;
      el.style.color = "#7ddc9a";
    } else {
      el.textContent = state.autoEnhanceStoryboard
        ? `Tự động trau chuốt đang BẬT (${done}/${shots.length} cảnh đã trau chuốt)`
        : `Tự động trau chuốt đang TẮT (${done}/${shots.length} cảnh đã trau chuốt)`;
      el.style.color = "";
    }
  }
}

function syncShotCardPolishDom(shot) {
  const card = document.querySelector(`[data-shot-id="${shot.id}"]`);
  if (!card) return;
  const badge = card.querySelector(".js-polish-badge");
  const btn = card.querySelector(".js-ai-enhance-shot");
  const ta = card.querySelector('textarea[data-field="actionPrompt"]');
  if (badge) {
    badge.className = `prompt-polish-badge js-polish-badge ${
      shot._enhancing ? "polishing" : shot.promptEnhanced ? "polished" : ""
    }`;
    badge.textContent = shot._enhancing
      ? "AI đang trau chuốt..."
      : shot.promptEnhanced
      ? "✓ Đã trau chuốt Đỉnh Cao"
      : "Bản thảo gốc";
  }
  if (btn) {
    btn.disabled = Boolean(shot._enhancing);
    btn.textContent = shot._enhancing ? "Đang viết..." : "AI Trau chuốt lại";
  }
  if (ta && !shot._enhancing && document.activeElement !== ta) {
    ta.value = shot.actionPrompt || "";
  }
}

async function enhanceSingleShotPrompt(shot, proj, { force = false, silent = false } = {}) {
  if (!shot || !proj || !hasEffectiveApiKey()) return;
  if (shot._enhancePromise) {
    return await shot._enhancePromise;
  }
  if (!force && shot.promptEnhanced) return;
  const baseText = (shot.actionPrompt || shot.title || "").trim();
  if (!baseText) return;

  shot._enhancing = true;
  syncShotCardPolishDom(shot);
  updateAutoEnhanceHeaderStatus(proj);

  shot._enhancePromise = (async () => {
    try {
      const shots = proj.shots || [];
      const idx = shots.findIndex((x) => x.id === shot.id);
      const prevShot = idx > 0 ? shots[idx - 1] : null;
      const nextShot = idx >= 0 && idx < shots.length - 1 ? shots[idx + 1] : null;

      const activeChars = (proj.characters || []).filter((c) => (shot.characterTags || []).includes(c.tag));
      const characterDetails = activeChars
        .map((c) => `${c.name} (${c.role || "chủ thể"}: ${c.appearance || ""})`)
        .join("; ");
      const loc = (proj.locations || []).find((l) => l.tag === shot.locationTag) || proj.locations?.[0];
      const locationInfo = loc ? `${loc.name}${loc.atmosphere ? ` — ${loc.atmosphere}` : ""}` : "";

      const refs = collectShotReferenceAssets(shot, proj);
      const mentionTokens = refs.map((r, i) => ({
        token: `@Image${i + 1}`,
        label: r.label,
      }));

      const llmModel = document.getElementById("ai-llm-model")?.value || "deepseek/deepseek-v4.1-flash-1214";
      const res = await apiFetch("/api/ai/enhance-prompt", {
        method: "POST",
        body: JSON.stringify({
          prompt: baseText,
          title: shot.title || "",
          emotionalBeat: shot.emotionalBeat || "",
          shotNumber: idx >= 0 ? idx + 1 : 1,
          totalShots: shots.length || 1,
          duration: Number(shot.duration) || 10,
          camera: shot.camera || "",
          dialogue: shot.dialogue || "",
          soundCue: shot.soundCue || proj.bgmTheme || "",
          visualStyle: proj.visualStyle || "",
          projectTitle: proj.title || "",
          projectLogline: proj.logline || "",
          projectKind: proj.projectKind || "short_film",
          characterDetails,
          locationInfo,
          sceneContinuityAnchor: proj.sceneContinuityAnchor || "",
          prevShotCamera: prevShot?.camera || "",
          prevShotSummary: prevShot
            ? `${prevShot.title || ""}: ${(prevShot.bridgeToNext || prevShot.actionPrompt || "").slice(0, 220)}`
            : "",
          nextShotSummary: nextShot
            ? `${nextShot.title || ""}: ${(nextShot.openingState || nextShot.actionPrompt || "").slice(0, 220)}`
            : "",
          mentionTokens,
          llmModel,
        }),
      });

      if (res?.prompt) {
        shot.actionPrompt = res.prompt;
        shot.promptEnhanced = true;
        shot.promptUserEdited = false;
        scheduleSave(false);
        if (!silent) {
          showToast(`Đã trau chuốt Prompt Đỉnh Cao cho cảnh "${shot.title || idx + 1}"!`, "success");
        }
      }
    } catch (err) {
      if (!silent) showToast(err.message || "Lỗi AI trau chuốt Prompt", "error");
    } finally {
      shot._enhancing = false;
      shot._enhancePromise = null;
      syncShotCardPolishDom(shot);
      updateAutoEnhanceHeaderStatus(proj);
    }
  })();

  return await shot._enhancePromise;
}

async function autoEnhanceAllStoryboardPrompts(proj, { force = false, notify = false } = {}) {
  if (!proj || !hasEffectiveApiKey()) return;
  const targets = (proj.shots || []).filter(
    (sh) => (force || (!sh.promptEnhanced && !sh.promptUserEdited)) && !sh._enhancing && (sh.actionPrompt || sh.title)
  );
  if (!targets.length) {
    updateAutoEnhanceHeaderStatus(proj);
    if (notify && force) showToast("Tất cả các cảnh đều đã được AI trau chuốt!", "info");
    return;
  }

  updateAutoEnhanceHeaderStatus(proj);
  const queue = [...targets];
  const concurrency = Math.min(3, queue.length);
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (queue.length > 0) {
        const nextShot = queue.shift();
        if (nextShot) {
          await enhanceSingleShotPrompt(nextShot, proj, { force, silent: true });
        }
      }
    })
  );
  scheduleSave(true);
  updateAutoEnhanceHeaderStatus(proj);
  if (notify) {
    showToast(`Đã tự động AI trau chuốt Prompt cuốn hút cho toàn bộ ${targets.length} cảnh!`, "success");
  }
}


/* ===== V15: MẪU NPC PHỤ, BỐI CẢNH NỐI TIẾP, PHỤ ĐỀ SONG NGỮ & PHÒNG TEST PROMPT MỌI MODEL ===== */
const NPC_TEMPLATES = {
  landlady: {
    name: "Bà chủ trọ",
    role: "Nhân vật phụ (NPC) · Bà chủ nhà nghiêm khắc",
    appearance: "Phụ nữ Việt Nam 55 tuổi, tóc đen điểm bạc búi gọn sau gáy, mặc áo sơ mi hoa nâu sẫm bình dân, nét mặt sắc sảo đời thường",
  },
  tea_vendor: {
    name: "Cô bán trà đá",
    role: "Nhân vật phụ (NPC) · Chủ quán nước đầu ngõ",
    appearance: "Phụ nữ Việt Nam 48 tuổi phúc hậu, mặc áo bà ba / áo thun giản dị khoác tạp dề caro, nụ cười thân thiện",
  },
  best_friend: {
    name: "Nam (Bạn thân)",
    role: "Nhân vật phụ (NPC) · Bạn đồng hành",
    appearance: "Thanh niên Việt Nam 24 tuổi năng động, tóc ngắn gọn gàng, mặc áo thun xám phối sơ mi khoác ngoài",
  },
  rich_villain: {
    name: "Thiếu gia Khải",
    role: "Nhân vật phụ (NPC) · Kẻ kiêu ngạo đối đầu",
    appearance: "Nam thanh niên 27 tuổi bảnh bao kiêu kỳ, mặc vest đen sang trọng đeo đồng hồ kim loại sáng, ánh mắt sắc lạnh",
  },
  elder_parent: {
    name: "Người Cha quê",
    role: "Nhân vật phụ (NPC) · Người thân tần tảo",
    appearance: "Người đàn ông Việt Nam 60 tuổi khắc khổ hiền từ, da rám nắng, mặc áo sơ mi nâu bạc màu giản dị",
  },
  ceo_mentor: {
    name: "Chủ tịch Lâm",
    role: "Nhân vật phụ (NPC) · Quý nhân / Tổng tài",
    appearance: "Quý ông 45 tuổi phong thái điềm đạm quyền lực, tóc chải gọn, mặc áo măng tô / suit xám than lịch lãm",
  },
};

const LOCATION_TEMPLATES = {
  alley_corridor: {
    name: "Hành lang & Con ngõ trước cửa",
    atmosphere: "Con ngõ nhỏ Việt Nam sạch sẽ sáng rõ nối ngay phía ngoài cánh cửa gỗ (cánh cửa nằm cố định bên trái sau lưng khi nhân vật bước từ trái sang phải), tường gạch vàng nhạt, ánh sáng ban ngày cân bằng EV0, giữ trục máy ngang ổn định",
  },
  street_tea_stall: {
    name: "Quán trà đá vỉa hè đầu ngõ",
    atmosphere: "Quán trà đá bình dân dưới gốc cây đầu ngõ: bàn nhựa thấp ở trung tâm, ghế nhựa xanh đặt cố định hai bên trái-phải, phích nước, lọ kẹo lạc và chiếc điếu cày tre dựng cạnh chân bàn phải; ánh sáng tự nhiên sáng rõ đồng đều EV0",
  },
  boarding_room: {
    name: "Phòng trọ bình dân",
    atmosphere: "Căn phòng trọ nhỏ gọn gàng: cửa gỗ ra vào nằm CỐ ĐỊNH ở mép PHẢI khung hình, cửa sổ rèm sáng ở giữa hậu cảnh, bàn nhỏ đặt ấm siêu tốc và quạt cây ở góc trái; phơi sáng cân bằng EV0 rõ nét",
  },
  modern_office: {
    name: "Văn phòng công ty hiện đại",
    atmosphere: "Không gian văn phòng kính hiện đại 4K: bàn làm việc dài theo trục trái-phải, cửa kính phía phải, đèn trần ánh sáng trắng trung tính 5200K phơi sáng hằng định EV0 sắc nét",
  },
  city_walkway: {
    name: "Vỉa hè hàng cây thành phố",
    atmosphere: "Vỉa hè lát đá rộng rãi dưới hàng cây xanh chạy dọc từ trái sang phải khung hình, kiến trúc phố xá hậu cảnh sắc nét T2.8, ánh sáng ban ngày cân bằng trong trẻo EV0",
  },
};

function updateLiveCinemaSubtitleOverlay() {
  const overlay = document.getElementById("cinema-subtitle-overlay");
  const player = document.getElementById("cinema-player");
  if (!overlay || !player) return;
  const proj = getActiveProject();
  const subMode = getProjectSubtitleConfig(proj).playerMode;
  if (!subMode || subMode === "none") {
    overlay.innerHTML = "";
    return;
  }
  const readyShots = (proj.shots || []).filter((s) => Boolean(s.videoUrl));
  const currentShot = readyShots[state.cinemaCurrentIndex];
  if (!currentShot || (!currentShot.dialogue && !currentShot.dialogueEn)) {
    overlay.innerHTML = "";
    return;
  }
  const dur = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : Number(currentShot.duration) || 6;
  const cue = getActiveSubtitleCue(currentShot, player.currentTime || 0, dur);
  if (!cue) {
    overlay.innerHTML = "";
    return;
  }
  const parts = [];
  if (subMode !== "en_only" && cue.vi) {
    const label = cue.speaker ? `${cue.speaker}: ` : "";
    parts.push(`<div class="cinema-sub-vi">${escapeHtml(label + cue.vi)}</div>`);
  }
  if ((subMode === "bilingual" || subMode === "en_only") && cue.en) {
    parts.push(`<div class="cinema-sub-en">${escapeHtml(cue.en)}</div>`);
  }
  overlay.innerHTML = parts.join("");
}

async function ensureProjectEnglishSubtitles(proj, { force = false, silent = false } = {}) {
  if (!proj || !hasEffectiveApiKey()) return;
  const targets = (proj.shots || []).filter(
    (sh) => sh.dialogue && sh.dialogue.trim() && (force || !sh.dialogueEn || !sh.dialogueEn.trim())
  );
  if (!targets.length) {
    if (!silent) showToast("Tất cả các cảnh có thoại đều đã có phụ đề Tiếng Anh!", "info");
    return;
  }
  if (!silent) showToast(`Đang dịch phụ đề Song ngữ Việt – Anh cho ${targets.length} cảnh...`, "info");
  try {
    const res = await apiFetch("/api/ai/translate-subtitles", {
      method: "POST",
      body: JSON.stringify({
        items: targets.map((sh) => ({ id: sh.id, dialogue: sh.dialogue })),
        llmModel: document.getElementById("ai-llm-model")?.value || "z-ai/glm-5.3-flash",
      }),
    });
    const map = res?.translations || {};
    let updated = 0;
    for (const sh of targets) {
      if (map[sh.id]) {
        sh.dialogueEn = String(map[sh.id]).trim();
        updated += 1;
      }
    }
    if (updated > 0) {
      scheduleSave(true);
      renderStoryboard();
      updateLiveCinemaSubtitleOverlay();
      if (!silent) showToast(`Đã tạo phụ đề Song ngữ Việt – Anh cho ${updated} cảnh!`, "success");
    }
  } catch (err) {
    if (!silent) showToast(err.message || "Lỗi dịch phụ đề tiếng Anh", "error");
  }
}

/* ===== PHÒNG TEST DÁN PROMPT ĐẦY ĐỦ & CHỌN MỌI MODEL / MÁY CHỦ KIXA ===== */
function getVideoModelsOnly() {
  return (state.models || []).filter((m) => !analyzeModelCapabilities(m).isImage && m.output !== "text");
}

function populateDirectPromptCatalog() {
  const famSel = document.getElementById("dp-family-select");
  const chipsEl = document.getElementById("dp-quick-family-chips");
  if (!famSel) return;

  const videoModels = getVideoModelsOnly();
  if (!videoModels.length) return;

  const prevFam = famSel.value;
  const byFamily = new Map();
  for (const m of videoModels) {
    const fKey = m.family || "other";
    if (!byFamily.has(fKey)) {
      const famMeta = (state.families || []).find((f) => f.id === fKey);
      byFamily.set(fKey, {
        id: fKey,
        name: famMeta?.name || fKey.toUpperCase(),
        count: 0,
        minPrice: Infinity,
      });
    }
    const entry = byFamily.get(fKey);
    entry.count += 1;
    if (Number(m.price_from) > 0 && Number(m.price_from) < entry.minPrice) {
      entry.minPrice = Number(m.price_from);
    }
  }

  const priorityOrder = ["muse", "seedance", "kling", "wan", "minimax", "vidu", "veo", "sora", "runway", "pixverse"];
  const famList = Array.from(byFamily.values()).sort((a, b) => {
    const ia = priorityOrder.indexOf(a.id.toLowerCase());
    const ib = priorityOrder.indexOf(b.id.toLowerCase());
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return b.count - a.count;
  });

  famSel.innerHTML =
    `<option value="">Tất cả dòng Model Video (${videoModels.length} máy chủ)</option>` +
    famList
      .map(
        (f) =>
          `<option value="${escapeAttr(f.id)}">${escapeHtml(f.name)} — ${f.count} máy chủ · giá từ ${formatVnd(
            Number.isFinite(f.minPrice) ? f.minPrice : 0
          )}</option>`
      )
      .join("");

  if (prevFam && Array.from(famSel.options).some((o) => o.value === prevFam)) {
    famSel.value = prevFam;
  }

  if (chipsEl) {
    chipsEl.innerHTML =
      `<button type="button" class="dp-family-chip ${!famSel.value ? "active" : ""}" data-fam="">Tất cả (${videoModels.length})</button>` +
      famList
        .slice(0, 9)
        .map(
          (f) =>
            `<button type="button" class="dp-family-chip ${famSel.value === f.id ? "active" : ""}" data-fam="${escapeAttr(
              f.id
            )}">${escapeHtml(f.name)} (từ ${formatVnd(Number.isFinite(f.minPrice) ? f.minPrice : 0)})</button>`
        )
        .join("");
  }

  refreshDirectPromptServerList();
}

function refreshDirectPromptServerList() {
  const fam = document.getElementById("dp-family-select")?.value || "";
  const sortMode = document.getElementById("dp-sort-select")?.value || "price_asc";
  const q = (document.getElementById("dp-search-input")?.value || "").toLowerCase().trim();
  const modelSel = document.getElementById("dp-model-select");
  if (!modelSel) return;

  const prevModel = modelSel.value || "muse-video-2-sv1";
  const dur = Number(document.getElementById("dp-duration")?.value) || 5;
  const qual = document.getElementById("dp-quality")?.value || "720p";
  const dummyShot = { duration: dur, quality: qual, workflowMode: state.dpRefImageUrl ? "multi_ref" : "t2v" };

  let list = getVideoModelsOnly().filter((m) => {
    if (fam && m.family !== fam) return false;
    if (q) {
      const hay = `${m.id} ${m.name || ""} ${m.label || ""} ${(m.tags || []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list.sort((a, b) => {
    if (sortMode === "name_asc") return String(a.id).localeCompare(String(b.id));
    const pa = estimateLocalShotCost(dummyShot, a) || Number(a.price_from) || 999999;
    const pb = estimateLocalShotCost(dummyShot, b) || Number(b.price_from) || 999999;
    return pa - pb;
  });

  if (!list.length) {
    modelSel.innerHTML = `<option value="">Không có máy chủ khớp từ khoá tìm kiếm</option>`;
    updateDirectPromptLivePrice();
    return;
  }

  modelSel.innerHTML = list
    .map((m) => {
      const cap = analyzeModelCapabilities(m);
      const est = estimateLocalShotCost(dummyShot, m) || m.price_from || 0;
      const tags = [];
      if (cap.hasNativeAudio) tags.push("Có tiếng");
      if (cap.supportsMultiRef) tags.push("Đa ảnh");
      else if (cap.supportsI2V) tags.push("I2V");
      return `<option value="${escapeAttr(m.id)}">${escapeHtml(m.name || m.id)} [${escapeHtml(
        m.id
      )}] — ~${formatVnd(est)} (gốc từ ${formatVnd(m.price_from)})${tags.length ? " · " + tags.join("/") : ""}</option>`;
    })
    .join("");

  if (Array.from(modelSel.options).some((o) => o.value === prevModel)) {
    modelSel.value = prevModel;
  }
  updateDirectPromptLivePrice();
}

function splitPastedPromptIntoBlocks(rawText, parseMode) {
  const cleaned = String(rawText || "").trim();
  if (!cleaned) return [];
  if (parseMode === "single_shot") return [cleaned];

  // Try explicit "Cảnh 1...", "Shot 1...", "Scene 1...", "Phân cảnh 1..." markers first
  const markerRe = /(?:^|\n)\s*(?:#*\s*(?:Cảnh|Phân cảnh|Shot|Scene)\s*\d+\s*[:.\-–—]?)/gi;
  const matches = [...cleaned.matchAll(markerRe)];
  if (matches.length >= 2) {
    const blocks = [];
    for (let i = 0; i < matches.length; i++) {
      const start = matches[i].index;
      const end = i + 1 < matches.length ? matches[i + 1].index : cleaned.length;
      const chunk = cleaned.slice(start, end).trim();
      if (chunk) blocks.push(chunk);
    }
    return blocks;
  }

  // Otherwise split by blank lines or "---"
  return cleaned
    .split(/\n\s*(?:---+|\n)\s*/)
    .map((b) => b.trim())
    .filter(Boolean);
}

function updateDirectPromptLivePrice() {
  const box = document.getElementById("dp-live-price-box");
  if (!box) return;
  const modelId = document.getElementById("dp-model-select")?.value;
  const m = (state.models || []).find((x) => x.id === modelId);
  if (!m) {
    box.textContent = "Chưa chọn máy chủ";
    return;
  }
  const dur = Number(document.getElementById("dp-duration")?.value) || 5;
  const qual = document.getElementById("dp-quality")?.value || "720p";
  const parseMode = document.getElementById("dp-parse-mode")?.value || "single_shot";
  const rawText = document.getElementById("dp-raw-prompt")?.value || "";
  const blocks = parseMode === "split_blocks" ? splitPastedPromptIntoBlocks(rawText, "split_blocks") : [rawText];
  const count = Math.max(1, blocks.length);
  const perShot = estimateLocalShotCost({ duration: dur, quality: qual }, m) || m.price_from || 0;
  box.textContent =
    count > 1
      ? `${m.id} · ${count} cảnh × ~${formatVnd(perShot)} = Tổng ~${formatVnd(perShot * count)}`
      : `${m.id} (${dur}s · ${qual}) · Dự kiến ~${formatVnd(perShot)}`;
}

async function buildProjectFromDirectPrompt({ autoRenderNow = false } = {}) {
  const rawText = (document.getElementById("dp-raw-prompt")?.value || "").trim();
  if (!rawText) {
    document.getElementById("dp-raw-prompt")?.focus();
    showToast("Hãy dán Prompt hoặc Kịch bản vào ô trước!", "info");
    return;
  }
  const modelId = document.getElementById("dp-model-select")?.value || "muse-video-2-sv1";
  const modelObj = (state.models || []).find((x) => x.id === modelId);
  const dur = Number(document.getElementById("dp-duration")?.value) || 5;
  const aspect = document.getElementById("dp-aspect")?.value || "9:16";
  const qual = document.getElementById("dp-quality")?.value || "720p";
  const parseMode = document.getElementById("dp-parse-mode")?.value || "single_shot";
  const keepRaw = document.getElementById("chk-dp-keep-raw")?.checked !== false;

  if ((autoRenderNow || parseMode === "ai_breakdown") && !hasEffectiveApiKey()) {
    openModal("modal-wallet");
    showToast("Hãy nhập KIXA API Key trước để chạy.", "info");
    return;
  }

  // If user chose AI breakdown on pasted ChatGPT script, delegate to /api/ai/script-breakdown and assign selected modelId!
  if (parseMode === "ai_breakdown") {
    const btn = document.getElementById(autoRenderNow ? "btn-dp-render-now" : "btn-dp-to-storyboard");
    const prevTxt = btn.textContent;
    btn.disabled = true;
    btn.textContent = "AI đang chia cảnh từ kịch bản bạn dán...";
    try {
      const res = await apiFetch("/api/ai/script-breakdown", {
        method: "POST",
        body: JSON.stringify({
          idea: rawText,
          shotCount: Math.min(16, Math.max(3, Math.round(60 / dur))),
          aspectRatio: aspect,
          visualStyle: DEFAULT_4K_VISUAL_STYLE,
          defaultDuration: dur,
          llmModel: document.getElementById("ai-llm-model")?.value || "deepseek/deepseek-v4.1-flash-1214",
        }),
      });
      const bd = res.breakdown;
      const proj = createBlankProject(state.projects.length + 1);
      proj.title = bd.title || `Test ${modelObj?.name || modelId}`;
      proj.aspectRatio = aspect;
      proj.logline = bd.logline || rawText.slice(0, 180);
      proj.bgmTheme = bd.bgmTheme || "";
      proj.characters = (bd.characters || []).map((c, i) => ({
        id: uid("char"),
        tag: c.tag || `char_${i + 1}`,
        name: c.name || `Nhân vật ${i + 1}`,
        role: c.role || "",
        appearance: c.appearance || "",
        imagePrompt: c.imagePrompt || c.appearance || "",
        imageUrl: i === 0 && state.dpRefImageUrl ? state.dpRefImageUrl : "",
        status: i === 0 && state.dpRefImageUrl ? "ready" : "idle",
      }));
      proj.locations = (bd.locations || []).map((l, i) => ({
        id: uid("loc"),
        tag: l.tag || `loc_${i + 1}`,
        name: l.name || `Bối cảnh ${i + 1}`,
        atmosphere: l.atmosphere || "",
        imagePrompt: l.imagePrompt || l.atmosphere || "",
        imageUrl: "",
        status: "idle",
      }));
      const cap = analyzeModelCapabilities(modelObj);
      const wfMode = state.dpRefImageUrl ? (cap.supportsMultiRef ? "multi_ref" : "i2v") : "t2v";
      proj.shots = (bd.shots || []).map((sh, i) => ({
        id: uid("shot"),
        emotionalBeat: sh.emotionalBeat || `Cảnh ${i + 1}`,
        title: sh.title || `Cảnh ${i + 1}`,
        workflowMode: wfMode,
        modelId,
        camera: sh.camera || "",
        duration: Number(sh.duration) || dur,
        quality: qual,
        enableAudio: true,
        characterTags: proj.characters[0] ? [proj.characters[0].tag] : [],
        locationTag: proj.locations[0]?.tag || "",
        startFrameUrl: wfMode === "i2v" ? state.dpRefImageUrl : "",
        endFrameUrl: "",
        audioUrl: "",
        actionPrompt: sh.actionPrompt || "",
        dialogue: sh.dialogue || "",
        dialogueEn: sh.dialogueEn || "",
        soundCue: sh.soundCue || "",
        status: "idle",
        progress: 0,
        videoUrl: "",
        errorMsg: "",
      }));
      state.projects.unshift(proj);
      state.activeProjectId = proj.id;
      state.expandedShotIds = new Set(proj.shots[0] ? [proj.shots[0].id] : []);
      state.initializedCollapseProjectIds.add(proj.id);
      scheduleSave(true);
      renderAll();
      switchTab("storyboard");
      if (autoRenderNow && proj.shots[0]) {
        await submitSingleShotGeneration(proj.shots[0], true);
      }
    } catch (err) {
      showToast(err.message || "Lỗi chia kịch bản", "error");
    } finally {
      btn.disabled = false;
      btn.textContent = prevTxt;
    }
    return;
  }

  // Raw Prompt Test Mode (single_shot or split_blocks)
  const blocks = splitPastedPromptIntoBlocks(rawText, parseMode);
  const cap = analyzeModelCapabilities(modelObj);
  const wfMode = state.dpRefImageUrl ? (cap.supportsMultiRef ? "multi_ref" : "i2v") : "t2v";

  const proj = createBlankProject(state.projects.length + 1);
  proj.title = `Test ${modelId} · ${blocks.length} cảnh`;
  proj.aspectRatio = aspect;
  proj.rawPromptMode = keepRaw;
  proj.logline = rawText.slice(0, 220);
  proj.characters = state.dpRefImageUrl
    ? [
        {
          id: uid("char"),
          tag: "char_1",
          name: "Ảnh mẫu Test",
          role: "Tham chiếu gốc",
          appearance: "",
          imagePrompt: "",
          imageUrl: state.dpRefImageUrl,
          status: "ready",
        },
      ]
    : [];
  proj.locations = [];
  proj.shots = blocks.map((blk, i) => ({
    id: uid("shot"),
    emotionalBeat: `Test Model`,
    title: blocks.length > 1 ? `Cảnh Test ${i + 1} (${modelId})` : `Video Test (${modelId})`,
    workflowMode: wfMode,
    modelId,
    camera: "",
    duration: dur,
    quality: qual,
    enableAudio: true,
    characterTags: state.dpRefImageUrl ? ["char_1"] : [],
    locationTag: "",
    startFrameUrl: wfMode === "i2v" ? state.dpRefImageUrl : "",
    endFrameUrl: "",
    audioUrl: "",
    actionPrompt: blk,
    rawPromptOnly: keepRaw,
    promptEnhanced: keepRaw,
    promptUserEdited: keepRaw,
    dialogue: "",
    dialogueEn: "",
    soundCue: "",
    status: "idle",
    progress: 0,
    videoUrl: "",
    errorMsg: "",
  }));

  state.projects.unshift(proj);
  state.activeProjectId = proj.id;
  state.expandedShotIds = new Set(proj.shots[0] ? [proj.shots[0].id] : []);
  state.initializedCollapseProjectIds.add(proj.id);
  scheduleSave(true);
  renderAll();
  switchTab("storyboard");

  if (autoRenderNow) {
    showToast(`Đang gửi ${proj.shots.length} cảnh test lên máy chủ ${modelId}...`, "info");
    for (const sh of proj.shots) {
      await submitSingleShotGeneration(sh, true);
    }
  } else {
    showToast(`Đã tạo ${proj.shots.length} cảnh trên máy chủ ${modelId}!`, "success");
  }
}


/* ======================== PHASE E: AUTO FILM FACTORY & ONE-CLICK ORCHESTRATOR WIRING ======================== */

function setExperienceMode(mode) {
  const cleanMode = mode === "pro_studio" ? "pro_studio" : "auto_film";
  state.experienceMode = cleanMode;
  localStorage.setItem("bach_experience_mode", cleanMode);
  document.body.classList.toggle("is-auto-film-mode", cleanMode === "auto_film");
  document.getElementById("btn-exp-auto-film")?.classList.toggle("active", cleanMode === "auto_film");
  document.getElementById("btn-exp-pro-studio")?.classList.toggle("active", cleanMode === "pro_studio");
  if (cleanMode === "auto_film") {
    renderAutoFactoryPane();
  } else {
    renderAll();
  }
}

function updateAutoFactoryCostPreview() {
  const el = document.getElementById("af-cost-estimate");
  if (!el) return;
  const sec = Number(document.getElementById("af-duration")?.value) || 64;
  const shotMap = { 24: [3, 8], 40: [5, 8], 64: [8, 8], 90: [9, 10], 120: [12, 10] };
  const [count, dur] = shotMap[sec] || [8, 8];
  const sv1 = (state.models || []).find((m) => m.id === "muse-video-2-sv1");
  const perShot = sv1 ? estimateLocalShotCost({ duration: dur, quality: "720p" }, sv1) : dur <= 8 ? 190 : 230;
  const bibleImgCost = state.protagonistImageUrl ? 320 : 480;
  const totalEst = count * perShot + bibleImgCost;
  el.textContent = `Dự toán tự động (${count} cảnh × ${dur}s + thiết kế nhân vật/bối cảnh): ~${formatVnd(totalEst)}`;
}

async function inspectClipUrlInBrowserQC(shot, shotIndex, aspectRatio) {
  const proxied = proxyMediaUrl(shot.videoUrl);
  const resp = await fetch(proxied, {
    headers: state.apiKey ? { "X-Kixa-Key": state.apiKey } : {},
  });
  if (!resp.ok) {
    return {
      ok: false,
      criticalErrors: [`Không tải được file video cảnh ${shotIndex + 1} (HTTP ${resp.status}).`],
      warnings: [],
    };
  }
  const blob = await resp.blob();
  const objUrl = URL.createObjectURL(blob);
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = AudioCtx ? new AudioCtx() : null;

  try {
    const vid = document.createElement("video");
    vid.preload = "auto";
    vid.muted = true;
    vid.playsInline = true;
    vid.crossOrigin = "anonymous";
    vid.src = objUrl;
    vid.load();

    await new Promise((resolve) => {
      const done = () => resolve();
      vid.addEventListener("canplay", done, { once: true });
      vid.addEventListener("error", done, { once: true });
      setTimeout(done, 5000);
    });

    const qc = await inspectSingleClipQC({
      vid,
      blob,
      shot,
      shotIndex,
      expectedAspectRatio: aspectRatio,
      audioCtx,
    });
    return {
      ok: qc.ok,
      criticalErrors: qc.criticalErrors,
      warnings: qc.warnings,
      metrics: qc.metrics,
    };
  } finally {
    URL.revokeObjectURL(objUrl);
    if (audioCtx) await audioCtx.close().catch(() => {});
  }
}

let studioOrchestrator = null;
function getStudioOrchestrator() {
  if (studioOrchestrator) return studioOrchestrator;
  studioOrchestrator = new FilmFactoryOrchestrator({
    uid,
    apiFetch,
    getModels: () => state.models,
    getWalletConcurrency: () => state.wallet.concurrency || 3,
    resolveHttpsUrl: resolveHttpsUrlSync,
    buildLocationPrompt: buildCrispLocationImagePrompt,
    generateImage: async ({ prompt, aspectRatio }) => {
      return await generateMuseImage({ prompt, aspectRatio });
    },
    uploadProjectLocalAssets: async (proj) => {
      const urls = [];
      (proj.characters || []).forEach((c) => { if (c.imageUrl) urls.push(c.imageUrl); });
      (proj.locations || []).forEach((l) => { if (l.imageUrl) urls.push(l.imageUrl); });
      (proj.shots || []).forEach((sh) => {
        if (sh.startFrameUrl) urls.push(sh.startFrameUrl);
        if (sh.endFrameUrl) urls.push(sh.endFrameUrl);
        if (sh.audioUrl) urls.push(sh.audioUrl);
      });
      await ensureHttpsUrlsForProjectAssets(urls);
    },
    ensureEnglishSubs: async (proj) => {
      await ensureProjectEnglishSubtitles(proj, { force: false, silent: true });
    },
    inspectClipUrlQC: inspectClipUrlInBrowserQC,
    mergeFilm: async (args) => {
      return await mergeFilmInBrowser({ ...args, apiKey: state.apiKey });
    },
    saveState: async () => {
      await dbSet("studio_state", {
        projects: state.projects,
        activeProjectId: state.activeProjectId,
        uploadedAssetCache: state.uploadedAssetCache,
      });
    },
    onStateChange: () => {
      renderHeaderAndBadges();
      renderAutoFactoryPane();
      if (state.experienceMode === "pro_studio") {
        renderStoryboard();
      }
    },
  });
  return studioOrchestrator;
}

function renderAutoFactoryPane() {
  const proj = getActiveProject();
  if (!proj) return;

  updateAutoFactoryCostPreview();

  const heroNote = document.getElementById("af-hero-photo-note");
  const clearHeroBtn = document.getElementById("btn-af-clear-hero");
  if (heroNote && clearHeroBtn) {
    if (state.protagonistImageUrl) {
      heroNote.textContent = "✓ Đã gắn ảnh mẫu nhân vật chính";
      heroNote.style.color = "#8ee3a8";
      clearHeroBtn.classList.remove("hidden");
    } else {
      heroNote.textContent = "Bỏ trống để AI tự thiết kế nhân vật theo kịch bản";
      heroNote.style.color = "";
      clearHeroBtn.classList.add("hidden");
    }
  }

  const job = proj.factoryJob;
  const orch = getStudioOrchestrator();
  const resumeBanner = document.getElementById("af-resume-banner");
  const progressCard = document.getElementById("af-progress-card");
  const resultCard = document.getElementById("af-result-card");
  const produceBtn = document.getElementById("btn-af-produce");

  if (produceBtn) {
    produceBtn.disabled = orch.isRunning;
    produceBtn.textContent = orch.isRunning ? "ĐANG SẢN XUẤT PHIM..." : "SẢN XUẤT PHIM";
  }

  // Show resume banner if job was interrupted (e.g. page reload or temporary network failure) and not actively running in memory
  const canResume =
    job &&
    !orch.isRunning &&
    (isJobActiveState(job.state) || (job.state === "failed" && job.checkpoints?.bibleReady));
  if (resumeBanner) {
    resumeBanner.classList.toggle("hidden", !canResume);
    const descEl = document.getElementById("af-resume-desc");
    if (descEl && canResume) {
      const doneClips = (proj.shots || []).filter((s) => Boolean(s.videoUrl)).length;
      const totalClips = (proj.shots || []).length;
      descEl.textContent = `${proj.title || "Dự án"} · Đã quay ${doneClips}/${totalClips} cảnh${
        job.error ? ` · Lý do dừng: ${job.error}` : ""
      }`;
    }
  }

  if (!job) {
    progressCard?.classList.add("hidden");
    resultCard?.classList.add("hidden");
    return;
  }

  const showProgress = orch.isRunning || ["failed", "cancelled", "completed"].includes(job.state) || isJobActiveState(job.state);
  progressCard?.classList.toggle("hidden", !showProgress);

  if (showProgress && progressCard) {
    const badgeEl = document.getElementById("af-job-badge");
    const titleEl = document.getElementById("af-film-working-title");
    const detailEl = document.getElementById("af-live-detail");
    const cancelBtn = document.getElementById("btn-af-cancel");
    const listEl = document.getElementById("af-steps-list");

    if (badgeEl) {
      badgeEl.textContent =
        job.state === "completed"
          ? "SẢN XUẤT HOÀN TẤT"
          : job.state === "failed"
          ? "TẠM DỪNG — CÓ THỂ TIẾP TỤC"
          : job.state === "cancelled"
          ? "ĐÃ DỪNG THEO YÊU CẦU"
          : "DÂY CHUYỀN SẢN XUẤT ĐANG CHẠY";
    }
    if (titleEl) titleEl.textContent = proj.title || "Đang xây dựng bộ phim...";
    if (detailEl) detailEl.textContent = job.detailText || "";
    if (cancelBtn) cancelBtn.classList.toggle("hidden", !orch.isRunning);

    if (listEl) {
      const curIdx = Number(job.uiStepIndex) || 0;
      listEl.innerHTML = CINEMA_PROGRESS_STEPS.map((st, idx) => {
        const cls =
          job.state === "completed" || idx < curIdx
            ? "done"
            : idx === curIdx && orch.isRunning
            ? "active"
            : "";
        return `
          <li class="af-step-item ${cls}">
            <span class="af-step-num">${st.stepNo}</span>
            <span>${escapeHtml(st.label)}</span>
          </li>
        `;
      }).join("");
    }
  }

  const hasFinishedMovie = job.state === "completed" && Boolean(state.afExportedUrl);
  resultCard?.classList.toggle("hidden", !hasFinishedMovie);
  if (hasFinishedMovie) {
    const rTitle = document.getElementById("af-result-title");
    const rMeta = document.getElementById("af-result-meta");
    const rVid = document.getElementById("af-final-video");
    const srtBtn = document.getElementById("btn-af-download-srt");
    if (rTitle) rTitle.textContent = proj.title || "Phim hoàn chỉnh";
    if (rMeta) {
      rMeta.textContent = `${proj.shots?.length || 0} cảnh · Tỷ lệ ${proj.aspectRatio} · Phụ đề: ${
        proj.subtitleConfig?.burnMode === "none" ? "Không phụ đề (Hình sạch)" : proj.subtitleConfig?.burnMode
      }`;
    }
    if (rVid && rVid.getAttribute("data-blob-url") !== state.afExportedUrl) {
      rVid.setAttribute("data-blob-url", state.afExportedUrl);
      rVid.src = state.afExportedUrl;
    }
    if (srtBtn) {
      const hasDialogue = (proj.shots || []).some((s) => Boolean((s.dialogue || "").trim()));
      srtBtn.classList.toggle("hidden", !hasDialogue);
    }
  }
}

async function startOrResumeAutoFilmProduction(isResume = false) {
  if (!hasEffectiveApiKey()) {
    openModal("modal-wallet");
    showToast("Hãy nhập KIXA API Key để bắt đầu sản xuất phim tự động.", "info");
    return;
  }

  const orch = getStudioOrchestrator();
  if (orch.isRunning) return;

  let proj = getActiveProject();
  let freshConfig = null;

  if (!isResume) {
    const idea = (document.getElementById("af-idea-input")?.value || "").trim();
    if (!idea) {
      document.getElementById("af-idea-input")?.focus();
      showToast("Hãy nhập ý tưởng phim hoặc bấm 'Tạo ý tưởng ngẫu nhiên'!", "info");
      return;
    }

    // Create a clean dedicated project so we never overwrite an existing finished film!
    if (proj.shots?.some((s) => s.videoUrl) || proj.id === "proj_demo_thuthiem") {
      proj = createBlankProject(state.projects.length + 1);
      proj.shots = [];
      state.projects.unshift(proj);
      state.activeProjectId = proj.id;
    }

    freshConfig = {
      idea,
      genre: document.getElementById("af-genre")?.value || "auto",
      targetSeconds: Number(document.getElementById("af-duration")?.value) || 64,
      aspectRatio: document.getElementById("af-aspect")?.value || "9:16",
      exportResolution: Number(document.getElementById("af-quality")?.value) || 1080,
      subtitleMode: document.getElementById("af-subtitle")?.value || "vi_only",
      budgetTier: "auto_smart",
      maxSceneRetries: 1,
      retryBudgetVnd: 2500,
      protagonistImageUrl: state.protagonistImageUrl || "",
      protagonistHint: state.protagonistHint || "",
    };

    if (state.afExportedUrl) {
      URL.revokeObjectURL(state.afExportedUrl);
      state.afExportedUrl = "";
      state.afExportedBlob = null;
    }
  }

  renderAll();

  try {
    const exportRes = await orch.runOrResume(proj, freshConfig);
    if (exportRes?.blob) {
      if (state.afExportedUrl) URL.revokeObjectURL(state.afExportedUrl);
      state.afExportedBlob = exportRes.blob;
      state.afExportedExt = exportRes.extension || "mp4";
      state.afExportedUrl = URL.createObjectURL(exportRes.blob);
    }
    refreshWalletBalance(true);
    renderAll();
    showToast(`Bộ phim "${proj.title}" đã sản xuất hoàn tất!`, "success");
  } catch (err) {
    refreshWalletBalance(true);
    renderAutoFactoryPane();
    if (!err?.isCancelled) {
      showToast(err.message || "Tạm dừng sản xuất do lỗi.", "error");
    }
  }
}

async function initStudio() {
  // Khoá cố định khung hình trên iPhone (chặn Safari tự zoom cử chỉ & kéo lệch ngang sau khi đóng bàn phím)
  document.addEventListener("focusout", () => {
    if (window.scrollX !== 0) window.scrollTo(0, window.scrollY);
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
  }

  const saved = await dbGet("studio_state").catch(() => null);
  if (saved && Array.isArray(saved.projects) && saved.projects.length > 0) {
    state.projects = saved.projects;
    state.activeProjectId = saved.activeProjectId || saved.projects[0].id;
    state.uploadedAssetCache = saved.uploadedAssetCache || {};
  } else {
    const demo = createShowcaseProject();
    state.projects = [demo];
    state.activeProjectId = demo.id;
  }

  state.projects.forEach((pr) => {
    if (pr.visualStyle === LEGACY_GRAIN_STYLE) pr.visualStyle = DEFAULT_4K_VISUAL_STYLE;
    pr.subtitleConfig = normalizeSubtitleConfig(pr.subtitleConfig);
    (pr.shots || []).forEach((sh) => {
      delete sh._enhancing;
      delete sh._enhancePromise;
      if (sh.status === "queued" && !sh.generationId) {
        sh.status = "idle";
      }
    });
  });
  bindEvents();
  setExperienceMode(state.experienceMode);
  renderAll();

  // Check Worker health capabilities (KV sync, preconfigured Worker secret)
  try {
    const health = await apiFetch("/api/health");
    state.kvSyncAvailable = Boolean(health.kvSyncAvailable);
    state.serverHasDefaultKey = Boolean(health.serverKeyConfigured);
    const syncDesc = document.getElementById("cloud-sync-status-desc");
    if (syncDesc && state.kvSyncAvailable) {
      syncDesc.textContent =
        "Cloudflare KV Sync đang BẬT! Nhập cùng 1 KIXA API Key trên máy tính và điện thoại để đẩy/tải dự án tức thì.";
    }
  } catch {}

  await Promise.all([loadKixaCatalog(), refreshWalletBalance(true)]);
  ensurePollingActive();
}

initStudio();
