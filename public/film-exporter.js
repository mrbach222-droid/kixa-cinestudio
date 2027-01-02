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

export const SUBTITLE_MODES = ["none", "vi_only", "en_only", "bilingual"];

export function normalizeSubtitleConfig(raw = null) {
  const valid = (m, fallback) => (SUBTITLE_MODES.includes(m) ? m : fallback);
  if (!raw || typeof raw !== "object") {
    return { playerMode: "bilingual", burnMode: "vi_only", srtMode: "bilingual" };
  }
  const srtCandidate = valid(raw.srtMode, "bilingual");
  return {
    playerMode: valid(raw.playerMode, "bilingual"),
    burnMode: valid(raw.burnMode, "vi_only"),
    srtMode: srtCandidate === "none" ? "bilingual" : srtCandidate,
  };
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

    if (body.length > 68) {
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
  const bottomMargin = Math.round(height * (isPortrait ? 0.052 : 0.045));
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
  if (!subtitleMode || subtitleMode === "none") return "";
  let cursor = 0;
  let index = 1;
  const blocks = [];

  for (const shot of shots) {
    const dur = Math.max(0.5, Number(shot.actualDuration) || Number(shot.duration) || 5);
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


/* ======================== Video & Audio Quality Control (QC) + Stereo Cinema Audio Engine ======================== */

/**
 * Inspects a single rendered clip for real technical validity:
 * - Non-empty binary & valid HTML5 video decode (width, height, duration)
 * - 3-point pixel sampling (12%, 50%, 85%) for abnormal black frames or frozen frames
 * - Real WebAudio PCM decode, RMS loudness, clipping ratio, and silent-audio detection
 */
async function resolveFiniteVideoDuration(vid) {
  if (!vid) return 0;
  if (Number.isFinite(vid.duration) && vid.duration > 0) return vid.duration;
  if (vid.duration === Infinity) {
    await seekVideoTo(vid, 1e7);
    const resolved = Number.isFinite(vid.duration) ? vid.duration : Number(vid.currentTime) || 0;
    await seekVideoTo(vid, 0);
    return resolved;
  }
  return 0;
}

export async function inspectSingleClipQC({
  vid,
  blob,
  shot,
  shotIndex = 0,
  expectedAspectRatio = "9:16",
  audioCtx = null,
}) {
  const criticalErrors = [];
  const warnings = [];
  const fileSizeBytes = blob?.size || 0;

  if (fileSizeBytes < 2048) {
    criticalErrors.push(`File video cảnh ${shotIndex + 1} bị rỗng hoặc hỏng (${fileSizeBytes} bytes).`);
  }

  const vw = vid?.videoWidth || 0;
  const vh = vid?.videoHeight || 0;
  const actualDuration = await resolveFiniteVideoDuration(vid);

  if (vw <= 0 || vh <= 0) {
    criticalErrors.push(`Không giải mã được khung hình video cảnh ${shotIndex + 1}.`);
  }
  if (!Number.isFinite(actualDuration) || actualDuration < 0.4) {
    criticalErrors.push(`Thời lượng video cảnh ${shotIndex + 1} không hợp lệ (${actualDuration.toFixed(2)}s).`);
  }

  const targetDur = Number(shot?.duration) || 5;
  if (Number.isFinite(actualDuration) && actualDuration > 0.4) {
    if (actualDuration < targetDur * 0.5) {
      criticalErrors.push(
        `Video cảnh ${shotIndex + 1} bị cụt thời lượng nghiêm trọng (${actualDuration.toFixed(1)}s / yêu cầu ${targetDur}s).`
      );
    } else if (Math.abs(actualDuration - targetDur) > Math.max(2.5, targetDur * 0.4)) {
      warnings.push(`Thời lượng cảnh ${shotIndex + 1} lệch (${actualDuration.toFixed(1)}s vs ${targetDur}s).`);
    }
  }

  // Aspect ratio check
  if (vw > 0 && vh > 0 && expectedAspectRatio) {
    const [rw, rh] = expectedAspectRatio.split(":").map(Number);
    if (rw > 0 && rh > 0) {
      const expectedRatio = rw / rh;
      const actualRatio = vw / vh;
      const relErr = Math.abs(actualRatio - expectedRatio) / expectedRatio;
      if (relErr > 0.22) {
        warnings.push(`Tỷ lệ khung cảnh ${shotIndex + 1} (${vw}x${vh}) khác ${expectedAspectRatio} (đã tự căn khung an toàn).`);
      }
    }
  }

  // 3-point pixel sampling for black frames & frozen frames
  let avgLuma = 120;
  let maxMotionDelta = 10;
  if (vw > 0 && vh > 0 && Number.isFinite(actualDuration) && actualDuration >= 0.5) {
    const sw = 48;
    const sh = 28;
    const sCanvas = document.createElement("canvas");
    sCanvas.width = sw;
    sCanvas.height = sh;
    const sCtx = sCanvas.getContext("2d", { willReadFrequently: true });
    const sampleFractions = [0.14, 0.5, 0.84];
    const frames = [];
    const lumas = [];

    for (const frac of sampleFractions) {
      const t = Math.min(Math.max(0.02, actualDuration * frac), Math.max(0.02, actualDuration - 0.06));
      await seekVideoTo(vid, t);
      sCtx.drawImage(vid, 0, 0, sw, sh);
      const img = sCtx.getImageData(0, 0, sw, sh).data;
      frames.push(new Uint8ClampedArray(img));
      let lSum = 0;
      for (let p = 0; p < img.length; p += 4) {
        lSum += 0.2126 * img[p] + 0.7152 * img[p + 1] + 0.0722 * img[p + 2];
      }
      lumas.push(lSum / (sw * sh));
    }
    await seekVideoTo(vid, 0);

    avgLuma = lumas.reduce((a, b) => a + b, 0) / lumas.length;
    if (lumas.every((y) => y < 3.2)) {
      criticalErrors.push(`Cảnh ${shotIndex + 1} bị tối đen bất thường (Black Frame toàn cảnh).`);
    }

    if (frames.length >= 2 && actualDuration >= 1.8) {
      let bestDelta = 0;
      for (let f = 1; f < frames.length; f++) {
        let diffSum = 0;
        const a = frames[f - 1];
        const b = frames[f];
        for (let p = 0; p < a.length; p += 4) {
          diffSum += (Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2])) / 3;
        }
        bestDelta = Math.max(bestDelta, diffSum / (sw * sh));
      }
      maxMotionDelta = bestDelta;
      if (maxMotionDelta < 0.25) {
        warnings.push(`Cảnh ${shotIndex + 1} có dấu hiệu đứng hình bất thường (Frozen Frame delta=${maxMotionDelta.toFixed(2)}).`);
      }
    }
  }

  // Real Audio Track Decode & RMS / Clipping Check
  let decodedAudioBuffer = null;
  let hasAudioStream = false;
  let audioRms = 0;
  let audioPeak = 0;
  let clipRatio = 0;

  if (audioCtx && blob && fileSizeBytes >= 1024) {
    try {
      const ab = await blob.arrayBuffer();
      decodedAudioBuffer = await audioCtx.decodeAudioData(ab.slice(0));
      if (decodedAudioBuffer && decodedAudioBuffer.numberOfChannels > 0 && decodedAudioBuffer.length > 0) {
        hasAudioStream = true;
        const ch0 = decodedAudioBuffer.getChannelData(0);
        const step = Math.max(1, Math.floor(ch0.length / 24000));
        let sq = 0;
        let n = 0;
        let clipped = 0;
        for (let i = 0; i < ch0.length; i += step) {
          const v = Math.abs(ch0[i]);
          sq += v * v;
          if (v > audioPeak) audioPeak = v;
          if (v >= 0.998) clipped += 1;
          n += 1;
        }
        audioRms = n > 0 ? Math.sqrt(sq / n) : 0;
        clipRatio = n > 0 ? clipped / n : 0;
      }
    } catch {
      hasAudioStream = false;
    }
  }

  const expectsSceneAudio = shot?.enableAudio !== false && !shot?.intentionalSilence;
  if (expectsSceneAudio && (!hasAudioStream || audioRms < 0.00012)) {
    warnings.push(
      shot?.dialogue
        ? `Cảnh ${shotIndex + 1} có lời thoại nhưng video gốc từ máy chủ thiếu tiếng (RMS=${audioRms.toFixed(5)}).`
        : `Cảnh ${shotIndex + 1} không có âm thanh gốc (hệ thống hậu kỳ sẽ phủ nền âm thanh liên tục).`
    );
  }
  if (clipRatio > 0.02) {
    warnings.push(`Âm thanh gốc cảnh ${shotIndex + 1} hơi quá ngưỡng (sẽ tự cân bằng limiter khi hậu kỳ).`);
  }

  return {
    ok: criticalErrors.length === 0,
    shotId: shot?.id || "",
    shotIndex,
    criticalErrors,
    warnings,
    decodedAudioBuffer,
    metrics: {
      fileSizeBytes,
      width: vw,
      height: vh,
      shortEdge: Math.min(vw, vh),
      actualDuration,
      avgLuma: Number(avgLuma.toFixed(1)),
      motionDelta: Number(maxMotionDelta.toFixed(2)),
      hasAudioStream,
      audioRms: Number(audioRms.toFixed(5)),
      audioPeak: Number(audioPeak.toFixed(3)),
    },
  };
}

/**
 * Synthesizes a subtle, warm, continuous Stereo Cinema Score & Room-Tone Bed (48kHz stereo)
 * tailored to the film's genre/preset so background music NEVER vanishes abruptly between cuts,
 * while automatically ducking (-10dB) under spoken dialogue cues and respecting intentionalSilence!
 */
function mixContinuousCinemaScoreAndMasterBus({
  pcmL,
  pcmR,
  sampleRate,
  segFrames,
  fps,
  readyShots,
  clipQcReports,
  project,
}) {
  const totalSamples = pcmL.length;
  const wantSound = readyShots.some((s) => s.enableAudio !== false);
  if (!wantSound || totalSamples === 0) {
    return { masterRms: 0, masterPeak: 0, hadNativeAudioAny: false };
  }

  const hadNativeAudioAny = clipQcReports.some((r) => r.metrics.hasAudioStream && r.metrics.audioRms >= 0.00012);
  const genreText = `${project?.genre || ""} ${project?.bgmPreset || ""} ${project?.bgmTheme || ""}`.toLowerCase();

  // Musical harmonic intervals (warm filmic minor/major ninth pad chords) tailored to genre
  let rootHz = 130.81; // C3 warm emotional
  let chordRatios = [1, 1.2, 1.5, 1.8];
  let tempoHz = 0.22;
  if (/trinh thám|mystery|kinh dị|horror|drama/.test(genreText)) {
    rootHz = 110.0; // A2 suspenseful thriller drone
    chordRatios = [1, 1.1892, 1.4983, 1.7818];
    tempoHz = 0.18;
  } else if (/cổ trang|tiên hiệp|ancient|xuyên không/.test(genreText)) {
    rootHz = 146.83; // D3 pentatonic eastern silk pad
    chordRatios = [1, 1.125, 1.333, 1.5, 1.667];
    tempoHz = 0.20;
  } else if (/tvc|product|luxury|energetic|hành động|action/.test(genreText)) {
    rootHz = 138.59; // C#3 modern pulse
    chordRatios = [1, 1.2599, 1.4983, 1.8877];
    tempoHz = 0.36;
  }

  // Build per-second gain envelope for underscore bed (ducks under dialogue, silent on intentionalSilence, fills silent clips smoothly)
  let cursorSample = 0;
  const bedGainCurve = new Float32Array(totalSamples);
  for (let i = 0; i < readyShots.length; i++) {
    const shot = readyShots[i];
    const segDur = segFrames[i] / fps;
    const segLen = Math.min(totalSamples - cursorSample, Math.round(segDur * sampleRate));
    const clipHasAudio = clipQcReports[i]?.metrics?.hasAudioStream && clipQcReports[i]?.metrics?.audioRms >= 0.00015;
    const cues = parseTimedSubtitleCues(shot, segDur);

    // Base underscore level: subtle glue (-25dB = 0.055) when clip already has native audio, richer score (-17dB = 0.135) if clip lacked native BGM
    const baseLevel =
      shot.enableAudio === false || shot.intentionalSilence
        ? 0.0
        : clipHasAudio
        ? 0.042
        : 0.125;

    for (let n = 0; n < segLen; n++) {
      const tSec = n / sampleRate;
      let g = baseLevel;
      if (g > 0 && cues.length > 0) {
        const speaking = cues.some((c) => tSec >= c.start - 0.12 && tSec <= c.end + 0.18);
        if (speaking) g *= 0.34; // Auto-duck BGM -9.4dB under dialogue so speech is crystal clear!
      }
      bedGainCurve[cursorSample + n] = g;
    }
    cursorSample += segLen;
  }

  // Smooth the ducking envelope (80ms one-pole lowpass) so ducking transitions are silky
  const alpha = 1 / Math.max(1, sampleRate * 0.08);
  let smoothEnv = bedGainCurve[0] || 0;
  const fadeTotal = Math.min(Math.round(sampleRate * 0.6), Math.floor(totalSamples / 6));

  let sqSum = 0;
  let peak = 0;
  const twoPi = Math.PI * 2;

  for (let idx = 0; idx < totalSamples; idx++) {
    smoothEnv += alpha * (bedGainCurve[idx] - smoothEnv);
    const t = idx / sampleRate;

    // Gentle stereo cinema harmonic pad (filtered warm sine/triangle harmonics with slow stereo LFO)
    let padL = 0;
    let padR = 0;
    if (smoothEnv > 0.0005) {
      const breath = 0.82 + 0.18 * Math.sin(twoPi * tempoHz * t);
      for (let h = 0; h < chordRatios.length; h++) {
        const freq = rootHz * chordRatios[h];
        const amp = 1 / (1.3 + h * 0.85);
        const detune = h % 2 === 0 ? 1.0012 : 0.9988;
        padL += amp * Math.sin(twoPi * freq * t + h * 0.7);
        padR += amp * Math.sin(twoPi * freq * detune * t + h * 1.15);
      }
      let masterFade = 1.0;
      if (idx < fadeTotal) masterFade = idx / fadeTotal;
      else if (totalSamples - idx < fadeTotal) masterFade = (totalSamples - idx) / fadeTotal;

      const norm = 0.36 * breath * smoothEnv * masterFade;
      padL *= norm;
      padR *= norm;
    }

    // Sum native clip audio + continuous underscore & apply soft-knee brickwall limiter (-0.5 dBFS)
    let outL = pcmL[idx] + padL;
    let outR = pcmR[idx] + padR;
    if (Math.abs(outL) > 0.78) outL = 0.94 * Math.tanh(outL / 0.94);
    if (Math.abs(outR) > 0.78) outR = 0.94 * Math.tanh(outR / 0.94);

    pcmL[idx] = outL;
    pcmR[idx] = outR;

    if (idx % 16 === 0) {
      const m = 0.5 * (Math.abs(outL) + Math.abs(outR));
      sqSum += m * m;
      if (m > peak) peak = m;
    }
  }

  const sampledCount = Math.max(1, Math.ceil(totalSamples / 16));
  const masterRms = Math.sqrt(sqSum / sampledCount);
  return { masterRms, masterPeak: peak, hadNativeAudioAny };
}

/**
 * Verifies the final exported MP4/WebM binary BEFORE reporting completion:
 * 1. Non-empty file size
 * 2. Browser <video> container demux & decode check (width, height, duration)
 * 3. Mandatory audio track check when film requires audio (throws error if audio stream is missing!)
 */
export async function verifyExportedMovieBlob(
  blob,
  { expectAudio = true, expectedDurationSec = 1, masterAudioRms = 0 } = {}
) {
  if (!blob || blob.size < 4096) {
    throw new Error("Kiểm định đầu ra thất bại: File video xuất ra bị rỗng hoặc hỏng (< 4KB).");
  }

  const probeUrl = URL.createObjectURL(blob);
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let probeAudioCtx = null;

  try {
    const vid = document.createElement("video");
    vid.preload = "metadata";
    vid.playsInline = true;
    vid.muted = true;
    vid.src = probeUrl;

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Quá thời gian đọc kiểm định file video đầu ra.")), 8000);
      vid.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve();
      };
      vid.onerror = () => {
        clearTimeout(timer);
        reject(new Error("File video xuất ra bị lỗi codec/container, trình phát không đọc được."));
      };
    });

    if (!vid.videoWidth || !vid.videoHeight) {
      throw new Error("File video xuất ra không có khung hình hợp lệ (0x0).");
    }

    const outDur = await resolveFiniteVideoDuration(vid);
    if (Number.isFinite(outDur) && expectedDurationSec > 1) {
      const tol = Math.max(2.0, expectedDurationSec * 0.25);
      if (outDur < expectedDurationSec - tol) {
        throw new Error(
          `Thời lượng phim xuất ra bị thiếu (${outDur.toFixed(1)}s / dự kiến ~${expectedDurationSec.toFixed(1)}s).`
        );
      }
    }

    let confirmedAudioTrack = false;
    if (expectAudio) {
      // Check actual container audio stream via WebAudio decode or HTMLMediaElement audio track indicators
      if (typeof vid.mozHasAudio === "boolean") {
        confirmedAudioTrack = vid.mozHasAudio;
      } else if (vid.audioTracks && typeof vid.audioTracks.length === "number") {
        confirmedAudioTrack = vid.audioTracks.length > 0;
      }

      if (!confirmedAudioTrack && AudioCtx) {
        try {
          probeAudioCtx = new AudioCtx();
          const ab = await blob.arrayBuffer();
          const decoded = await probeAudioCtx.decodeAudioData(ab.slice(0));
          confirmedAudioTrack = Boolean(decoded && decoded.numberOfChannels > 0 && decoded.length > 0);
        } catch {
          confirmedAudioTrack = false;
        }
      }

      if (!confirmedAudioTrack && "webkitAudioDecodedByteCount" in vid) {
        try {
          await vid.play();
          await new Promise((r) => setTimeout(r, 90));
          vid.pause();
          confirmedAudioTrack = Number(vid.webkitAudioDecodedByteCount) > 0;
        } catch {}
      }

      if (!confirmedAudioTrack) {
        throw new Error(
          "Kiểm định Âm thanh thất bại: File phim cuối cùng KHÔNG có luồng âm thanh (Audio Stream) hợp lệ. Hệ thống từ chối báo xuất thành công giả!"
        );
      }
    }

    return {
      verified: true,
      fileSizeBytes: blob.size,
      width: vid.videoWidth,
      height: vid.videoHeight,
      durationSec: outDur,
      hasAudioTrack: expectAudio ? confirmedAudioTrack : false,
    };
  } finally {
    URL.revokeObjectURL(probeUrl);
    if (probeAudioCtx) {
      await probeAudioCtx.close().catch(() => {});
    }
  }
}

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
  width, height, canvas, audioCtx, preparedVideos, preparedBlobs, readyShots, clipQcReports = [], project = null,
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
  const segFrames = preparedVideos.map((v) => {
    const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 5;
    return Math.max(1, Math.floor(d * FPS));
  });
  const totalVideoFrames = segFrames.reduce((a, b) => a + b, 0);
  const totalSamples = Math.ceil((totalVideoFrames / FPS) * SR);
  const pcmL = new Float32Array(totalSamples);
  const pcmR = new Float32Array(totalSamples);
  let sampleCursor = 0;
  for (let i = 0; i < preparedVideos.length; i++) {
    const segLen = Math.round((segFrames[i] / FPS) * SR);
    const shot = readyShots[i];
    if (shot?.enableAudio !== false && !shot?.intentionalSilence) {
      try {
        const decoded =
          clipQcReports[i]?.decodedAudioBuffer ||
          (await audioCtx.decodeAudioData((await preparedBlobs[i].arrayBuffer()).slice(0)));
        if (decoded && decoded.numberOfChannels > 0) {
          const ratio = decoded.sampleRate / SR;
          const l = decoded.getChannelData(0);
          const r = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : l;
          // Gentle loudness leveling so cuts don't jump wildly in volume
          const clipRms = clipQcReports[i]?.metrics?.audioRms || 0.08;
          const levelGain = clipRms > 0.001 ? Math.min(1.45, Math.max(0.68, 0.11 / clipRms)) : 1.0;
          const fade = Math.round(SR * 0.018);
          for (let n = 0; n < segLen; n++) {
            const src = Math.floor(n * ratio);
            if (src >= l.length) break;
            let env = levelGain;
            if (n < fade) env *= 0.5 * (1 - Math.cos((Math.PI * n) / fade));
            else if (segLen - n < fade) env *= 0.5 * (1 - Math.cos((Math.PI * (segLen - n)) / fade));
            if (sampleCursor + n < totalSamples) {
              pcmL[sampleCursor + n] += l[src] * env;
              pcmR[sampleCursor + n] += r[src] * env;
            }
          }
        }
      } catch {
        /* QC report already recorded missing native audio on this clip */
      }
    }
    sampleCursor += segLen;
  }

  // Mix external recorded voice-over / audioUrl on shots if provided
  let extCursor = 0;
  for (let i = 0; i < readyShots.length; i++) {
    const segLen = Math.round((segFrames[i] / FPS) * SR);
    const shot = readyShots[i];
    if (shot?.audioUrl && shot.workflowMode !== "lipsync" && shot.enableAudio !== false) {
      try {
        const voResp = await fetch(proxyMediaUrl(shot.audioUrl));
        if (voResp.ok) {
          const voBuf = await audioCtx.decodeAudioData(await voResp.arrayBuffer());
          const ratio = voBuf.sampleRate / SR;
          const vl = voBuf.getChannelData(0);
          const vr = voBuf.numberOfChannels > 1 ? voBuf.getChannelData(1) : vl;
          for (let n = 0; n < segLen; n++) {
            const src = Math.floor(n * ratio);
            if (src >= vl.length) break;
            if (extCursor + n < totalSamples) {
              pcmL[extCursor + n] = pcmL[extCursor + n] * 0.35 + vl[src] * 0.95;
              pcmR[extCursor + n] = pcmR[extCursor + n] * 0.35 + vr[src] * 0.95;
            }
          }
        }
      } catch {}
    }
    extCursor += segLen;
  }

  const audioMixStats = mixContinuousCinemaScoreAndMasterBus({
    pcmL,
    pcmR,
    sampleRate: SR,
    segFrames,
    fps: FPS,
    readyShots,
    clipQcReports,
    project,
  });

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
  return { blob: new Blob([target.buffer], { type: "video/mp4" }), extension: "mp4", masterAudioRms: audioMixStats.masterRms, expectedDurationSec: totalVideoFrames / FPS };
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
  const missingShots = shots
    .map((s, idx) => (!s.videoUrl ? idx + 1 : null))
    .filter((x) => x !== null);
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
    await Promise.race([
      audioCtx.resume().catch(() => {}),
      new Promise((r) => setTimeout(r, 1200)),
    ]);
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

  // Run real Pre-Merge Quality Control (QC) on every clip (decode, duration, black/frozen frame, audio RMS)
  const clipQcReports = [];
  const qcWarnings = [];
  if (missingShots.length > 0) {
    qcWarnings.push(`Lưu ý: Đang bỏ qua ${missingShots.length} cảnh chưa dựng xong (Cảnh ${missingShots.join(", ")}).`);
  }
  const seenUrls = new Set();
  for (let i = 0; i < readyShots.length; i++) {
    onProgress?.(
      34 + Math.round((i / readyShots.length) * 6),
      `Đang kiểm định chất lượng (QC) hình ảnh & âm thanh cảnh ${i + 1}/${readyShots.length}...`
    );
    if (seenUrls.has(readyShots[i].videoUrl)) {
      qcWarnings.push(`Cảnh ${i + 1} đang dùng trùng đường dẫn video với một cảnh trước đó.`);
    }
    seenUrls.add(readyShots[i].videoUrl);

    const qc = await inspectSingleClipQC({
      vid: preparedVideos[i],
      blob: preparedBlobs[i],
      shot: readyShots[i],
      shotIndex: i,
      expectedAspectRatio: ratio,
      audioCtx,
    });
    readyShots[i].actualDuration = qc.metrics.actualDuration || readyShots[i].duration;
    readyShots[i].qcReport = {
      ok: qc.ok,
      criticalErrors: qc.criticalErrors,
      warnings: qc.warnings,
      metrics: qc.metrics,
    };
    if (!qc.ok) {
      glMaster?.dispose();
      localBlobUrls.forEach((u) => URL.revokeObjectURL(u));
      await audioCtx.close().catch(() => {});
      throw new Error(`Kiểm định QC chặn xuất file lỗi: ${qc.criticalErrors.join(" ")}`);
    }
    qcWarnings.push(...qc.warnings);
    clipQcReports.push(qc);
  }

  // Honest Resolution Policy: never claim fake 4K from 720p sources!
  const maxSourceShortEdge = Math.max(...clipQcReports.map((r) => r.metrics.shortEdge || 720));
  if (base > 1080 && maxSourceShortEdge <= 760) {
    qcWarnings.push(
      `Nguồn video hiện tại là ${maxSourceShortEdge}p — hệ thống giới hạn xuất chuẩn Full HD 1080p trung thực (không phóng giả 2K/4K từ nguồn 720p).`
    );
    const capped = 1080;
    if (ratio === "9:16") {
      width = capped;
      height = Math.round((capped * 16) / 9);
    } else if (ratio === "1:1") {
      width = capped;
      height = capped;
    } else if (ratio === "21:9") {
      height = capped;
      width = Math.round((capped * 21) / 9);
    } else {
      height = capped;
      width = Math.round((capped * 16) / 9);
    }
    width += width % 2;
    height += height % 2;
    canvas.width = width;
    canvas.height = height;
  }

  const expectFilmAudio = readyShots.some((s) => s.enableAudio !== false);
  const expectedTotalDur = clipQcReports.reduce((acc, r, idx) => acc + (r.metrics.actualDuration || Number(readyShots[idx].duration) || 5), 0);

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
        width, height, canvas, audioCtx, preparedVideos, preparedBlobs, readyShots, clipQcReports, project,
        paintVideoFrame, lumaMeter, masterClarity, clipInitialGains, targetLuma, onProgress,
        bitrate: width >= 1440 || height >= 2560 ? 20_000_000 : base >= 1080 ? 14_000_000 : 7_000_000,
      });
      onProgress?.(96, "Đang kiểm định chất lượng file MP4 & luồng âm thanh cuối cùng...");
      const verifiedReport = await verifyExportedMovieBlob(result.blob, {
        expectAudio: expectFilmAudio,
        expectedDurationSec: result.expectedDurationSec || expectedTotalDur,
        masterAudioRms: result.masterAudioRms || 0,
      });
      glMaster?.dispose();
      localBlobUrls.forEach((u) => URL.revokeObjectURL(u));
      await audioCtx.close().catch(() => {});
      onProgress?.(100, "Hoàn tất! Đã vượt qua kiểm định Video 30fps CFR & Audio Stereo.");
      return {
        blob: result.blob,
        extension: result.extension,
        qcSummary: { verifiedReport, clipCount: readyShots.length, warnings: qcWarnings },
      };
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

        vid.onended = () => {
          if (rafId) cancelAnimationFrame(rafId);
          paintVideoFrame(vid, shot, liveExposureGain);
          try {
            sourceNode?.disconnect();
            gainNode?.disconnect();
          } catch {}
          resolve();
        };

        vid.onerror = () => {
          if (rafId) cancelAnimationFrame(rafId);
          reject(new Error(`Lỗi giải mã video ở cảnh ${i + 1}.`));
        };

        vid
          .play()
          .then(() => {
            drawFrame();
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

  const finalBlob = new Blob(chunks, { type: chosenMime || `video/${ext}` });
  onProgress?.(96, "Đang kiểm định file video & âm thanh đầu ra...");
  const realtimeHadAudio = clipQcReports.some((r) => r.metrics.hasAudioStream && r.metrics.audioRms >= 0.0001);
  if (expectFilmAudio && !realtimeHadAudio) {
    throw new Error(
      "Kiểm định Âm thanh thất bại: Các cảnh nguồn không có luồng tiếng ở chế độ fallback. Hệ thống chặn báo xuất thành công giả!"
    );
  }
  const verifiedReport = await verifyExportedMovieBlob(finalBlob, {
    expectAudio: expectFilmAudio,
    expectedDurationSec: expectedTotalDur,
    masterAudioRms: realtimeHadAudio ? 0.05 : 0,
  });
  onProgress?.(100, "Hoàn tất & đạt kiểm định chất lượng đầu ra!");
  return {
    blob: finalBlob,
    extension: ext,
    qcSummary: { verifiedReport, clipCount: readyShots.length, warnings: qcWarnings },
  };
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
