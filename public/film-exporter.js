/**
 * KIXA CineStudio — Film Exporter, SRT Subtitle Generator, Zero-Dep ZIP Packager & Voice Recorder
 * Works directly on Desktop & Mobile browsers (iOS Safari, Android Chrome, Desktop Chrome/Edge/Firefox).
 */

export function formatVnd(amount) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) {
    return "--- đ";
  }
  return `${Math.round(Number(amount)).toLocaleString("vi-VN")} đ`;
}

function formatSrtTime(totalSeconds) {
  const ms = Math.round((totalSeconds % 1) * 1000);
  const totalSec = Math.floor(totalSeconds);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function buildSrtSubtitles(shots) {
  let cursor = 0;
  let index = 1;
  const blocks = [];

  for (const shot of shots) {
    const dur = Math.max(1, Number(shot.duration) || 5);
    const start = cursor;
    const end = cursor + dur;
    cursor = end;

    const text = (shot.dialogue || "").trim();
    if (text) {
      blocks.push(`${index}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${text}\n`);
      index += 1;
    }
  }
  return blocks.join("\n");
}

export function proxyMediaUrl(rawUrl, download = false, filename = "") {
  if (!rawUrl) return "";
  if (rawUrl.startsWith("/") || rawUrl.startsWith("blob:") || rawUrl.startsWith("data:")) {
    return rawUrl;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === "kixa.media" || parsed.hostname.endsWith(".kixa.media")) {
      const q = new URLSearchParams({ url: rawUrl });
      if (download) q.set("download", "1");
      if (filename) q.set("filename", filename);
      return `/api/media-proxy?${q.toString()}`;
    }
  } catch {
    return rawUrl;
  }
  return rawUrl;
}

/* Zero-Dependency Uncompressed ZIP Builder (Preserves 100% Original 1080p/2K/4K MP4 Quality) */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createStoredZipBlob(entries) {
  const encoder = new TextEncoder();
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data instanceof Uint8Array ? entry.data : encoder.encode(String(entry.data));
    const crc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Store (no re-compression of MP4)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralChunks.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralChunks.reduce((sum, c) => sum + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localChunks, ...centralChunks, eocd], { type: "application/zip" });
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

/**
 * Stitches all rendered video shots into a single unified video file (.mp4 on Safari/modern Chrome, .webm fallback)
 * with audio mixing and optional burned-in Vietnamese subtitles.
 */
export async function mergeFilmInBrowser({ shots, project, targetShortEdge = 1080, burnSubtitles = true, apiKey = "", onProgress }) {
  const readyShots = shots.filter((s) => Boolean(s.videoUrl));
  if (readyShots.length === 0) {
    throw new Error("Chưa có cảnh video nào hoàn tất để ghép phim.");
  }

  const ratio = project?.aspectRatio || "16:9";
  let width = 1920;
  let height = 1080;
  const base = Number(targetShortEdge) || 1080;

  if (ratio === "9:16") {
    width = base;
    height = Math.round((base * 16) / 9);
  } else if (ratio === "1:1") {
    width = base;
    height = base;
  } else if (ratio === "21:9") {
    height = base;
    width = Math.round((base * 21) / 9);
  } else {
    height = base;
    width = Math.round((base * 16) / 9);
  }
  // Ensure even dimensions for H.264 encoders
  width += width % 2;
  height += height % 2;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === "suspended") {
    await audioCtx.resume();
  }
  const audioDest = audioCtx.createMediaStreamDestination();

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...audioDest.stream.getAudioTracks(),
  ]);

  const mimeCandidates = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  const chosenMime = mimeCandidates.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
  const ext = chosenMime.includes("mp4") ? "mp4" : "webm";

  const chunks = [];
  const recorder = new MediaRecorder(combinedStream, {
    ...(chosenMime ? { mimeType: chosenMime } : {}),
    videoBitsPerSecond: base >= 1080 ? 8_000_000 : 4_500_000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const recordingStopped = new Promise((resolve) => {
    recorder.onstop = () => resolve();
  });

  // Pre-fetch video blobs so playback transitions have zero network stall
  const localBlobUrls = [];
  for (let i = 0; i < readyShots.length; i++) {
    onProgress?.(Math.round((i / readyShots.length) * 35), `Đang tải cảnh ${i + 1}/${readyShots.length} vào bộ đệm...`);
    const proxied = proxyMediaUrl(readyShots[i].videoUrl);
    const resp = await fetch(proxied, {
      headers: apiKey ? { "X-Kixa-Key": apiKey } : {},
    });
    if (!resp.ok) {
      throw new Error(`Không tải được video cảnh ${i + 1} (HTTP ${resp.status}).`);
    }
    const blob = await resp.blob();
    localBlobUrls.push(URL.createObjectURL(blob));
  }

  recorder.start(250);

  try {
    for (let i = 0; i < readyShots.length; i++) {
      const shot = readyShots[i];
      const blobUrl = localBlobUrls[i];
      onProgress?.(35 + Math.round((i / readyShots.length) * 60), `Đang ghép cảnh ${i + 1}/${readyShots.length}: ${shot.title || ""}`);

      await new Promise((resolve, reject) => {
        const vid = document.createElement("video");
        vid.src = blobUrl;
        vid.playsInline = true;
        vid.crossOrigin = "anonymous";
        vid.preload = "auto";

        let sourceNode = null;
        let rafId = null;

        const drawFrame = () => {
          ctx.fillStyle = "#000000";
          ctx.fillRect(0, 0, width, height);

          if (vid.videoWidth && vid.videoHeight) {
            const scale = Math.min(width / vid.videoWidth, height / vid.videoHeight);
            const dw = vid.videoWidth * scale;
            const dh = vid.videoHeight * scale;
            ctx.drawImage(vid, (width - dw) / 2, (height - dh) / 2, dw, dh);
          }

          if (burnSubtitles && shot.dialogue) {
            const fontSize = Math.max(22, Math.round(height * 0.036));
            ctx.font = `600 ${fontSize}px "Be Vietnam Pro", sans-serif`;
            ctx.textAlign = "center";
            ctx.textBaseline = "bottom";
            const y = height - Math.round(height * 0.065);
            ctx.lineWidth = Math.max(4, Math.round(fontSize * 0.16));
            ctx.strokeStyle = "rgba(0, 0, 0, 0.88)";
            ctx.strokeText(shot.dialogue, width / 2, y, width * 0.86);
            ctx.fillStyle = "#FFFFFF";
            ctx.fillText(shot.dialogue, width / 2, y, width * 0.86);
          }

          if (!vid.paused && !vid.ended) {
            rafId = requestAnimationFrame(drawFrame);
          }
        };

        vid.onloadedmetadata = async () => {
          try {
            sourceNode = audioCtx.createMediaElementSource(vid);
            sourceNode.connect(audioDest);
          } catch {
            // Video may have no audio track; ignore safely
          }
          try {
            await vid.play();
            drawFrame();
          } catch (err) {
            reject(err);
          }
        };

        vid.onended = () => {
          if (rafId) cancelAnimationFrame(rafId);
          try {
            sourceNode?.disconnect();
          } catch {}
          resolve();
        };

        vid.onerror = () => {
          if (rafId) cancelAnimationFrame(rafId);
          reject(new Error(`Lỗi giải mã video ở cảnh ${i + 1}.`));
        };
      });
    }
  } finally {
    localBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    recorder.stop();
    await recordingStopped;
    await audioCtx.close().catch(() => {});
  }

  onProgress?.(100, "Hoàn tất ghép phim!");
  const finalBlob = new Blob(chunks, { type: chosenMime || `video/${ext}` });
  return { blob: finalBlob, extension: ext };
}

/* Microphone Voice Recorder for Lip-Sync & Reference Dialogue */
export class VoiceRecorderController {
  constructor({ onTick, onFinished }) {
    this.onTick = onTick;
    this.onFinished = onFinished;
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.timerId = null;
    this.seconds = 0;
  }

  get isRecording() {
    return Boolean(this.recorder && this.recorder.state === "recording");
  }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Trình duyệt này không hỗ trợ thu âm trực tiếp. Hãy chọn tải file MP3/WAV lên.");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mime = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"].find(
      (m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)
    );
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.chunks.push(e.data);
    };
    this.recorder.onstop = () => {
      const actualMime = this.recorder?.mimeType || "audio/webm";
      const ext = actualMime.includes("mp4") ? "m4a" : actualMime.includes("ogg") ? "ogg" : "webm";
      const blob = new Blob(this.chunks, { type: actualMime });
      this.cleanupStream();
      this.onFinished?.(blob, `thoai_${Date.now()}.${ext}`);
    };

    this.seconds = 0;
    this.onTick?.(0);
    this.recorder.start(200);
    this.timerId = setInterval(() => {
      this.seconds += 1;
      this.onTick?.(this.seconds);
    }, 1000);
  }

  stop() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.recorder && this.recorder.state !== "inactive") {
      this.recorder.stop();
    } else {
      this.cleanupStream();
    }
  }

  cleanupStream() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }
}
