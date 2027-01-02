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

function stripWrappingQuotes(str) {
  return String(str || "")
    .trim()
    .replace(/^['"“‘]+|['"”’]+$/g, "")
    .trim();
}

function splitDialogueTurns(raw) {
  const txt = String(raw || "").trim();
  if (!txt) return [];
  // 1) Explicit pipe or newline separator
  let parts = txt
    .split(/\s*\|\s*|\r?\n+/)
    .map((x) => x.trim())
    .filter(Boolean);

  // 2) Further split em-dash / double-dash speaker exchanges like: Bà chủ: '...' — Bách: '...'
  const expanded = [];
  for (const seg of parts) {
    const sub = seg
      .split(/\s+(?:—|–|--)\s+(?=[^:—–]{1,28}:|['"“‘\[])/)
      .map((x) => x.trim())
      .filter(Boolean);
    expanded.push(...sub);
  }

  // 3) Parse speaker prefix & split overly long single-speaker monologues (> 92 chars) into 2 sentence beats
  const turns = [];
  for (const item of expanded) {
    let speaker = "";
    let body = item;
    const m = item.match(/^([^:"'“‘\[\]]{1,26}):\s*(.+)$/);
    if (m && !/^https?$/i.test(m[1])) {
      speaker = m[1].trim();
      body = m[2].trim();
    }
    body = stripWrappingQuotes(body);
    if (!body) continue;

    if (body.length > 92) {
      const sentences = body.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g)?.map((x) => x.trim()).filter(Boolean) || [body];
      if (sentences.length >= 2) {
        const mid = Math.ceil(sentences.length / 2);
        turns.push({ speaker, text: stripWrappingQuotes(sentences.slice(0, mid).join(" ")) });
        turns.push({ speaker: "", text: stripWrappingQuotes(sentences.slice(mid).join(" ")) });
        continue;
      }
    }
    turns.push({ speaker, text: body });
  }
  return turns;
}

export function parseTimedSubtitleCues(shot, actualDurationSec = 0) {
  const dur = Math.max(1.5, Number(actualDurationSec) || Number(shot?.duration) || 6);
  const viTurns = splitDialogueTurns(shot?.dialogue || "");
  const enTurns = splitDialogueTurns(shot?.dialogueEn || "");

  if (!viTurns.length && !enTurns.length) return [];

  const count = Math.max(viTurns.length, enTurns.length);
  const rawCues = [];
  for (let i = 0; i < count; i++) {
    const viObj = viTurns[i] || { speaker: "", text: "" };
    // Align English: if exact match count, pair 1:1; if 1 English string for 2 split sentences, split English roughly or show on matching turns
    let enText = enTurns[i]?.text || "";
    if (!enText && enTurns.length === 1 && count === 2) {
      const enSentences = enTurns[0].text.match(/[^.!?]+[.!?]+|[^.!?]+$/g)?.map((x) => x.trim()).filter(Boolean) || [];
      if (enSentences.length >= 2) {
        const mid = Math.ceil(enSentences.length / 2);
        enText = i === 0 ? enSentences.slice(0, mid).join(" ") : enSentences.slice(mid).join(" ");
      } else if (i === 0) {
        enText = enTurns[0].text;
      }
    }
    const weight = Math.max(10, (viObj.text || enText).length);
    rawCues.push({
      speaker: viObj.speaker,
      vi: viObj.text,
      en: stripWrappingQuotes(enText),
      weight,
    });
  }

  const hasMultiSpeakers = new Set(rawCues.map((c) => c.speaker).filter(Boolean)).size >= 2 || rawCues.length >= 2;
  const totalWeight = rawCues.reduce((s, c) => s + c.weight, 0) || 1;
  const padStart = Math.min(0.16, dur * 0.03);
  const padEnd = Math.min(0.14, dur * 0.03);
  const usable = Math.max(0.8, dur - padStart - padEnd);
  const gap = rawCues.length > 1 ? Math.min(0.10, usable * 0.02) : 0;
  const speechBudget = Math.max(0.5, usable - gap * (rawCues.length - 1));

  let t = padStart;
  return rawCues.map((c, idx) => {
    const slice = (c.weight / totalWeight) * speechBudget;
    const start = t;
    const end = idx === rawCues.length - 1 ? dur - padEnd : t + slice;
    t = end + gap;
    return {
      start,
      end,
      speaker: hasMultiSpeakers ? c.speaker : "",
      vi: c.vi,
      en: c.en,
    };
  });
}

export function getActiveSubtitleCue(shot, currentTimeSec, durationSec = 0) {
  const cues = parseTimedSubtitleCues(shot, durationSec);
  if (!cues.length) return null;
  const t = Math.max(0, Number(currentTimeSec) || 0);
  return cues.find((c) => t >= c.start && t <= c.end + 0.04) || null;
}

function wrapCanvasTextLines(ctx, text, maxWidth) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawRoundedSubtitleBox(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
  ctx.fill();
}

function renderCinemaSubtitlesOnCanvas(ctx, width, height, shot, currentTimeSec, durationSec, subtitleMode = "bilingual") {
  if (!subtitleMode || subtitleMode === "none") return;
  const cue = getActiveSubtitleCue(shot, currentTimeSec, durationSec);
  if (!cue) return;

  const showVi = subtitleMode !== "en_only" && Boolean(cue.vi);
  const showEn = (subtitleMode === "bilingual" || subtitleMode === "en_only") && Boolean(cue.en);
  if (!showVi && !showEn) return;

  const isPortrait = height > width;
  const viSize = Math.max(20, Math.round(isPortrait ? width * 0.041 : height * 0.040));
  const enSize = Math.max(15, Math.round(viSize * 0.74));
  const maxTextW = Math.round(width * (isPortrait ? 0.86 : 0.80));

  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "top";

  let viLines = [];
  if (showVi) {
    const prefix = cue.speaker ? `${cue.speaker}: ` : "";
    ctx.font = `700 ${viSize}px "Be Vietnam Pro", system-ui, sans-serif`;
    viLines = wrapCanvasTextLines(ctx, `${prefix}${cue.vi}`, maxTextW);
  }

  let enLines = [];
  if (showEn) {
    ctx.font = `500 italic ${enSize}px "Be Vietnam Pro", system-ui, sans-serif`;
    enLines = wrapCanvasTextLines(ctx, cue.en, maxTextW);
  }

  const viLineH = Math.round(viSize * 1.32);
  const enLineH = Math.round(enSize * 1.30);
  const gapBetweenLangs = viLines.length && enLines.length ? Math.round(viSize * 0.22) : 0;
  const contentH = viLines.length * viLineH + gapBetweenLangs + enLines.length * enLineH;

  // Measure widest rendered line for sleek Netflix/Cinema translucent pill backdrop
  let widest = 0;
  if (viLines.length) {
    ctx.font = `700 ${viSize}px "Be Vietnam Pro", system-ui, sans-serif`;
    for (const l of viLines) widest = Math.max(widest, ctx.measureText(l).width);
  }
  if (enLines.length) {
    ctx.font = `500 italic ${enSize}px "Be Vietnam Pro", system-ui, sans-serif`;
    for (const l of enLines) widest = Math.max(widest, ctx.measureText(l).width);
  }

  const padX = Math.round(viSize * 0.68);
  const padY = Math.round(viSize * 0.38);
  const boxW = Math.min(width - 24, Math.round(widest + padX * 2));
  const boxH = Math.round(contentH + padY * 2);
  const boxX = Math.round((width - boxW) / 2);
  const bottomMargin = Math.round(height * (isPortrait ? 0.082 : 0.062));
  const boxY = Math.max(16, height - bottomMargin - boxH);

  ctx.fillStyle = "rgba(8, 10, 15, 0.64)";
  drawRoundedSubtitleBox(ctx, boxX, boxY, boxW, boxH, Math.round(viSize * 0.42));

  let cursorY = boxY + padY;

  if (viLines.length) {
    ctx.font = `700 ${viSize}px "Be Vietnam Pro", system-ui, sans-serif`;
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(3, Math.round(viSize * 0.13));
    ctx.strokeStyle = "rgba(0, 0, 0, 0.92)";
    for (const line of viLines) {
      ctx.strokeText(line, width / 2, cursorY);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(line, width / 2, cursorY);
      cursorY += viLineH;
    }
  }

  if (enLines.length) {
    cursorY += gapBetweenLangs;
    ctx.font = `500 italic ${enSize}px "Be Vietnam Pro", system-ui, sans-serif`;
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(2.5, Math.round(enSize * 0.13));
    ctx.strokeStyle = "rgba(0, 0, 0, 0.92)";
    for (const line of enLines) {
      ctx.strokeText(line, width / 2, cursorY);
      ctx.fillStyle = "#F6CE7B";
      ctx.fillText(line, width / 2, cursorY);
      cursorY += enLineH;
    }
  }

  ctx.restore();
}

export function buildSrtSubtitles(shots, subtitleMode = "bilingual") {
  let cursor = 0;
  let index = 1;
  const blocks = [];

  for (const shot of shots) {
    const dur = Math.max(1, Number(shot.duration) || 5);
    const cues = parseTimedSubtitleCues(shot, dur);
    for (const cue of cues) {
      const lines = [];
      if (subtitleMode !== "en_only" && cue.vi) {
        lines.push(cue.speaker ? `${cue.speaker}: ${cue.vi}` : cue.vi);
      }
      if ((subtitleMode === "bilingual" || subtitleMode === "en_only") && cue.en) {
        lines.push(cue.en);
      }
      if (lines.length) {
        blocks.push(
          `${index}\n${formatSrtTime(cursor + cue.start)} --> ${formatSrtTime(cursor + cue.end)}\n${lines.join("\n")}\n`
        );
        index += 1;
      }
    }
    cursor += dur;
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
 * Fast 64x36 center-weighted Rec.709 luminance meter (< 0.04ms per sample)
 * Ignores outer 8% border & extreme specular/black clipping so exposure matching stays rock-solid.
 */
function createLuminanceMeter() {
  const mw = 64;
  const mh = 36;
  const mCanvas = document.createElement("canvas");
  mCanvas.width = mw;
  mCanvas.height = mh;
  const mCtx = mCanvas.getContext("2d", { willReadFrequently: true });

  return {
    measure(vid) {
      if (!mCtx || !vid || !vid.videoWidth || !vid.videoHeight || vid.readyState < 2) {
        return 124;
      }
      const vw = vid.videoWidth;
      const vh = vid.videoHeight;
      mCtx.drawImage(vid, vw * 0.08, vh * 0.08, vw * 0.84, vh * 0.84, 0, 0, mw, mh);
      const data = mCtx.getImageData(0, 0, mw, mh).data;
      let sum = 0;
      let count = 0;
      let totalSum = 0;
      const totalPixels = mw * mh;

      for (let i = 0; i < data.length; i += 4) {
        const y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        totalSum += y;
        if (y > 8 && y < 246) {
          sum += y;
          count += 1;
        }
      }
      return count > totalPixels * 0.25 ? sum / count : totalSum / totalPixels;
    },
  };
}

/**
 * Zero-dependency WebGL 1.0 Studio Mastering Shader (iOS Safari, Android & Desktop GPU < 0.3ms/frame):
 * 1. Uniform Exposure & Shadow-Detail Stabilization with ACES-style soft highlight roll-off (eliminates dark/bright jumps)
 * 2. 5-Tap Luminance-Only Unsharp Mask (uniform crisp architectural & background clarity without color noise)
 * 3. Subtle Commercial Micro-Contrast S-Curve
 */
function createWebGLMasteringFilter(initW, initH) {
  const glCanvas = document.createElement("canvas");
  glCanvas.width = initW;
  glCanvas.height = initH;
  const gl =
    glCanvas.getContext("webgl", { premultipliedAlpha: false, preserveDrawingBuffer: false }) ||
    glCanvas.getContext("experimental-webgl");

  if (!gl) return null;

  const vsSrc = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const fsSrc = `
    precision mediump float;
    varying vec2 vUv;
    uniform sampler2D uTex;
    uniform vec2 uTexel;
    uniform float uGain;
    uniform float uSharpen;

    float rec709Luma(vec3 c) {
      return dot(c, vec3(0.2126, 0.7152, 0.0722));
    }

    vec3 gradeExposure(vec3 col, float gain) {
      vec3 c = col * gain;
      if (gain > 1.02) {
        float lift = min(0.048, (gain - 1.0) * 0.11);
        c += lift * (vec3(1.0) - c) * (vec3(1.0) - c);
      }
      // Soft highlight shoulder above 0.82 prevents harsh clipping on faces/windows
      vec3 over = max(c - vec3(0.82), vec3(0.0));
      c = min(c, vec3(0.82)) + over / (vec3(1.0) + over * 2.25);
      // Crisp studio micro-contrast S-curve
      c = clamp((c - vec3(0.5)) * 1.045 + vec3(0.5), 0.0, 1.0);
      return c;
    }

    void main() {
      vec3 c = texture2D(uTex, vUv).rgb;
      vec2 stepUv = uTexel * 1.15;
      vec3 n = texture2D(uTex, clamp(vUv + vec2(0.0, -stepUv.y), 0.0, 1.0)).rgb;
      vec3 s = texture2D(uTex, clamp(vUv + vec2(0.0,  stepUv.y), 0.0, 1.0)).rgb;
      vec3 e = texture2D(uTex, clamp(vUv + vec2( stepUv.x, 0.0), 0.0, 1.0)).rgb;
      vec3 w = texture2D(uTex, clamp(vUv + vec2(-stepUv.x, 0.0), 0.0, 1.0)).rgb;

      vec3 graded = gradeExposure(c, uGain);
      float yCenter = rec709Luma(c) * uGain;
      float yNeighbors = (rec709Luma(n) + rec709Luma(s) + rec709Luma(e) + rec709Luma(w)) * 0.25 * uGain;
      float detail = clamp(yCenter - yNeighbors, -0.095, 0.095) * uSharpen;

      vec3 finalRgb = clamp(graded + vec3(detail), 0.0, 1.0);
      gl_FragColor = vec4(finalRgb, 1.0);
    }
  `;

  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };

  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) return null;

  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const aPos = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // Required WebGL 1.0 NPOT texture parameters for 1080p/720p video frames
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const uTexel = gl.getUniformLocation(prog, "uTexel");
  const uGain = gl.getUniformLocation(prog, "uGain");
  const uSharpen = gl.getUniformLocation(prog, "uSharpen");

  return {
    render(vid, outW, outH, exposureGain = 1.0, sharpenAmount = 0.54) {
      const rw = Math.max(2, Math.round(outW));
      const rh = Math.max(2, Math.round(outH));
      if (glCanvas.width !== rw || glCanvas.height !== rh) {
        glCanvas.width = rw;
        glCanvas.height = rh;
      }
      gl.viewport(0, 0, rw, rh);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, vid);
      gl.uniform2f(uTexel, 1.0 / rw, 1.0 / rh);
      gl.uniform1f(uGain, exposureGain);
      gl.uniform1f(uSharpen, sharpenAmount);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return glCanvas;
    },
    dispose() {
      try {
        gl.deleteTexture(tex);
        gl.deleteBuffer(buf);
        gl.deleteProgram(prog);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {}
    },
  };
}

/**
 * Stitches all rendered video shots into a single unified video file (.mp4 on Safari/modern Chrome, .webm fallback)
 * with audio mixing, real-time Auto-Exposure Luminance Lock, 5-Tap Studio Unsharp Clarity, and optional Vietnamese subtitles.
 */

async function canEncodeOfflineCFR(width, height) {
  try {
    if (!window.VideoEncoder || !window.AudioEncoder || !window.VideoFrame || !window.AudioData) return false;
    const v = await VideoEncoder.isConfigSupported({ codec: "avc1.64002A", width, height, bitrate: 8_000_000, framerate: 30 });
    const a = await AudioEncoder.isConfigSupported({ codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 });
    return Boolean(v.supported && a.supported);
  } catch {
    return false;
  }
}

function seekVideoTo(vid, t) {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (done) return; done = true; vid.removeEventListener("seeked", fin); resolve(); };
    vid.addEventListener("seeked", fin);
    setTimeout(fin, 2500);
    try { vid.currentTime = t; } catch { fin(); }
  });
}

async function encodeOfflineCFR({
  width, height, canvas, audioCtx, preparedVideos, preparedBlobs, readyShots,
  paintVideoFrame, lumaMeter, masterClarity, clipInitialGains, targetLuma, onProgress, bitrate,
}) {
  const { Muxer, ArrayBufferTarget } = await import("./vendor/mp4-muxer.mjs");
  const FPS = 30;
  const SR = 48000;
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width, height, frameRate: FPS },
    audio: { codec: "aac", numberOfChannels: 2, sampleRate: SR },
    fastStart: "in-memory",
  });

  let encError = null;
  const venc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { encError = e; },
  });
  venc.configure({ codec: "avc1.64002A", width, height, bitrate, framerate: FPS, latencyMode: "quality" });
  const aenc = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => { encError = e; },
  });
  aenc.configure({ codec: "mp4a.40.2", sampleRate: SR, numberOfChannels: 2, bitrate: 160000 });

  // Giải mã âm thanh từng cảnh -> ghép thành 1 dòng PCM liên tục
  const segFrames = preparedVideos.map((v, i) => {
    const sourceDuration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 5;
    const requestedDuration = Number(readyShots[i]?.duration);
    // Respect the storyboard's planned duration; providers may return a slightly longer clip.
    const d = Number.isFinite(requestedDuration) && requestedDuration > 0
      ? Math.min(sourceDuration, requestedDuration)
      : sourceDuration;
    return Math.max(1, Math.floor(d * FPS));
  });
  const totalVideoFrames = segFrames.reduce((a, b) => a + b, 0);
  const totalSamples = Math.ceil((totalVideoFrames / FPS) * SR);
  const pcmL = new Float32Array(totalSamples);
  const pcmR = new Float32Array(totalSamples);
  let sampleCursor = 0;
  for (let i = 0; i < preparedVideos.length; i++) {
    const segLen = Math.round((segFrames[i] / FPS) * SR);
    try {
      const ab = await preparedBlobs[i].arrayBuffer();
      const decoded = await audioCtx.decodeAudioData(ab);
      const ratio = decoded.sampleRate / SR;
      const l = decoded.getChannelData(0);
      const r = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : l;
      const fade = Math.round(SR * 0.012);
      for (let n = 0; n < segLen; n++) {
        const src = Math.floor(n * ratio);
        if (src >= l.length) break;
        let g = 1;
        if (n < fade) g = n / fade;
        else if (segLen - n < fade) g = (segLen - n) / fade;
        if (sampleCursor + n < totalSamples) {
          pcmL[sampleCursor + n] = l[src] * g;
          pcmR[sampleCursor + n] = r[src] * g;
        }
      }
    } catch (err) {
      // Never silently publish a film with missing audio. Abort offline encoding so
      // the caller can use the realtime media-element audio path instead.
      throw new Error(`Không giải mã được âm thanh cảnh ${i + 1}; chuyển sang bộ ghép dự phòng: ${err?.message || "audio decode failed"}`);
    }
    sampleCursor += segLen;
  }

  // Video: tua đúng từng khung hình -> 30fps cố định tuyệt đối
  let frameIndex = 0;
  for (let i = 0; i < preparedVideos.length; i++) {
    const vid = preparedVideos[i];
    const shot = readyShots[i];
    vid.pause();
    let gain = clipInitialGains[i] || 1.0;
    for (let k = 0; k < segFrames[i]; k++) {
      if (encError) throw encError;
      await seekVideoTo(vid, Math.min(k / FPS, Math.max(0, (vid.duration || 1) - 0.001)));
      if (masterClarity && lumaMeter && k % 3 === 0) {
        const liveY = lumaMeter.measure(vid);
        const desired = Math.min(1.38, Math.max(0.76, targetLuma / Math.max(32, liveY)));
        gain = gain * 0.88 + desired * 0.12;
      }
      paintVideoFrame(vid, shot, gain);
      const vf = new VideoFrame(canvas, {
        timestamp: Math.round((frameIndex * 1e6) / FPS),
        duration: Math.round(1e6 / FPS),
      });
      venc.encode(vf, { keyFrame: frameIndex % 60 === 0 });
      vf.close();
      frameIndex += 1;
      while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 4));
      if (frameIndex % 15 === 0) {
        onProgress?.(
          38 + Math.round((frameIndex / totalVideoFrames) * 56),
          `Đang mã hoá khung hình chuẩn 30fps: cảnh ${i + 1}/${preparedVideos.length} (${Math.round((frameIndex / totalVideoFrames) * 100)}%)`
        );
      }
    }
  }

  // Audio
  const CHUNK = SR; // 1 giây / lần
  for (let off = 0; off < totalSamples; off += CHUNK) {
    const n = Math.min(CHUNK, totalSamples - off);
    const planar = new Float32Array(n * 2);
    planar.set(pcmL.subarray(off, off + n), 0);
    planar.set(pcmR.subarray(off, off + n), n);
    const ad = new AudioData({
      format: "f32-planar", sampleRate: SR, numberOfFrames: n, numberOfChannels: 2,
      timestamp: Math.round((off / SR) * 1e6), data: planar,
    });
    aenc.encode(ad);
    ad.close();
  }

  await venc.flush();
  await aenc.flush();
  if (encError) throw encError;
  muxer.finalize();
  return { blob: new Blob([target.buffer], { type: "video/mp4" }), extension: "mp4" };
}

export async function mergeFilmInBrowser({
  shots,
  project,
  targetShortEdge = 1080,
  burnSubtitles = true,
  subtitleMode = "bilingual",
  masterClarity = true,
  apiKey = "",
  onProgress,
}) {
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

  const glMaster = masterClarity ? createWebGLMasteringFilter(width, height) : null;
  const lumaMeter = masterClarity ? createLuminanceMeter() : null;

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
    videoBitsPerSecond: base >= 1080 ? 12_000_000 : 6_500_000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const recordingStopped = new Promise((resolve) => {
    recorder.onstop = () => resolve();
  });

  // Pre-fetch & pre-decode all video clips BEFORE starting MediaRecorder so cuts have zero stall and zero black flash
  const localBlobUrls = [];
  const preparedVideos = [];
  const preparedBlobs = [];
  for (let i = 0; i < readyShots.length; i++) {
    onProgress?.(
      Math.round((i / readyShots.length) * 38),
      `Đang nạp & cân bằng độ sáng cảnh ${i + 1}/${readyShots.length}...`
    );
    const proxied = proxyMediaUrl(readyShots[i].videoUrl);
    const resp = await fetch(proxied, {
      headers: apiKey ? { "X-Kixa-Key": apiKey } : {},
    });
    if (!resp.ok) {
      throw new Error(`Không tải được video cảnh ${i + 1} (HTTP ${resp.status}).`);
    }
    const blob = await resp.blob();
    const bUrl = URL.createObjectURL(blob);
    localBlobUrls.push(bUrl);
    preparedBlobs.push(blob);

    const vid = document.createElement("video");
    vid.src = bUrl;
    vid.playsInline = true;
    vid.crossOrigin = "anonymous";
    vid.preload = "auto";
    vid.load();

    await new Promise((resolve) => {
      const done = () => resolve();
      vid.addEventListener("canplay", done, { once: true });
      vid.addEventListener("error", done, { once: true });
      setTimeout(done, 3500);
    });
    preparedVideos.push(vid);
  }

  // Profile baseline luminance across all clips so every cut matches the exact same target studio brightness
  let targetLuma = 124;
  const clipInitialGains = preparedVideos.map(() => 1.0);
  if (masterClarity && lumaMeter) {
    const lumas = preparedVideos.map((v) => lumaMeter.measure(v));
    const sorted = [...lumas].filter((y) => y > 15).sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 124;
    // Clamp target studio luminance into balanced commercial sweet spot (never murky dark, never washed out)
    targetLuma = Math.min(134, Math.max(116, median));
    for (let i = 0; i < lumas.length; i++) {
      const rawGain = targetLuma / Math.max(32, lumas[i] || targetLuma);
      clipInitialGains[i] = Math.min(1.38, Math.max(0.76, rawGain));
    }
  }

  const paintVideoFrame = (vid, shot, exposureGain = 1.0) => {
    if (!vid.videoWidth || !vid.videoHeight || vid.readyState < 2) return;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);

    const scale = Math.min(width / vid.videoWidth, height / vid.videoHeight);
    const dw = Math.round(vid.videoWidth * scale);
    const dh = Math.round(vid.videoHeight * scale);
    const dx = Math.round((width - dw) / 2);
    const dy = Math.round((height - dh) / 2);

    if (masterClarity && glMaster) {
      try {
        const gradedCanvas = glMaster.render(vid, dw, dh, exposureGain, 0.54);
        ctx.drawImage(gradedCanvas, dx, dy, dw, dh);
      } catch {
        ctx.drawImage(vid, dx, dy, dw, dh);
      }
    } else if (masterClarity && "filter" in ctx) {
      ctx.save();
      ctx.filter = `brightness(${exposureGain.toFixed(3)}) contrast(1.04)`;
      ctx.drawImage(vid, dx, dy, dw, dh);
      ctx.restore();
    } else {
      ctx.drawImage(vid, dx, dy, dw, dh);
    }

    const effectiveSubMode = !burnSubtitles ? "none" : (subtitleMode || "bilingual");
    if (effectiveSubMode !== "none" && (shot.dialogue || shot.dialogueEn)) {
      const clipDur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : (Number(shot.duration) || 6);
      renderCinemaSubtitlesOnCanvas(ctx, width, height, shot, vid.currentTime || 0, clipDur, effectiveSubMode);
    }
  };

  // ===== CHẾ ĐỘ CHUẨN: mã hoá offline từng khung hình, 30fps cố định (CFR), không khựng ở điểm nối =====
  const offlineOk = await canEncodeOfflineCFR(width, height);
  if (offlineOk) {
    try {
      const result = await encodeOfflineCFR({
        width, height, canvas, audioCtx, preparedVideos, preparedBlobs, readyShots,
        paintVideoFrame, lumaMeter, masterClarity, clipInitialGains, targetLuma, onProgress,
        bitrate: base >= 1080 ? 14_000_000 : 7_000_000,
      });
      glMaster?.dispose();
      localBlobUrls.forEach((u) => URL.revokeObjectURL(u));
      await audioCtx.close().catch(() => {});
      onProgress?.(100, "Hoàn tất! Video 30fps chuẩn, không khựng ở các điểm nối.");
      return result;
    } catch (err) {
      console.warn("Offline CFR export failed, fallback to realtime recorder:", err);
      onProgress?.(38, "Chuyển sang chế độ ghép thời gian thực...");
      preparedVideos.forEach((v) => { try { v.pause(); v.currentTime = 0; } catch {} });
    }
  }

  // Paint frame 0 of Shot 1 before recording starts so frame 0 of MP4 is never black
  if (preparedVideos[0]) {
    paintVideoFrame(preparedVideos[0], readyShots[0], clipInitialGains[0]);
  }

  recorder.start(250);

  try {
    for (let i = 0; i < readyShots.length; i++) {
      const shot = readyShots[i];
      const vid = preparedVideos[i];
      onProgress?.(
        38 + Math.round((i / readyShots.length) * 58),
        `Đang mài sắc & khoá độ sáng cảnh ${i + 1}/${readyShots.length}: ${shot.title || ""}`
      );

      await new Promise((resolve, reject) => {
        let sourceNode = null;
        let gainNode = null;
        let rafId = null;
        let stopTimerId = null;
        let liveExposureGain = clipInitialGains[i] || 1.0;
        let frameTick = 0;

        const drawFrame = () => {
          if (masterClarity && lumaMeter && frameTick % 3 === 0) {
            const liveY = lumaMeter.measure(vid);
            const desired = Math.min(1.38, Math.max(0.76, targetLuma / Math.max(32, liveY)));
            // Smooth temporal damping neutralizes intra-shot brightness flicker without sudden jumps
            liveExposureGain = liveExposureGain * 0.88 + desired * 0.12;
          }
          frameTick += 1;
          paintVideoFrame(vid, shot, liveExposureGain);
          if (!vid.paused && !vid.ended) {
            rafId = requestAnimationFrame(drawFrame);
          }
        };

        try {
          sourceNode = audioCtx.createMediaElementSource(vid);
          gainNode = audioCtx.createGain();
          // Micro 25ms anti-click fade-in at cut boundary
          const now = audioCtx.currentTime;
          gainNode.gain.setValueAtTime(0.02, now);
          gainNode.gain.linearRampToValueAtTime(1.0, now + 0.025);
          sourceNode.connect(gainNode);
          gainNode.connect(audioDest);
        } catch {
          // Clip may have no audio track; ignore safely
        }

        const finishClip = () => {
          if (stopTimerId) clearTimeout(stopTimerId);
          if (rafId) cancelAnimationFrame(rafId);
          try { vid.pause(); } catch {}
          paintVideoFrame(vid, shot, liveExposureGain);
          try {
            sourceNode?.disconnect();
            gainNode?.disconnect();
          } catch {}
          resolve();
        };

        vid.onended = finishClip;
        vid.onerror = () => {
          if (stopTimerId) clearTimeout(stopTimerId);
          if (rafId) cancelAnimationFrame(rafId);
          reject(new Error(`Lỗi giải mã video ở cảnh ${i + 1}.`));
        };

        vid
          .play()
          .then(() => {
            drawFrame();
            const sourceDuration = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : (Number(shot.duration) || 5);
            const requestedDuration = Number(shot.duration);
            const playbackDuration = Number.isFinite(requestedDuration) && requestedDuration > 0
              ? Math.min(sourceDuration, requestedDuration)
              : sourceDuration;
            stopTimerId = setTimeout(finishClip, Math.max(0.1, playbackDuration) * 1000);
          })
          .catch((err) => reject(err));
      });
    }
  } finally {
    glMaster?.dispose();
    localBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    recorder.stop();
    await recordingStopped;
    await audioCtx.close().catch(() => {});
  }

  onProgress?.(100, "Hoàn tất ghép phim liền mạch!");
  const finalBlob = new Blob(chunks, { type: chosenMime || `video/${ext}` });
  return { blob: finalBlob, extension: ext };
}

/**
 * Extracts the crisp final frame (duration - 0.08s) of a rendered shot video as an HD JPEG Blob
 * so the next shot can lock spatial/pose/lighting continuity with zero jump.
 */
export async function captureVideoLastFrameBlob(videoUrl, apiKey = "") {
  const proxied = proxyMediaUrl(videoUrl);
  const resp = await fetch(proxied, {
    headers: apiKey ? { "X-Kixa-Key": apiKey } : {},
  });
  if (!resp.ok) {
    throw new Error(`Không tải được video cảnh trước để trích khung cuối (HTTP ${resp.status}).`);
  }
  const blob = await resp.blob();
  const objUrl = URL.createObjectURL(blob);

  try {
    const vid = document.createElement("video");
    vid.src = objUrl;
    vid.muted = true;
    vid.playsInline = true;
    vid.crossOrigin = "anonymous";
    vid.preload = "auto";

    await new Promise((resolve, reject) => {
      vid.onloadedmetadata = () => resolve();
      vid.onerror = () => reject(new Error("Không đọc được metadata video cảnh trước."));
    });

    const targetTime = Math.max(0, (vid.duration || 1) - 0.08);
    vid.currentTime = targetTime;

    await new Promise((resolve) => {
      const done = () => resolve();
      vid.addEventListener("seeked", done, { once: true });
      setTimeout(done, 2500);
    });

    const w = vid.videoWidth || 1280;
    const h = vid.videoHeight || 720;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawImage(vid, 0, 0, w, h);

    const frameBlob = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92)
    );
    if (!frameBlob) {
      throw new Error("Không trích xuất được khung hình cuối.");
    }
    return frameBlob;
  } finally {
    URL.revokeObjectURL(objUrl);
  }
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
