/**
 * Smart KIXA Model Schema Analyzer, @-Mention Translator & Payload Builder
 * Dynamically adapts short-film shots to all 390+ heterogeneous KIXA servers (SVs),
 * with first-class priority for ultra-budget Muse 70đ (muse-video-2-sv1 & sibling Muse SVs).
 */

export const WORKFLOW_MODES = [
  { id: "multi_ref", label: "Khoá Kép NV & Bối Cảnh Chuẩn TQ (Multi-Ref)" },
  { id: "extend", label: "Nối Tiếp Liền Mạch Từ Video Trước (Extend)" },
  { id: "i2v", label: "Từ Ảnh Mở Đầu (First Frame / I2V)" },
  { id: "start_end", label: "Nối Mượt Đầu – Cuối (Start & End Frame)" },
  { id: "lipsync", label: "Nhân Vật Thoại Khớp Môi (Lip-Sync)" },
  { id: "t2v", label: "Từ Mô Tả Văn Bản (Text-to-Video)" },
];

export const DEFAULT_CN_CONTINUITY_TAG =
  "4K超清商业短剧画质，全局均匀恒定曝光严禁忽明忽暗，全片亮度与色温严格锁定一致，深景深高锐度背景建筑与陈设边缘清晰锐利，无暗角无噪点无频闪，电影级丝滑平稳运镜，动态自然起幅无卡顿";

export const DEFAULT_CN_NEGATIVE_PROMPT =
  "忽明忽暗, 曝光跳变, 画面闪烁, 局部过暗, 死黑阴影, 过曝高光, 背景模糊失焦, 噪点颗粒, 四周暗角, 镜头抖动, 卡顿跳帧";

export function detectMentionStyle(model) {
  const fullDesc = (model?.params || []).map((p) => p.description || "").join(" ");
  if (/@Ảnh\s*1/i.test(fullDesc)) {
    return { imagePrefix: "@Ảnh ", videoPrefix: "@Video ", audioPrefix: "@Âm thanh " };
  }
  if (/@image1/.test(fullDesc)) {
    return { imagePrefix: "@image", videoPrefix: "@video", audioPrefix: "@audio" };
  }
  return { imagePrefix: "@Image", videoPrefix: "@Video", audioPrefix: "@Audio" };
}

export function analyzeModelCapabilities(model) {
  const params = model?.params || [];
  const paramMap = new Map(params.map((p) => [p.name, p]));
  const titleText = `${model?.name || ""} ${model?.label || ""} ${(model?.tags || []).join(" ")}`.toLowerCase();
  const fullDesc = params.map((p) => p.description || "").join(" ").toLowerCase();

  const isImage =
    model?.output === "image" ||
    model?.family === "image" ||
    model?.id?.includes("muse-image") ||
    model?.family_name?.toLowerCase().includes("ảnh");

  const hasImageUrls =
    (paramMap.has("image_urls") && Boolean(paramMap.get("image_urls")?.multiple)) ||
    (paramMap.has("reference_image_urls") && Boolean(paramMap.get("reference_image_urls")?.multiple));
  const hasSingleImage = paramMap.has("image_url") || paramMap.has("p_image_url");
  const hasEndImage =
    paramMap.has("end_image_url") ||
    paramMap.has("last_frame_url") ||
    (hasImageUrls && (fullDesc.includes("khung cuối") || titleText.includes("frames") || titleText.includes("start & end")));

  const isLipSync =
    titleText.includes("khớp môi") ||
    titleText.includes("lip") ||
    (paramMap.has("audio_urls") && paramMap.get("audio_urls")?.required && paramMap.has("image_urls"));

  const modeParam = paramMap.get("mode");
  const modeValues = new Set((modeParam?.options || []).map((o) => String(o.value)));

  const audioParam = paramMap.get("audio");
  const hasNativeAudio =
    Boolean(audioParam) ||
    Boolean(model?.spec?.audio) ||
    titleText.includes("có âm thanh") ||
    titleText.includes("có tiếng");

  const acceptsAudioRef =
    paramMap.has("audio_urls") ||
    paramMap.has("ref_audio_urls") ||
    paramMap.has("audio_url") ||
    paramMap.has("audio_file_urls");

  const supportsExtend =
    modeValues.has("extend") ||
    (paramMap.has("video_url") && (fullDesc.includes("kéo dài") || fullDesc.includes("extend")));

  return {
    isImage,
    supportsMultiRef:
      hasImageUrls &&
      !isLipSync &&
      (!hasEndImage ||
        modeValues.has("ref") ||
        paramMap.has("last_frame_url") ||
        (paramMap.get("image_urls")?.max_files || paramMap.get("reference_image_urls")?.max_files || 10) > 2),
    supportsI2V: hasSingleImage || hasImageUrls || modeValues.has("i2v"),
    supportsStartEnd: hasEndImage,
    supportsExtend,
    isLipSync,
    hasNativeAudio,
    acceptsAudioRef,
    mentionStyle: detectMentionStyle(model),
  };
}

/**
 * Estimates shot cost locally from the model's pricing table when live `/estimate` hasn't been called yet.
 * Handles Muse Video 2 SV1's per-second pricing accurately (e.g. 3s = 70đ, 5s = 120đ, 8s = 190đ, 10s = 230đ).
 */
export function estimateLocalShotCost(shot, model) {
  if (!model) return 0;
  if (shot?.estimatedCost) return shot.estimatedCost;

  const dur = Number(shot?.duration) || 5;
  const items = model?.pricing?.items || [];

  if (model.id === "muse-video-2-sv1" && (!shot?.quality || shot.quality === "720p")) {
    // Exact Muse SV1 base curve: 3s=70, 5s=120, 8s=190, 10s=230, 12s=270, 15s=340 (~23.33đ/s)
    const exactItem = items.find((it) => it.label === `${dur}s`);
    if (exactItem?.price) return exactItem.price;
    return Math.max(70, Math.round((dur * 70) / 3 / 10) * 10);
  }

  if (items.length > 0) {
    const matched = items.find((it) => String(it.label).includes(`${dur}s`));
    if (matched?.price) return matched.price;
  }

  return model.price_from || 0;
}

export function pickRecommendedModelId(workflowMode, preset = "muse_70d", models = []) {
  const videoModels = (models || []).filter((m) => !analyzeModelCapabilities(m).isImage);
  if (!videoModels.length) return "muse-video-2-sv1";

  const byId = new Map(videoModels.map((m) => [m.id, m]));
  const pickFirstAvailable = (candidates, predicate) => {
    for (const id of candidates) {
      if (byId.has(id)) return id;
    }
    const found = videoModels
      .filter(predicate)
      .sort((a, b) => (a.price_from || 999999) - (b.price_from || 999999))[0];
    return found ? found.id : videoModels[0].id;
  };

  if (workflowMode === "lipsync") {
    return pickFirstAvailable(["minimax-h3-sv1"], (m) => analyzeModelCapabilities(m).isLipSync);
  }

  // Muse 70đ Ultra-Budget Priority Mode (prioritizes Muse family even for Start-End via muse-video-2-sv4!)
  if (preset === "muse_70d" || preset === "budget") {
    if (workflowMode === "start_end") {
      return pickFirstAvailable(
        ["muse-video-2-sv4", "muse-video-2-sv9", "muse-video-2-sv10", "kling-4-0-sv2"],
        (m) => analyzeModelCapabilities(m).supportsStartEnd
      );
    }
    return pickFirstAvailable(
      [
        "muse-video-2-sv1",
        "muse-video-2-sv2",
        "muse-video-15s-site-sv2",
        "muse-video-2-sv3",
        "muse-video-2-sv4",
        "muse-video-2-sv40",
      ],
      (m) => m.family === "muse" || analyzeModelCapabilities(m).supportsMultiRef
    );
  }

  if (workflowMode === "start_end") {
    return pickFirstAvailable(
      ["kling-4-0-sv2", "minimax-h3-max-turbo-sv4", "muse-video-2-sv4", "kling-3-0-sv2"],
      (m) => analyzeModelCapabilities(m).supportsStartEnd
    );
  }

  if (preset === "cinema_audio") {
    return pickFirstAvailable(
      ["muse-video-2-sv1", "seedance-2-6-sv9", "seedance-2-6-sv12", "minimax-h3-max-turbo-sv4"],
      (m) => {
        const cap = analyzeModelCapabilities(m);
        return cap.hasNativeAudio && (cap.supportsMultiRef || cap.supportsI2V);
      }
    );
  }

  if (preset === "pro_multiref") {
    return pickFirstAvailable(
      ["wan-3-0-prime-sv3", "seedance-2-6-sv15", "kling-4-5-sv14", "seedance-2-6-sv1"],
      (m) => analyzeModelCapabilities(m).supportsMultiRef
    );
  }

  // Balanced
  return pickFirstAvailable(
    ["seedance-2-6-sv1", "muse-video-2-sv1", "seedance-2-6-sv2"],
    (m) => analyzeModelCapabilities(m).supportsMultiRef || analyzeModelCapabilities(m).supportsI2V
  );
}

export function findFallbackModel(failedModelId, models, workflowMode) {
  const current = models.find((m) => m.id === failedModelId);
  const candidates = models.filter((m) => {
    if (m.id === failedModelId) return false;
    const cap = analyzeModelCapabilities(m);
    if (cap.isImage) return false;
    if (workflowMode === "lipsync") return cap.isLipSync;
    if (workflowMode === "start_end") return cap.supportsStartEnd;
    if (workflowMode === "multi_ref") return cap.supportsMultiRef;
    return true;
  });

  if (current) {
    const sameVersion = candidates
      .filter((m) => m.version_id && m.version_id === current.version_id)
      .sort((a, b) => (a.price_from || 999999) - (b.price_from || 999999));
    if (sameVersion.length) return sameVersion[0];

    const sameFamily = candidates
      .filter((m) => m.family && m.family === current.family)
      .sort((a, b) => (a.price_from || 999999) - (b.price_from || 999999));
    if (sameFamily.length) return sameFamily[0];
  }

  return candidates.sort((a, b) => (a.price_from || 999999) - (b.price_from || 999999))[0] || null;
}

export function normalizeMentionsForModel(rawPrompt, mentionItems, model) {
  const style = detectMentionStyle(model);
  let text = String(rawPrompt || "").trim();

  text = text.replace(/@(?:Ảnh\s*|Image|image)(\d+)/g, (_, idx) => `${style.imagePrefix}${idx}`);
  text = text.replace(/@(?:Video\s*|video)(\d+)/g, (_, idx) => `${style.videoPrefix}${idx}`);
  text = text.replace(/@(?:Âm thanh\s*|Audio|audio)(\d+)/g, (_, idx) => `${style.audioPrefix}${idx}`);

  if (mentionItems.length > 0) {
    const missingBindings = [];
    mentionItems.forEach((item, i) => {
      const token = `${style.imagePrefix}${i + 1}`;
      if (!text.includes(token)) {
        missingBindings.push(`${token} là ${item.label}`);
      }
    });
    if (missingBindings.length > 0) {
      text = `${missingBindings.join(", ")}. ${text}`;
    }
  }
  return text.trim();
}

function chooseClosestOption(options, desiredValue) {
  if (!Array.isArray(options) || options.length === 0) return desiredValue;
  const values = options.map((o) => String(o.value));
  const desiredStr = String(desiredValue);
  if (values.includes(desiredStr)) return desiredStr;

  const desiredNum = Number(desiredValue);
  if (!Number.isNaN(desiredNum)) {
    const numericOpts = values
      .map((v) => ({ raw: v, num: Number(v.split("|")[0]) }))
      .filter((x) => !Number.isNaN(x.num));
    if (numericOpts.length > 0) {
      numericOpts.sort((a, b) => Math.abs(a.num - desiredNum) - Math.abs(b.num - desiredNum));
      return numericOpts[0].raw;
    }
  }
  return values[0];
}

function isParamActive(param, currentBody) {
  if (!param.only_if) return true;
  const depVal = currentBody[param.only_if.param];
  if (Array.isArray(param.only_if.in)) {
    return param.only_if.in.includes(depVal);
  }
  if (param.only_if.equals !== undefined) {
    return depVal === param.only_if.equals;
  }
  return true;
}

export function collectShotReferenceAssets(shot, project) {
  const refs = [];
  const chars = project?.characters || [];
  const locs = project?.locations || [];

  const isMultiRef = !shot.workflowMode || shot.workflowMode === "multi_ref";

  if (!isMultiRef && shot.startFrameUrl) {
    refs.push({ url: shot.startFrameUrl, label: "khung hình mở đầu", role: "start" });
  }

  for (const cTag of shot.characterTags || []) {
    const ch = chars.find((c) => c.tag === cTag);
    if (ch && ch.imageUrl) {
      refs.push({ url: ch.imageUrl, label: `nhân vật ${ch.name} (giữ đúng gương mặt & trang phục)`, role: "character" });
    }
  }

  if (shot.locationTag) {
    const loc = locs.find((l) => l.tag === shot.locationTag);
    if (loc && loc.imageUrl) {
      refs.push({ url: loc.imageUrl, label: `bối cảnh gốc cố định ${loc.name} (giữ nguyên không gian & ánh sáng)`, role: "location" });
    }
  }

  if (isMultiRef && shot.startFrameUrl) {
    refs.push({
      url: shot.startFrameUrl,
      label: "khung nối tiếp liền mạch từ cuối cảnh trước (giữ nguyên bố cục & vị trí)",
      role: "continuity_frame",
    });
  }

  if (shot.endFrameUrl) {
    refs.push({ url: shot.endFrameUrl, label: "khung hình kết thúc", role: "end" });
  }

  return refs;
}

export function buildKixaPayload({ shot, project, model, resolveHttpsUrl }) {
  if (!model) {
    throw new Error("Chưa chọn máy chủ KIXA cho cảnh này.");
  }

  const params = model.params || [];
  const paramMap = new Map(params.map((p) => [p.name, p]));
  const cap = analyzeModelCapabilities(model);
  const rawRefs = collectShotReferenceAssets(shot, project);
  const mapUrl = (u) => (u ? resolveHttpsUrl(u) : "");

  const allImageUrls = rawRefs.map((r) => mapUrl(r.url)).filter(Boolean);
  const startUrl = mapUrl(shot.startFrameUrl) || allImageUrls[0] || "";
  const endUrl = mapUrl(shot.endFrameUrl) || (allImageUrls.length > 1 ? allImageUrls[allImageUrls.length - 1] : startUrl);
  const audioUrl = mapUrl(shot.audioUrl);
  const extendVideoUrl = mapUrl(shot.extendVideoUrl || "");

  const body = { model: model.id };

  if (paramMap.has("mode")) {
    const modeOpts = (paramMap.get("mode").options || []).map((o) => o.value);
    let desiredMode = "t2v";
    if (shot.workflowMode === "extend" && extendVideoUrl && modeOpts.includes("extend")) {
      desiredMode = "extend";
    } else if (shot.workflowMode === "i2v" && startUrl && modeOpts.includes("i2v")) {
      desiredMode = "i2v";
    } else if (allImageUrls.length > 0 && modeOpts.includes("ref")) {
      desiredMode = "ref";
    } else if (startUrl && modeOpts.includes("i2v")) {
      desiredMode = "i2v";
    } else if (modeOpts.includes("t2v")) {
      desiredMode = "t2v";
    } else {
      desiredMode = modeOpts[0];
    }
    body.mode = desiredMode;
  }

  const mentionRefs =
    cap.supportsMultiRef && (!body.mode || body.mode === "ref")
      ? rawRefs.filter((r) => Boolean(mapUrl(r.url)))
      : [];

  const activeLoc = shot.locationTag
    ? (project?.locations || []).find((l) => l.tag === shot.locationTag)
    : project?.locations?.[0];

  const parts = [];
  if (project?.visualStyle) parts.push(`[Phong cách: ${project.visualStyle}]`);
  if (activeLoc && (activeLoc.name || activeLoc.atmosphere)) {
    parts.push(`[Bối cảnh cố định xuyên suốt: ${activeLoc.name}${activeLoc.atmosphere ? ` — ${activeLoc.atmosphere}` : ""}]`);
  }
  if (project?.sceneContinuityAnchor) {
    parts.push(`[Khoá không gian & trục máy: ${project.sceneContinuityAnchor}]`);
  }
  if (shot.camera) parts.push(`[Góc máy: ${shot.camera}]`);
  if (shot.actionPrompt) parts.push(shot.actionPrompt);
  if (shot.dialogue && shot.enableAudio !== false) parts.push(`Lời thoại: "${shot.dialogue}"`);
  if (shot.soundCue && shot.enableAudio !== false) parts.push(`Âm thanh: ${shot.soundCue}`);

  const useCnCinemaFormula = project?.cnPromptMode !== false;
  const rawAction = String(shot.actionPrompt || "");
  if (useCnCinemaFormula && !rawAction.includes("恒定曝光") && !rawAction.includes("电影级丝滑")) {
    const cnTag = (shot.cnCinemaTag || DEFAULT_CN_CONTINUITY_TAG).trim();
    if (cnTag) parts.push(`[${cnTag}]`);
  }

  const combinedPrompt = normalizeMentionsForModel(parts.join(" "), mentionRefs, model);

  for (const p of params) {
    if (p.name === "mode") continue;
    if (!isParamActive(p, body)) continue;
    if (Array.isArray(p.not_with) && p.not_with.some((conflictKey) => body[conflictKey] !== undefined)) {
      continue;
    }

    if (p.name === "prompt") {
      const maxLen = p.max || 10000;
      body.prompt = combinedPrompt.slice(0, maxLen) || "Cảnh phim điện ảnh cảm xúc";
      continue;
    }

    if (p.name === "aspect_ratio" || p.name === "p_aspect_ratio") {
      body[p.name] = chooseClosestOption(p.options, shot.aspectRatio || project?.aspectRatio || p.default || "16:9");
      continue;
    }

    if (p.name === "duration" || p.name === "p_duration") {
      const desiredDur = Number(shot.duration) || 3;
      if (p.type === "integer" || p.type === "number") {
        const min = p.min ?? 3;
        const max = p.max ?? 30;
        body[p.name] = Math.min(max, Math.max(min, Math.round(desiredDur)));
      } else {
        body[p.name] = chooseClosestOption(p.options, String(desiredDur));
      }
      continue;
    }

    if (p.name === "option") {
      const desiredRes = shot.quality || "1080p";
      const desiredDur = Number(shot.duration) || 4;
      const opts = (p.options || []).map((o) => String(o.value));
      const exact = opts.find((v) => v.includes(String(desiredDur)) && v.includes(desiredRes));
      body.option = exact || chooseClosestOption(p.options, p.default || opts[0]);
      continue;
    }

    if (p.name === "resolution" || p.name === "p_resolution") {
      const desiredQ = shot.quality || p.default || "720p";
      const opts = p.options || [];
      const matched = opts.find((o) => String(o.value).startsWith(desiredQ));
      body[p.name] = matched ? String(matched.value) : chooseClosestOption(opts, p.default || "720p");
      continue;
    }

    if (p.name === "upscale4k") {
      const qMap = { "720p": "goc", "1080p": "1080p", "2k": "2k", "4k": "4k" };
      const mapped = qMap[shot.quality] || p.default || "goc";
      body.upscale4k = chooseClosestOption(p.options, mapped);
      continue;
    }

    if (p.name === "audio") {
      const wantAudio = shot.enableAudio !== false;
      if (p.type === "boolean") {
        body.audio = wantAudio;
      } else if (p.type === "enum") {
        body.audio = chooseClosestOption(p.options, wantAudio ? "sound" : "none");
      }
      continue;
    }

    if (p.name === "image_mode") {
      const opts = (p.options || []).map((o) => o.value);
      if (shot.workflowMode === "start_end" && opts.includes("first_last")) {
        body.image_mode = "first_last";
      } else if (shot.workflowMode === "i2v" && opts.includes("first_frame")) {
        body.image_mode = "first_frame";
      } else if (opts.includes("reference")) {
        body.image_mode = "reference";
      }
      continue;
    }

    if (p.name === "ref_type") {
      body.ref_type = chooseClosestOption(p.options, p.default || "image");
      continue;
    }

    if (p.name === "negative_prompt") {
      const maxNeg = p.max || 1000;
      body.negative_prompt = (shot.negativePrompt || DEFAULT_CN_NEGATIVE_PROMPT).slice(0, maxNeg);
      continue;
    }

    if (p.type === "file_url") {
      if (p.name === "image_urls" || p.name === "reference_image_urls") {
        const maxFiles = p.max_files || 10;
        let list = allImageUrls.slice(0, maxFiles);
        if (cap.isLipSync && list.length > 1) {
          list = [list[0]];
        } else if (cap.supportsStartEnd && maxFiles <= 2 && startUrl && endUrl) {
          list = [startUrl, endUrl];
        }
        if (list.length > 0) {
          body[p.name] = p.multiple === false ? list[0] : list;
        }
        continue;
      }

      if (p.name === "image_url" || p.name === "p_image_url") {
        if (startUrl) body[p.name] = startUrl;
        continue;
      }

      if (p.name === "end_image_url" || p.name === "last_frame_url") {
        if (shot.workflowMode === "start_end" && endUrl) {
          body[p.name] = endUrl;
        }
        continue;
      }

      if (p.name === "video_url" && extendVideoUrl) {
        body[p.name] = p.multiple ? [extendVideoUrl] : extendVideoUrl;
        continue;
      }

      if (
        (p.name === "audio_urls" ||
          p.name === "ref_audio_urls" ||
          p.name === "audio_file_urls" ||
          p.name === "audio_url") &&
        audioUrl
      ) {
        body[p.name] = p.multiple ? [audioUrl] : audioUrl;
        continue;
      }
    }

    if (p.required && body[p.name] === undefined && p.default !== undefined && p.default !== null) {
      body[p.name] = p.default;
    }
  }

  return body;
}
