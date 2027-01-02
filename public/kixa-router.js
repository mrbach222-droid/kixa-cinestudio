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
  "忽明忽暗, 曝光跳变, 画面闪烁, 局部过暗, 死黑阴影, 过曝高光, 背景模糊失焦, 噪点颗粒, 四周暗角, 镜头抖动, 卡顿跳帧, 杂乱环境噪音, 刺耳音效, 配乐中断, 忽有忽无背景音乐, 产品变形, 商标文字扭曲模糊";

export const BGM_PRESET_CATALOG = {
  auto: {
    label: "Tự động đồng nhất theo phim (Chỉ Nhạc nền BGM + Thoại)",
    vi: "Nhạc nền điện ảnh (Background Music) êm dịu giàu cảm xúc, giữ cùng một giai điệu và nhịp độ ổn định xuyên suốt",
    cn: "柔和连贯的电影级情感背景音乐BGM，全片同曲风同节奏稳定伴奏",
  },
  emotional_piano: {
    label: "Piano & Violin sâu lắng ấm áp (72 BPM · Cảm động / Tâm lý)",
    vi: "Nhạc nền Piano mộc & Strings (Violin/Cello) ấm áp sâu lắng 72 BPM ngân vang đều đặn",
    cn: "72BPM温暖深情钢琴与大提琴弦乐背景音乐BGM，旋律连贯柔和",
  },
  healing_acoustic: {
    label: "Guitar Acoustic chữa lành đời thường (84 BPM · Đời thường / Ý nghĩa)",
    vi: "Nhạc nền Guitar Acoustic mộc mạc ấm áp chữa lành 84 BPM nhẹ nhàng xuyên suốt",
    cn: "84BPM温暖治愈木吉他原声背景音乐BGM，干净舒缓连贯",
  },
  drama_cinematic: {
    label: "Nhạc Drama kịch tính cuốn hút (96 BPM · Hệ thống / Nghịch tập)",
    vi: "Nhạc nền Drama hiện đại kịch tính cuốn hút 96 BPM (Strings & Synth nhịp nhàng)",
    cn: "96BPM现代都市短剧悬念张力背景配乐BGM，节奏稳定连贯",
  },
  ancient_guzheng: {
    label: "Cổ phong Đàn tranh & Sáo trúc (80 BPM · Xuyên không / Cổ trang)",
    vi: "Nhạc nền Cổ phong Đàn tranh & Sáo trúc thanh tao 80 BPM ngân vang xuyên suốt",
    cn: "80BPM唯美古风古筝与竹笛背景配乐BGM，悠扬连贯不断",
  },
  luxury_commercial: {
    label: "Chill Luxury sang trọng tinh tế (108 BPM · TVC Quảng cáo Sản phẩm)",
    vi: "Nhạc nền Commercial Chill Luxury & Future Bass sang trọng tinh tế 108 BPM chuẩn TVC quốc tế",
    cn: "108BPM高级商业TVC广告轻奢电子律动背景音乐BGM，质感时尚连贯",
  },
  energetic_viral: {
    label: "Beat Pop/TikTok bắt tai năng lượng (122 BPM · Highlight / Chốt đơn)",
    vi: "Nhạc nền Beat Pop/Electronic trẻ trung bắt tai năng lượng cao 122 BPM cuốn hút",
    cn: "122BPM时尚动感流行节拍商业背景音乐BGM，节奏明快持续不断",
  },
  bgm_only_no_voice: {
    label: "Chỉ Nhạc Nền BGM xuyên suốt (Tắt lời thoại · Highlight thuần hình & nhạc)",
    vi: "Nhạc nền Background Music chủ đạo sang trọng cuốn hút phát liên tục từ đầu đến cuối",
    cn: "高级质感纯背景音乐BGM从头到尾持续稳定播放，纯音乐无人声",
  },
};

const MUSIC_KEYWORD_RE = /(nhạc|bgm|background music|piano|guitar|violin|cello|acoustic|melody|beat|synth|đàn|sáo|giai điệu|chill|lofi|lo-fi|ambient pad|strings)/i;

export function resolveUnifiedBgmSpec(shot, project) {
  const presetKey = project?.bgmPreset || "auto";
  const preset = BGM_PRESET_CATALOG[presetKey] || BGM_PRESET_CATALOG.auto;
  const projectTheme = String(project?.bgmTheme || "").trim();
  const rawCue = String(shot?.soundCue || "").trim();

  let vi = preset.vi;
  if (presetKey !== "auto" && presetKey !== "bgm_only_no_voice") {
    vi = preset.vi;
  } else if (projectTheme && MUSIC_KEYWORD_RE.test(projectTheme)) {
    vi = projectTheme;
  } else if (rawCue && MUSIC_KEYWORD_RE.test(rawCue)) {
    // Strip common noisy foley phrases if mixed into legacy soundCue
    vi = rawCue
      .replace(/tiếng\s+(mưa|gió|bước chân|còi xe|ồn|sột soạt|màn trập|lách cách|đóng cửa|mở cửa)[^,.+]*/gi, "")
      .replace(/^[\s,+;-]+|[\s,+;-]+$/g, "")
      .trim() || preset.vi;
  } else if (project?.projectKind === "product_ad") {
    vi = BGM_PRESET_CATALOG.luxury_commercial.vi;
  }

  const cn =
    presetKey !== "auto"
      ? preset.cn
      : project?.projectKind === "product_ad"
      ? BGM_PRESET_CATALOG.luxury_commercial.cn
      : preset.cn;

  return { vi, cn, forceNoVoice: presetKey === "bgm_only_no_voice" };
}

export function buildCleanAudioPromptBlock(shot, project) {
  if (shot?.enableAudio === false) return "";
  const { vi, cn, forceNoVoice } = resolveUnifiedBgmSpec(shot, project);
  const dialogue = forceNoVoice ? "" : String(shot?.dialogue || "").trim();
  const hasSystemPing = /\[ting!/i.test(dialogue);
  const pingHintVi = hasSystemPing ? " (kèm âm báo '[Ting!]' điện tử trong trẻo nhẹ nhàng)" : "";

  if (dialogue) {
    return `[Âm thanh chuẩn Studio — CHỈ NHẠC NỀN & LỜI THOẠI: Duy trì xuyên suốt bản ${vi} êm ái đều đặn từ giây đầu đến giây cuối làm nền tôn Giọng lời thoại tiếng Việt rõ nét truyền cảm${pingHintVi}: "${dialogue}". Tuyệt đối KHÔNG tiếng ồn môi trường, KHÔNG tạp âm hiệu ứng lởm khởm, KHÔNG ngắt nhạc nền] [音频严格锁定：仅保留全程持续稳定的背景音乐BGM伴奏（${cn}）+ 清晰自然纯净人声对白两轨，严禁任何杂乱环境噪音、脚步声、风声或突兀音效，确保BGM从第一秒到最后一秒连贯不断]`;
  }

  return `[Âm thanh chuẩn Studio — CHỈ NHẠC NỀN BGM: Phát liên tục đều đặn bản ${vi} từ giây đầu tiên đến giây cuối cùng; KHÔNG lời thoại, tuyệt đối KHÔNG tiếng ồn môi trường, KHÔNG tạp âm sột soạt, KHÔNG bị mất nhạc] [音频严格锁定：全程从第一秒到最后一秒持续稳定播放背景音乐BGM（${cn}），无人声对白，严禁任何杂乱环境噪音与突兀音效，严禁配乐中断或空白静音]`;
}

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


/* ======================== PHASE C & D: CHARACTER CONSISTENCY, 7-LAYER AUDIO & SMART MODEL ROUTER ======================== */

/**
 * Builds an immutable, canonical Identity + Costume Lock string from the 14-field Character Bible
 * so a character's face, age, hair, proportions, and outfit are NEVER described inconsistently across scenes.
 */
export function buildCanonicalCharacterLock(ch) {
  if (!ch) return "";
  if (ch.isProduct) {
    return `${ch.name}: giữ nguyên 100% thiết kế, tỷ lệ, màu sắc, nhãn chữ, logo & chất liệu gốc (${ch.appearance || ch.imagePrompt || ""})`;
  }
  const structured = [
    ch.ageAppearance,
    ch.facialIdentity,
    ch.hairstyle ? `tóc ${ch.hairstyle}${ch.hairColor ? " màu " + ch.hairColor : ""}` : "",
    ch.skinAppearance,
    ch.bodyProportions,
    ch.clothing ? `mặc cố định ${ch.clothing}` : "",
    ch.accessories && !/^không$/i.test(ch.accessories) ? `phụ kiện ${ch.accessories}` : "",
  ]
    .map((x) => String(x || "").trim())
    .filter(Boolean);

  if (structured.length >= 2) {
    return `${ch.name} (${structured.join(", ")})`;
  }
  return `${ch.name} (${String(ch.appearance || ch.imagePrompt || "giữ nguyên gương mặt & trang phục").trim()})`;
}

/**
 * Builds the 7-Layer Cinema Audio prompt block (Dialogue, Voice-Over, BGM, Ambient, Foley, SFX, Intentional Silence)
 * with consistent per-character voiceIdentity and strict anti-hallucinated-speech rule.
 */
export function buildSevenLayerAudioPrompt(shot, project) {
  if (shot?.enableAudio === false) return "";
  const ad = shot?.audioDesign && typeof shot.audioDesign === "object" ? shot.audioDesign : null;
  const isSilent = Boolean(shot?.intentionalSilence || ad?.intentionalSilence);

  if (isSilent) {
    const quietAmb = ad?.ambient || "tiếng không gian tĩnh lặng nghẹt thở rất khẽ";
    return `[Âm thanh điện ảnh — Khoảng lặng có chủ đích: Tạm ngưng nhạc nền, chỉ giữ ${quietAmb}, hoàn toàn KHÔNG có lời thoại]`;
  }

  // If project does NOT have structured 7-layer audioDesign (legacy project), preserve existing clean BGM + dialogue behavior
  if (!ad && !shot?.voiceOver) {
    return buildCleanAudioPromptBlock(shot, project);
  }

  const chars = project?.characters || [];
  const activeVoices = (shot?.characterTags || [])
    .map((t) => chars.find((c) => c.tag === t))
    .filter((c) => c && c.voiceIdentity)
    .map((c) => `${c.name}: giọng ${c.voiceIdentity}`)
    .join("; ");

  const segments = [];
  const dialogue = String(shot?.dialogue || "").trim();
  const voiceOver = String(shot?.voiceOver || ad?.voiceOver || "").trim();

  if (dialogue) {
    segments.push(
      `Lời thoại khớp đúng nhân vật trên hình${activeVoices ? ` (${activeVoices})` : ""}: "${dialogue}" (không tự thêm thoại ngoài kịch bản)`
    );
  } else if (!voiceOver) {
    segments.push("Không có lời thoại (cấm tự phát sinh tiếng người nói ngoài kịch bản)");
  }

  if (voiceOver) {
    segments.push(`Voice-over dẫn chuyện ấm rõ: "${voiceOver}"`);
  }
  if (ad?.ambient) segments.push(`Âm nền không gian: ${ad.ambient}`);
  if (ad?.foley) segments.push(`Tiếng động vật lý (Foley): ${ad.foley}`);
  if (ad?.sfx) segments.push(`Điểm nhấn âm thanh (SFX): ${ad.sfx}`);

  const bgmDesc = ad?.bgm || project?.filmBible?.bgmTheme || project?.bgmTheme || "";
  if (bgmDesc) {
    segments.push(
      dialogue || voiceOver
        ? `Nhạc nền tiết chế hạ nhẹ dưới lời thoại (không lấn thoại): ${bgmDesc}`
        : `Nhạc nền cảm xúc liền mạch: ${bgmDesc}`
    );
  }

  return segments.length ? `[Thiết kế Âm thanh Điện ảnh: ${segments.join(". ")}]` : "";
}

/**
 * Inspects whether a real KIXA model supports a given duration & aspect ratio based on its actual schema.
 */
export function inspectModelSchemaFit(model, desiredDuration = 8, desiredAspect = "9:16") {
  const params = model?.params || [];
  let maxSupportedDur = 10;
  let exactDurFit = false;
  let aspectSupported = true;
  let hasSeedParam = false;

  for (const p of params) {
    if (p.name === "seed") hasSeedParam = true;
    if (p.name === "duration" || p.name === "p_duration") {
      if (Array.isArray(p.options) && p.options.length) {
        const nums = p.options.map((o) => Number(String(o.value).split("|")[0])).filter((n) => !Number.isNaN(n));
        if (nums.length) {
          maxSupportedDur = Math.max(...nums);
          exactDurFit = nums.some((n) => Math.abs(n - desiredDuration) <= 1);
        }
      } else if (typeof p.max === "number") {
        maxSupportedDur = p.max;
        exactDurFit = desiredDuration >= (p.min ?? 1) && desiredDuration <= p.max;
      }
    }
    if ((p.name === "aspect_ratio" || p.name === "p_aspect_ratio") && Array.isArray(p.options) && p.options.length) {
      aspectSupported = p.options.some((o) => String(o.value) === desiredAspect);
    }
  }
  return { maxSupportedDur, exactDurFit, aspectSupported, hasSeedParam };
}

/**
 * Smart Video Model Router (PHẦN 6 & PHẦN 14):
 * Selects the optimal real KIXA video server per shot based on:
 * - Actual reference requirements (Multi-Ref vs I2V vs Start-End vs LipSync vs T2V)
 * - Native audio need (dialogue / voice-over scenes strongly prefer native-audio servers)
 * - Duration & aspect ratio schema compatibility
 * - Budget tier ("economy" / "muse_70d", "auto_smart", "cinema_pro")
 * - Family consistency lock (keeps shots within the same visual model family unless specialized mode is required)
 */
export function selectOptimalModelForShot({
  shot,
  project,
  models = [],
  budgetTier = "auto_smart",
  preferredFamily = "",
}) {
  const videoModels = (models || []).filter((m) => {
    const cap = analyzeModelCapabilities(m);
    return !cap.isImage && m.output !== "text";
  });
  if (!videoModels.length) return "muse-video-2-sv1";

  const refs = collectShotReferenceAssets(shot, project);
  const needMultiRef = refs.length >= 2 && (!shot?.workflowMode || shot.workflowMode === "multi_ref");
  const needI2V = refs.length === 1 || shot?.workflowMode === "i2v";
  const needStartEnd = shot?.workflowMode === "start_end" && Boolean(shot?.startFrameUrl && shot?.endFrameUrl);
  const needLipSync = shot?.workflowMode === "lipsync" && Boolean(shot?.audioUrl);
  const hasSpeech = Boolean((shot?.dialogue || shot?.voiceOver || "").trim()) && shot?.enableAudio !== false;
  const desiredDur = Number(shot?.duration) || 8;
  const desiredAspect = shot?.aspectRatio || project?.aspectRatio || "9:16";
  const targetFam = preferredFamily || (budgetTier === "cinema_pro" ? "seedance" : "muse");

  let bestId = videoModels[0].id;
  let bestScore = -1e9;

  for (const m of videoModels) {
    const cap = analyzeModelCapabilities(m);
    const fit = inspectModelSchemaFit(m, desiredDur, desiredAspect);
    const estCost = estimateLocalShotCost({ ...shot, duration: desiredDur }, m) || m.price_from || 500;
    let score = 0;

    // Hard mode requirements
    if (needLipSync) {
      if (!cap.isLipSync) continue;
      score += 500;
    } else if (cap.isLipSync) {
      score -= 400;
    }

    if (needStartEnd) {
      if (!cap.supportsStartEnd) continue;
      score += 320;
    }

    if (needMultiRef) {
      score += cap.supportsMultiRef ? 260 : cap.supportsI2V ? 40 : -220;
    } else if (needI2V) {
      score += cap.supportsI2V || cap.supportsMultiRef ? 180 : -180;
    }

    // Audio & Speech support
    if (hasSpeech) {
      score += cap.hasNativeAudio ? 210 : -150;
    } else if (shot?.enableAudio !== false) {
      score += cap.hasNativeAudio ? 95 : 0;
    }

    // Schema duration & aspect ratio fit
    if (!fit.aspectSupported) score -= 240;
    score += fit.exactDurFit ? 85 : fit.maxSupportedDur >= desiredDur ? 40 : -90;

    // Visual consistency across the film (keep same family when capabilities match!)
    if (m.family === targetFam) score += 155;
    if (m.id === "muse-video-2-sv1" && (budgetTier === "economy" || budgetTier === "muse_70d" || budgetTier === "auto_smart")) {
      score += 130;
    }

    // Cost vs quality tier weighting
    if (budgetTier === "economy" || budgetTier === "muse_70d") {
      score -= estCost * 0.14;
    } else if (budgetTier === "auto_smart") {
      score -= estCost * 0.045;
    } else if (budgetTier === "cinema_pro") {
      score -= estCost * 0.008;
      if (m.family === "seedance" || m.family === "kling" || m.family === "wan") score += 90;
    }

    if (score > bestScore) {
      bestScore = score;
      bestId = m.id;
    }
  }

  return bestId;
}

/**
 * Bounded Smart Failover Router: skips all previously attempted model IDs on this shot
 * and respects per-shot cost ceiling so fallback never triggers an unexpected expensive bill.
 */
export function findSmartFallbackModel({
  failedModelId,
  shot,
  project,
  models = [],
  triedModelIds = [],
  maxCostVnd = 6000,
}) {
  const excluded = new Set([failedModelId, ...(triedModelIds || [])]);
  const pool = (models || []).filter((m) => {
    if (excluded.has(m.id)) return false;
    const cap = analyzeModelCapabilities(m);
    if (cap.isImage || m.output === "text") return false;
    const est = estimateLocalShotCost(shot, m) || m.price_from || 0;
    return est <= maxCostVnd;
  });
  if (!pool.length) return null;

  const failedObj = models.find((m) => m.id === failedModelId);
  const chosenId = selectOptimalModelForShot({
    shot,
    project,
    models: pool,
    budgetTier: "auto_smart",
    preferredFamily: failedObj?.family || "muse",
  });
  return pool.find((m) => m.id === chosenId) || findFallbackModel(failedModelId, pool, shot?.workflowMode);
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

  const isProductAd = project?.projectKind === "product_ad";
  for (const cTag of shot.characterTags || []) {
    const ch = chars.find((c) => c.tag === cTag);
    if (ch && ch.imageUrl) {
      const isProd = Boolean(ch.isProduct || isProductAd || /sản phẩm|product/i.test(ch.role || ""));
      refs.push({
        url: ch.imageUrl,
        label: isProd
          ? `sản phẩm thật ${ch.name} (chỉ trích xuất đúng vật thể sản phẩm chính, giữ nguyên 100% hình dáng, logo, chữ trên nhãn, màu sắc & chất liệu gốc, tách bỏ nền chụp điện thoại cũ)`
          : `nhân vật ${ch.name}${ch.clothing ? ` (giữ đúng mặt & mặc ${ch.clothing})` : " (giữ đúng gương mặt & trang phục)"}`,
        role: isProd ? "product" : "character",
      });
    }
  }

  if (shot.locationTag) {
    const loc = locs.find((l) => l.tag === shot.locationTag);
    if (loc && loc.imageUrl) {
      refs.push({
        url: loc.imageUrl,
        label: isProductAd
          ? `sân khấu studio quảng cáo ${loc.name} (đặt sản phẩm lên đúng bệ trung tâm, giữ đồng nhất ánh sáng & không gian studio)`
          : `bối cảnh gốc cố định ${loc.name} (giữ nguyên không gian & ánh sáng)`,
        role: "location",
      });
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
  const isRawTest = Boolean(shot.rawPromptOnly || project?.rawPromptMode);

  if (isRawTest) {
    if (shot.camera) parts.push(`[${shot.camera}]`);
    if (shot.actionPrompt) parts.push(shot.actionPrompt);
    if (shot.dialogue && shot.enableAudio !== false) parts.push(`Lời thoại: "${shot.dialogue}"`);
    if (shot.soundCue && shot.enableAudio !== false) parts.push(`Âm thanh: ${shot.soundCue}`);
  } else {
    // 1. ACTION-FIRST: Shot Scale/Lens/Movement + Concrete Story Action right in the primary attention window!
    const camHeader =
      shot.shotType || shot.camera
        ? `[Quay phim: ${
            shot.camera ||
            [shot.shotType, shot.lens, shot.cameraAngle, shot.cameraMovement].filter(Boolean).join(" · ")
          }]`
        : "";
    if (camHeader) parts.push(camHeader);
    if (shot.actionPrompt) parts.push(shot.actionPrompt);

    // 2. Canonical 14-Attribute Character & Costume Lock (placed immediately after story action for 100% invariance)
    const taggedChars = (shot.characterTags || [])
      .map((t) => (project?.characters || []).find((c) => c.tag === t))
      .filter(Boolean);
    if (taggedChars.length > 0) {
      parts.push(`[Khoá nhân vật & trang phục: ${taggedChars.map((c) => buildCanonicalCharacterLock(c)).join("; ")}]`);
    }

    // 3. Prop Lock (from Film Bible props)
    const activeProps = (shot.propTags || [])
      .map((pt) => (project?.props || []).find((pr) => pr.tag === pt))
      .filter(Boolean);
    if (activeProps.length > 0) {
      parts.push(`[Đạo cụ cố định: ${activeProps.map((pr) => `${pr.name} (${pr.appearance})`).join("; ")}]`);
    }

    // 4. Location Geography, Composition & Scene-Specific Motivated Lighting
    if (activeLoc && (activeLoc.name || activeLoc.geographyAxis || activeLoc.atmosphere)) {
      const geo = activeLoc.geographyAxis || activeLoc.atmosphere || "";
      parts.push(`[Không gian ${activeLoc.name}${geo ? `: ${geo}` : ""}]`);
    }
    const visualDetails = [
      shot.lighting ? `Ánh sáng: ${shot.lighting}` : activeLoc?.lightingMotivation ? `Ánh sáng: ${activeLoc.lightingMotivation}` : "",
      shot.composition ? `Bố cục: ${shot.composition}` : "",
      shot.foreground ? `Tiền cảnh: ${shot.foreground}` : "",
      shot.background ? `Hậu cảnh: ${shot.background}` : "",
      shot.continuityRequirements || project?.filmBible?.continuityRules || project?.sceneContinuityAnchor || "",
      project?.filmBible?.colorPalette || "",
    ]
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    if (visualDetails.length > 0) {
      parts.push(`[Hình ảnh & Liên tục: ${visualDetails.join(". ")}]`);
    } else if (project?.visualStyle) {
      parts.push(`[Phong cách hình ảnh: ${project.visualStyle}]`);
    }

    // 5. 7-Layer Cinema Audio Engine (or Legacy Clean BGM + Dialogue)
    const audioLayerBlock = buildSevenLayerAudioPrompt(shot, project);
    if (audioLayerBlock) parts.push(audioLayerBlock);

    // 6. Concise stability tail tag (only if project doesn't have custom horror/chiaroscuro lighting that conflicts with flat exposure)
    const isLowKeyGenre = /horror|kinh dị|detective|trinh thám/i.test(project?.filmBible?.genre || project?.genre || "");
    const rawAction = String(shot.actionPrompt || "");
    if (!isLowKeyGenre && project?.cnPromptMode && !rawAction.includes("恒定曝光") && !rawAction.includes("电影级丝滑")) {
      const cnTag = (shot.cnCinemaTag || "电影级真实质感，色温与曝光稳定无闪烁，动作自然流畅贴合剧情").trim();
      if (cnTag) parts.push(`[${cnTag}]`);
    }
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

    if (p.name === "seed" && (shot.seed || project?.consistencySeed)) {
      const rawSeed = Number(shot.seed || project.consistencySeed);
      if (Number.isFinite(rawSeed) && rawSeed > 0) {
        body.seed = Math.round(rawSeed);
        continue;
      }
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
