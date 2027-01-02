/**
 * KIXA CineStudio — Cloudflare Worker Backend
 * - Proxies https://kixa.media/api/v1/* (resolves browser CORS, protects API keys, caches model catalog)
 * - Structured AI Screenwriter & Shot Breakdown via KIXA OpenAI-compatible LLMs (GLM-5.3-Flash / DeepSeek-V4.1-Flash)
 * - Safe Media Proxy for kixa.media files (Range support for iOS Safari + browser canvas/audio MP4 assembly)
 * - Optional Cross-Device Cloud Sync via Cloudflare KV (`PROJECTS_KV`) keyed by SHA-256(apiKey)
 */

const KIXA_API_BASE = "https://kixa.media/api";
const ALLOWED_MEDIA_HOSTS = new Set(["kixa.media", "www.kixa.media", "cdn.kixa.media"]);

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function getApiKey(request, env) {
  const headerKey = (request.headers.get("x-kixa-key") || "").trim();
  if (headerKey) return headerKey;
  const auth = (request.headers.get("authorization") || "").trim();
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  if (env && typeof env.KIXA_API_KEY === "string" && env.KIXA_API_KEY.trim()) {
    return env.KIXA_API_KEY.trim();
  }
  return "";
}

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}


const BGM_PRESET_PROMPTS = {
  auto: "Nhạc nền điện ảnh (Background Music) êm dịu, giàu cảm xúc, cùng một bản phối xuyên suốt 100% mọi cảnh",
  emotional_piano: "Nhạc nền Piano mộc & Strings (Cello/Violin) ấm áp sâu lắng 72 BPM xuyên suốt toàn phim",
  healing_acoustic: "Nhạc nền Guitar Acoustic mộc mạc ấm áp chữa lành 84 BPM xuyên suốt toàn phim",
  drama_cinematic: "Nhạc nền Drama hiện đại kịch tính cuốn hút 96 BPM (Synth pulse nhẹ & Strings) xuyên suốt toàn phim",
  ancient_guzheng: "Nhạc nền Cổ phong Đàn tranh & Sáo trúc thanh tao 80 BPM xuyên suốt toàn phim",
  luxury_commercial: "Nhạc nền Commercial Chill Luxury & Future Bass sang trọng tinh tế 108 BPM xuyên suốt video",
  energetic_viral: "Nhạc nền Beat Pop/Electronic trẻ trung bắt tai năng lượng cao 122 BPM xuyên suốt video",
  bgm_only_no_voice: "Nhạc nền Background Music chủ đạo cuốn hút xuyên suốt từ đầu đến cuối (không lời thoại)",
};

function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== "string") return null;
  let cleaned = rawText.trim();
  // Strip markdown code fences if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function proxyKixaGet(pathname, searchParams, apiKey, cacheSeconds = 0, requestHeaders = null) {
  const targetUrl = new URL(`${KIXA_API_BASE}${pathname}`);
  if (searchParams) {
    for (const [k, v] of searchParams.entries()) {
      targetUrl.searchParams.set(k, v);
    }
  }
  const headers = {
    Accept: "application/json",
    "User-Agent": "KixaCineStudio-CloudflareWorker/1.0",
  };
  if (apiKey) {
    headers["X-API-Key"] = apiKey;
  }
  if (requestHeaders) {
    const inm = requestHeaders.get("if-none-match");
    if (inm) headers["If-None-Match"] = inm;
  }

  const fetchOpts = { method: "GET", headers };
  if (cacheSeconds > 0 && !apiKey) {
    fetchOpts.cf = { cacheTtl: cacheSeconds, cacheEverything: true };
  }

  const upstream = await fetch(targetUrl.toString(), fetchOpts);
  const outHeaders = {
    "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
  };
  const etag = upstream.headers.get("ETag");
  if (etag) outHeaders["ETag"] = etag;
  if (cacheSeconds > 0) {
    outHeaders["Cache-Control"] = `public, max-age=${cacheSeconds}`;
  } else {
    outHeaders["Cache-Control"] = "no-store";
  }

  if (upstream.status === 304) {
    return new Response(null, { status: 304, headers: outHeaders });
  }
  const body = await upstream.arrayBuffer();
  return new Response(body, { status: upstream.status, headers: outHeaders });
}

async function handleAiBreakdown(request, apiKey) {
  if (!apiKey) {
    return jsonResponse(
      {
        error: {
          code: "missing_api_key",
          message: "Vui lòng nhập KIXA API Key (kx_live_...) để dùng AI Biên kịch.",
        },
      },
      401
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: { code: "bad_json", message: "Dữ liệu gửi lên không hợp lệ." } }, 400);
  }

  const {
    idea = "",
    shotCount = 6,
    aspectRatio = "16:9",
    visualStyle = "Điện ảnh 35mm chân thực, ánh sáng chiều sâu Kodak Vision3",
    llmModel = "z-ai/glm-5.3-flash",
    defaultDuration = 5,
  } = payload;

  if (!idea || String(idea).trim().length < 5) {
    return jsonResponse(
      { error: { code: "empty_idea", message: "Vui lòng nhập ý tưởng hoặc cốt truyện ít nhất vài từ." } },
      400
    );
  }

  const clampedShots = Math.min(20, Math.max(2, Number(shotCount) || 6));

  const systemPrompt = `Bạn là Đạo diễn & Biên kịch Phim ngắn AI chuyên nghiệp cho nền tảng KIXA.
Nhiệm vụ: Từ ý tưởng của người dùng, hãy xây dựng hồ sơ phim ngắn chặt chẽ, giàu cảm xúc điện ảnh, giữ đồng nhất ngoại hình nhân vật & bối cảnh xuyên suốt các cảnh quay.

YÊU CẦU ĐỊNH DẠNG:
Chỉ trả về DUY NHẤT 1 JSON object hợp lệ (không kèm lời giải thích ngoài JSON) theo cấu trúc chính xác sau:
{
  "title": "Tên phim ngắn ấn tượng",
  "logline": "Tóm tắt cốt truyện 1-2 câu cuốn hút",
  "bgmTheme": "Mô tả 1 bản phối Nhạc nền Background Music duy nhất (nhạc cụ + nhịp BPM + cảm xúc) giữ nguyên 100% cho mọi cảnh",
  "characters": [
    {
      "tag": "char_1",
      "name": "Tên nhân vật",
      "role": "Vai trò (VD: Nam chính - Nhiếp ảnh gia trẻ)",
      "appearance": "Mô tả cố định khuôn mặt, độ tuổi, kiểu tóc, trang phục đặc trưng (giữ nguyên qua các cảnh)",
      "imagePrompt": "Prompt chi tiết tạo ảnh chân dung/toàn thân nhân vật trên nền bối cảnh phù hợp, theo đúng phong cách hình ảnh của phim, rõ khuôn mặt, ánh sáng điện ảnh, không chữ"
    }
  ],
  "locations": [
    {
      "tag": "loc_1",
      "name": "Tên bối cảnh",
      "atmosphere": "Thời gian, ánh sáng, tông màu, thời tiết",
      "imagePrompt": "Prompt chi tiết tạo ảnh bối cảnh không có người (establishing plate), đúng tỷ lệ ${aspectRatio} và phong cách ${visualStyle}, không chữ"
    }
  ],
  "shots": [
    {
      "shotNumber": 1,
      "title": "Tên ngắn của cảnh",
      "workflowMode": "multi_ref",
      "camera": "Cỡ cảnh & chuyển động máy (VD: Trung cảnh - Dolly in chậm, ống kính 50mm f/1.4)",
      "duration": ${Number(defaultDuration) || 5},
      "characterTags": ["char_1"],
      "locationTag": "loc_1",
      "actionPrompt": "Mô tả chi tiết hình ảnh, diễn xuất, biểu cảm, chuyển động vật lý và ánh sáng cân bằng EV0 cho cảnh này (KHÔNG mô tả tiếng ồn môi trường tạp âm).",
      "dialogue": "Lời thoại tiếng Việt (nếu cảnh có nhiều lượt đối đáp thì ngăn cách từng lượt bằng dấu ' | '; để rỗng nếu không thoại)",
      "dialogueEn": "Phụ đề Tiếng Anh tự nhiên khớp từng lượt với dialogue (ngăn cách lượt bằng ' | '; để rỗng nếu không thoại)",
      "soundCue": "CHỈ ghi nhạc nền Background Music đồng nhất xuyên suốt toàn phim (cùng nhạc cụ & BPM ở mọi cảnh, tuyệt đối không ghi tiếng ồn môi trường như mưa/gió/bước chân/còi xe)"
    }
  ]
}

QUY TẮC CHỌN "workflowMode" CHO TỪNG SHOT:
- "multi_ref": Mặc định tốt nhất khi cảnh có nhân vật/bối cảnh cần giữ đúng mặt & trang phục từ hồ sơ nhân vật.
- "i2v": Cảnh toàn thiết lập không gian (Establishing shot) hoặc cảnh tĩnh giàu bố cục tạo từ 1 ảnh mở đầu.
- "start_end": Cảnh chuyển giao biến đổi không gian/thời gian mượt giữa khung đầu và khung cuối.
- "lipsync": Cảnh cận mặt nhân vật nói lời thoại quan trọng cần khớp môi chính xác.

QUY TẮC LOGIC GÓC QUAY PHIM TRUYỀN HÌNH: Giữ cố định vị trí trái/phải của cửa, bàn ghế, đạo cụ và giữ CÙNG TRỤC GÓC MÁY CHỦ ĐẠO giữa các cảnh liên tiếp trong cùng không gian (đang ngồi ghế hay đi trên cùng con đường thì cảnh nối tiếp phải giữ đúng trục góc quay và hướng đi đó, cấm lật ngược trái-phải). Hãy tạo đúng ${clampedShots} shots liền mạch.`;

  const userPrompt = `Ý tưởng / Cốt truyện: ${String(idea).trim()}
Số lượng cảnh (shots): ${clampedShots}
Tỷ lệ khung hình: ${aspectRatio}
Phong cách hình ảnh chủ đạo: ${visualStyle}
Thời lượng trung bình mỗi cảnh: ${defaultDuration} giây.`;

  const upstream = await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: llmModel,
      temperature: 0.7,
      max_tokens: 8192,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });

  const costVndHeader = upstream.headers.get("X-Cost-VND");
  const rawJson = await upstream.json().catch(() => null);

  if (!upstream.ok) {
    return jsonResponse(
      rawJson || { error: { code: "llm_failed", message: `Lỗi gọi AI KIXA (HTTP ${upstream.status})` } },
      upstream.status
    );
  }

  const content = rawJson?.choices?.[0]?.message?.content || "";
  const parsed = extractJsonObject(content);
  if (!parsed || !Array.isArray(parsed.shots)) {
    return jsonResponse(
      {
        error: {
          code: "parse_error",
          message: "AI trả về dữ liệu chưa đúng cấu trúc JSON. Vui lòng bấm thử lại.",
        },
        rawContent: content,
      },
      502
    );
  }

  return jsonResponse({
    object: "script_breakdown",
    model: llmModel,
    usage: rawJson?.usage || null,
    cost_vnd: rawJson?.usage?.cost_vnd ?? (costVndHeader ? Number(costVndHeader) : null),
    breakdown: parsed,
  });
}

const STORY_THEMES = {
  // 1. HỆ THỐNG (SYSTEM) & NGHỊCH TẬP ĐỔI ĐỜI
  system_awakening: {
    group: "system",
    desc: "Thức tỉnh Hệ Thống Đổi Đời: Nhân vật chính đang ở đáy xã hội, bị sỉ nhục hoặc rơi vào đường cùng thì bất ngờ nghe âm thanh '[Ting! Hệ thống kích hoạt]' cùng bảng giao diện hologram lơ lửng trước mắt ban nhiệm vụ & phần thưởng nghịch thiên.",
  },
  system_daily_sign: {
    group: "system",
    desc: "Hệ Thống Điểm Danh Thần Cấp: Nhân vật chính làm nghề bình thường (shipper, bảo vệ, tạp vụ) nhưng sở hữu Hệ thống điểm danh mỗi ngày nhận siêu năng lực, tài sản ngầm hoặc kỹ năng tuyệt đỉnh khiến kẻ coi thường phải sững sờ.",
  },
  system_good_deeds: {
    group: "system",
    desc: "Hệ Thống Thiện Nguyện Hoàn Trả Gấp Bội: Cứ mỗi lần nhân vật chính âm thầm giúp đỡ người yếu thế/gặp nạn, bảng Hệ thống lại lóe sáng ban thưởng gấp trăm lần và mở khóa năng lực phi thường.",
  },
  system_future_eye: {
    group: "system",
    desc: "Hệ Thống Con Mắt Nhìn Thấu Giá Trị / Tương Lai 24h: Nhân vật chính nhìn thấy dòng chữ hologram dự báo may rủi hoặc giá trị thật của đồ vật/con người, kịp thời cứu nguy và lật ngược thế cờ.",
  },
  system_max_skill: {
    group: "system",
    desc: "Hệ Thống Max Cấp Kỹ Năng (999+): Một tích tắc lĩnh ngộ kỹ năng tối thượng (y thuật cải tử hoàn sinh, đầu bếp thần sầu, võ đạo hoặc hội họa) khiến các bậc thầy xung quanh kinh ngạc cúi đầu.",
  },

  // 2. XUYÊN KHÔNG, TRỌNG SINH & TU TIÊN KỲ ẢO
  isekai_ancient: {
    group: "isekai",
    desc: "Xuyên Không Về Cổ Đại: Nhân vật chính từ thế giới hiện đại bất ngờ bước qua xoáy không gian về thời cổ đại/phong kiến, dùng trí tuệ, khoa học hoặc vật dụng hiện đại hóa giải nguy cơ và làm chấn động cả kinh thành.",
  },
  rebirth_10years: {
    group: "isekai",
    desc: "Trọng Sinh Quay Về 10 Năm Trước: Mở mắt tỉnh dậy đúng vào ngày định mệnh trong quá khứ trước khi bi kịch xảy ra, nhân vật chính quyết tâm sửa chữa sai lầm, bảo vệ người thương và nắm bắt cơ hội đổi vận.",
  },
  isekai_book_villain: {
    group: "isekai",
    desc: "Xuyên Vào Sách / Phá Vỡ Kịch Bản Pháo Hôi: Nhận ra mình vừa xuyên vào vai phụ sắp gặp kết cục bi thảm, nhân vật chính dùng sự tỉnh táo thông minh xoay chuyển toàn bộ cục diện khiến nhân vật gốc bất ngờ.",
  },
  modern_cultivation: {
    group: "isekai",
    desc: "Tu Tiên Giữa Đô Thị Hiện Đại: Bề ngoài là người trẻ bình dị giữa thành phố hiện đại nhưng thực chất là cao thủ tu tiên/ẩn thế vạn năm, nhẹ nhàng ra tay hóa giải kiếp nạn với linh khí tuyệt đẹp.",
  },
  time_portal_mystery: {
    group: "isekai",
    desc: "Cánh Cửa / Chuyến Tàu Xuyên Thời Gian: Nhân vật chính bước lên chuyến xe đêm hoặc mở cánh cửa cũ dẫn sang một thời đại khác, gặp lại người/bí mật thay đổi hoàn toàn hiện tại.",
  },

  // 3. PHIM NGẮN Ý NGHĨA, NHÂN QUẢ & BÀI HỌC CUỘC SỐNG
  meaningful_karma: {
    group: "meaningful",
    desc: "Luật Nhân Quả Đời Thường: Đối lập giữa thái độ khinh thường người nghèo/yếu thế và lòng tử tế chân thành — cú đảo chiều cuối phim chứng minh 'gieo nhân nào gặt quả nấy' cực kỳ thấm thía.",
  },
  meaningful_life_lesson: {
    group: "meaningful",
    desc: "Bài Học Giá Trị Sống Sâu Sắc: Câu chuyện triết lý đời thường về đồng tiền, danh vọng và thứ hạnh phúc bình dị thật sự mà con người vô tình đánh rơi.",
  },
  meaningful_healing: {
    group: "meaningful",
    desc: "Chữa Lành Tâm Hồn (Healing): Nhân vật chính kiệt sức giữa phố thị ồn ào tìm thấy sự bình yên, ấm áp từ một cuộc gặp gỡ giản dị hoặc trở về góc quê yên bình.",
  },
  meaningful_honesty: {
    group: "meaningful",
    desc: "Thử Thách Lòng Trung Thực: Giữa lúc túng thiếu nhất vẫn chọn trả lại tài sản/giữ trọn chữ tín, để rồi nhận lại cơ hội đổi đời xứng đáng.",
  },
  meaningful_kindness_chain: {
    group: "meaningful",
    desc: "Vòng Tròn Tử Tế: Một hành động giúp người nhỏ bé không tính toán ở đầu phim bất ngờ quay trở lại cứu chính nhân vật chính ở thời khắc ngặt nghèo nhất.",
  },
  meaningful_family_time: {
    group: "meaningful",
    desc: "Thời Gian Bên Gia Đình: Lời cảnh tỉnh nhẹ nhàng mà thấm thía về sự bận rộn và giá trị của những bữa cơm sum vầy trước khi quá muộn.",
  },

  // 4. CẢM ĐỘNG & LẤY NƯỚC MẮT (LÒNG TRẮCẨN)
  random_touching: {
    group: "touching",
    desc: "Ngẫu Nhiên Cao Trào Lấy Nước Mắt: Tự sáng tạo câu chuyện đời thường mới lạ, có chi tiết đắt giá và cú twist nhân văn nghẹn ngào lấy nước mắt ở hồi cuối.",
  },
  parents_sacrifice: {
    group: "touching",
    desc: "Tình Cha Mẹ Nghèo Thầm Lặng: Cha mẹ lao động giấu bệnh/vất vả nhường điều tốt nhất cho con, kỷ vật nhỏ bé bị hiểu lầm cho tới khi sự thật hé lộ.",
  },
  loyal_pet: {
    group: "touching",
    desc: "Thú Cưng Trung Thành Dưới Mưa: Tình cảm vô điều kiện giữa chú chó/mèo nhỏ với người chủ trong nghịch cảnh đánh thức lòng trắc ẩn.",
  },
  childhood_poverty: {
    group: "touching",
    desc: "Đứa Trẻ Hiểu Chuyện: Sự ngây thơ và hiếu thảo của đứa trẻ nghèo nâng niu từng món quà nhỏ khiến người lớn nghẹn lòng.",
  },
  stranger_kindness: {
    group: "touching",
    desc: "Lòng Tốt Người Dưng Giữa Đêm Mưa: Hai con người khốn khó sưởi ấm cho nhau bằng phần thức ăn cuối cùng và cái kết chạm tới trái tim.",
  },
  elderly_loneliness: {
    group: "touching",
    desc: "Ông Bà Tuổi Xế Chiều & Ký Ức: Trí nhớ phai nhòa nhưng tình thương dành cho con cháu vẫn khắc sâu qua một kỷ vật xưa.",
  },
  redemption_twist: {
    group: "touching",
    desc: "Hiểu Lầm & Cú Twist Sự Thật Xót Xa: Người bị xua đuổi suốt đầu phim hóa ra lại chính là ân nhân âm thầm hy sinh.",
  },
  silent_hero: {
    group: "touching",
    desc: "Người Lao Động Thầm Lặng: Cô lao công, chú bảo vệ, người nhặt ve chai với nghĩa cử cao đẹp giữa đêm khuya.",
  },

  // 5. BÍ ẨN DÂN GIAN & KHOA HỌC VIỄN TƯỞNG
  folklore_karma: {
    group: "mystery",
    desc: "Kỳ Án / Truyền Thuyết Dân Gian Nhân Quả: Không khí huyền bí Á Đông (ngôi miếu cổ, chuyến đò đêm, cổ vật) ẩn chứa thông điệp thiện ác báo ứng sâu sắc, hình ảnh điện ảnh ma mị không máu me.",
  },
  scifi_memory: {
    group: "mystery",
    desc: "Thế Giới Tương Lai & Ký Ức Con Người (Sci-Fi Ý Nghĩa): Công nghệ AI / chip ký ức tương lai đối lập với cảm xúc chân thật không thể lập trình của con người.",
  },
};

function getGenreArcGuide(group) {
  if (group === "system") {
    return `CẤU TRÚC 5 HỒI PHIM HỆ THỐNG (SYSTEM) CỰC CUỐN:
1. Hồi 1 - Bị dồn vào chân tường (Cảnh 1–2): Mở đầu kịch tính ngay 3 giây đầu — nhân vật chính gặp biến cố, bị coi thường hoặc đối mặt thử thách bất khả thi.
2. Hồi 2 - [Ting!] Thức tỉnh Hệ Thống (Cảnh 3–4): Thời khắc bảng giao diện hologram ánh sáng xanh/vàng bán trong suốt hiện lên trước mắt nhân vật chính kèm âm thanh '[Ting! Hệ thống kích hoạt...]' và phần thưởng/năng lực đầu tiên.
3. Hồi 3 - Triển khai năng lực (Giữa phim): Nhân vật chính bình tĩnh vận dụng kỹ năng/vật phẩm Hệ thống ban cho với hiệu ứng hình ảnh điện ảnh tinh tế.
4. Hồi 4 - Cao trào Nghịch tập / Đảo chiều (~75%–90% phim): Toàn bộ nhân vật phụ xung quanh bàng hoàng, sững sờ trước thực lực hoặc thân phận thật sự của nhân vật chính.
5. Hồi 5 - Mở ra tầm cao mới (1–2 cảnh cuối): Hệ thống báo hoàn thành nhiệm vụ, hé lộ phần thưởng cấp cao hơn và thông điệp bản lĩnh.`;
  }
  if (group === "isekai") {
    return `CẤU TRÚC 5 HỒI PHIM XUYÊN KHÔNG / TRỌNG SINH / KỲ ẢO:
1. Hồi 1 - Khoảnh khắc Xuyên không / Mở mắt Trọng sinh (Cảnh 1–2): Hiệu ứng chuyển giao thời không ấn tượng (ánh sáng xoáy, mở mắt thấy không gian cổ đại hoặc tờ lịch 10 năm trước).
2. Hồi 2 - Nhận diện cục diện nguy cấp (Cảnh 3 đến ~35% phim): Nhân vật chính nhanh chóng nắm bắt hoàn cảnh éo le/âm mưu đang ập tới.
3. Hồi 3 - Nước đi thông minh vượt thời đại (Giữa phim): Dùng kiến thức hiện đại, ký ức tương lai hoặc tuyệt kỹ tu tiên để chuẩn bị phản công.
4. Hồi 4 - Bùng nổ Cao trào (~75%–90% phim): Hoá giải nguy cơ ngoạn mục khiến mọi người xung quanh kinh ngạc thán phục.
5. Hồi 5 - Khởi đầu huyền thoại mới (1–2 cảnh cuối): Khung hình hào hùng/sâu lắng khẳng định vận mệnh mới.`;
  }
  if (group === "meaningful" || group === "mystery") {
    return `CẤU TRÚC 5 HỒI PHIM NGẮN Ý NGHĨA & NHÂN QUẢ:
1. Hồi 1 - Tình huống thử thách ngay 3s đầu (Cảnh 1–2): Đặt nhân vật chính trước một lựa chọn đạo đức, một nghịch lý đời sống hoặc hiện tượng kỳ lạ gây tò mò cực mạnh.
2. Hồi 2 - Sự đối lập thái độ (Cảnh 3 đến ~35% phim): Khắc họa rõ sự tương phản giữa lòng tham/sự vô tâm của người đời với bản tâm của nhân vật chính.
3. Hồi 3 - Bước ngoặt âm thầm (Giữa phim): Một quyết định tử tế hoặc manh mối quan trọng xuất hiện.
4. Hồi 4 - Cú Đảo Chiều Nhân Quả (~75%–90% phim): Sự thật phơi bày, kết quả bất ngờ nhưng hợp tình hợp lý khiến người xem gật gù thấm thía.
5. Hồi 5 - Triết lý đọng lại (1–2 cảnh cuối): Khung hình giàu ẩn dụ kèm 1 câu đúc kết ý nghĩa đáng suy ngẫm.`;
  }
  return `CẤU TRÚC 5 HỒI PHIM CẢM ĐỘNG LẤY NƯỚC MẮT:
1. Hồi 1 - Mở đầu giữ chân (Cảnh 1–2): Hình ảnh cận cảnh đời thường gây xót xa và tò mò ngay 3 giây đầu.
2. Hồi 2 - Hoàn cảnh éo le & Hy sinh thầm lặng (Cảnh 3 đến ~35% phim): Khắc họa nỗi vất vả không lời hoặc sự hiểu lầm cay đắng.
3. Hồi 3 - Chi tiết nhỏ chạm tim (Giữa phim): Một cử chỉ nâng niu dịu dàng đầy trắc ẩn.
4. Hồi 4 - Cao trào Vỡ òa / Cú Twist sự thật (~75%–90% phim): Lật mở sự thật phía sau khiến người xem nghẹn lòng rơi nước mắt.
5. Hồi 5 - Dư âm nhân văn (1–2 cảnh cuối): Khoảnh khắc lắng đọng ấm áp kèm 1 câu thoại/lời dẫn chạm tới trái tim.`;
}

async function handleAiAutoEmotionalFilm(request, apiKey) {
  if (!apiKey) {
    return jsonResponse(
      {
        error: {
          code: "missing_api_key",
          message: "Vui lòng nhập KIXA API Key (kx_live_...) ở góc trên phải để AI tự sáng tác kịch bản.",
        },
      },
      401
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: { code: "bad_json", message: "Dữ liệu gửi lên không hợp lệ." } }, 400);
  }

  const {
    theme = "random_touching",
    pacingPlan = "90s_cn_seamless",
    customHint = "",
    mainCharacterHint = "",
    hasUploadedMainImage = false,
    mainCharacterImageUrl = "",
    npcMode = "main_plus_loc",
    cnPromptMode = true,
    bgmPreset = "auto",
    aspectRatio = "9:16",
    visualStyle = "Điện ảnh thương mại 4K sắc nét chuẩn ARRI Alexa Mini LF, ống kính Master Prime T2.8 độ nét sâu rõ ràng từ tiền cảnh đến hậu cảnh, ánh sáng tản đều phơi sáng hằng định EV0, màu sắc trong trẻo chuẩn ACES, không nhiễu hạt",
    llmModel = "deepseek/deepseek-v4.1-flash-1214",
  } = payload;

  const PACING_CONFIGS = {
    "60s_cn_seamless": {
      targetSeconds: 60,
      shotCount: 4,
      shotDuration: 15,
      multiCut: true,
      label: "1 phút (4 cảnh × 15s · ~1.360 đ)",
    },
    "90s_cn_seamless": {
      targetSeconds: 90,
      shotCount: 6,
      shotDuration: 15,
      multiCut: true,
      label: "1 phút 30 giây · Chuẩn AI短剧 Trung Quốc mượt liền mạch (6 cảnh dài × 15s tự chuyển góc · ~2.040 đ)",
    },
    "120s_cn_seamless": {
      targetSeconds: 120,
      shotCount: 8,
      shotDuration: 15,
      multiCut: true,
      label: "2 phút · Chuẩn AI短剧 Trung Quốc trọn bộ (8 cảnh dài × 15s tự chuyển góc · ~2.720 đ)",
    },
    "90s_cinema": {
      targetSeconds: 96,
      shotCount: 12,
      shotDuration: 8,
      multiCut: false,
      label: "1 phút 36 giây (12 cảnh × 8s · 190 đ/cảnh)",
    },
    "60s_70d": {
      targetSeconds: 60,
      shotCount: 20,
      shotDuration: 3,
      multiCut: false,
      label: "60 giây (20 cảnh × 3s · đúng gói 70 đ/cảnh)",
    },
    "75s_120d": {
      targetSeconds: 75,
      shotCount: 15,
      shotDuration: 5,
      multiCut: false,
      label: "75 giây (15 cảnh × 5s · 120 đ/cảnh)",
    },
    "100s_story": {
      targetSeconds: 100,
      shotCount: 10,
      shotDuration: 10,
      multiCut: false,
      label: "100 giây (10 cảnh × 10s · 230 đ/cảnh)",
    },
    "120s_epic": {
      targetSeconds: 120,
      shotCount: 15,
      shotDuration: 8,
      multiCut: false,
      label: "2 phút (15 cảnh × 8s · 190 đ/cảnh)",
    },
  };

  const plan = PACING_CONFIGS[pacingPlan] || PACING_CONFIGS["90s_cn_seamless"];
  const themeEntry = STORY_THEMES[theme] || STORY_THEMES.random_touching;
  const arcGuide = getGenreArcGuide(themeEntry.group);

  const npcRule =
    npcMode === "draw_all_bible"
      ? `- Xây dựng 1 Nhân vật chính (BẮT BUỘC tag là "char_1") và 1–2 Nhân vật phụ có "tag" riêng ("char_2", "char_3") để vẽ ảnh mẫu.`
      : `- CHẾ ĐỘ 1 ẢNH NHÂN VẬT CHÍNH + NHÂN VẬT PHỤ NGẪU NHIÊN (TIẾT KIỆM TỐI ĐA):
  + Trong mảng "characters", CHỈ TẠO DUY NHẤT 1 phần tử có "tag": "char_1" là NHÂN VẬT CHÍNH. Hãy gắn "characterTags": ["char_1"] vào các cảnh quay có Nhân vật chính xuất hiện!
  + Nếu nhân vật chính xuyên không về cổ đại hoặc thức tỉnh Hệ Thống nhưng ảnh gốc mặc đồ hiện đại, hãy mô tả khéo léo giữ nguyên gương mặt @Image1 và đồng nhất trang phục xuyên suốt các cảnh.
  + TẤT CẢ CÁC NHÂN VẬT PHỤ KHÁC: KHÔNG tạo trong mảng "characters" và KHÔNG đưa vào "characterTags". Thay vào đó, cố định 1 mô tả ngoại hình ngắn gọn nhất quán cho nhân vật phụ đó và nhắc lại y hệt trong "actionPrompt" mỗi cảnh họ xuất hiện (VD: "lão quản gia râu bạc mặc áo gấm xám tro đứng bên phải khung hình").`;

  const multiCutRule = plan.multiCut
    ? `- KỸ THUẬT CẢNH DÀI 15 GIÂY ĐA GÓC NỘI BỘ CHUẨN AI短剧 TRUNG QUỐC (CHỐNG KHỰNG GIẬT TUYỆT ĐỐI):
  + Vì mỗi cảnh dài ${plan.shotDuration} giây, hãy viết "actionPrompt" theo công thức 3 nhịp chuyển góc mượt liên hoàn ngay trong cùng 1 video (để model Muse Video 2 tự chuyển góc mượt bên trong không cần cắt ghép thủ công):
    "[0-5s · Thiết lập không gian & đà chuyển động]: ... [5-10s · Chuyển góc cận trung diễn xuất & tương tác]: ... [10-15s · Đẩy cận đặc tả biểu cảm ánh mắt / cao trào cảm xúc]: ..."`
    : `- KỸ THUẬT NỐI CẢNH MƯỢT MATCH-ON-ACTION (CHỐNG ĐỨNG HÌNH ĐẦU/CUỐI CẢNH):
  + Mỗi cảnh (${plan.shotDuration} giây) BẮT BUỘC mở đầu khi nhân vật & máy quay ĐANG TRONG ĐÀ CHUYỂN ĐỘNG MỀM (动态起幅 - In-motion entry, tuyệt đối không đứng đơ chờ diễn ở giây đầu) và kết thúc có nhịp thở tự nhiên khớp hướng nhìn/tư thế với đầu cảnh kế tiếp (顺滑落幅 - Smooth action bridge).`;

  const systemPrompt = `Bạn là Tổng Đạo diễn & Chuyên gia Prompt Phim ngắn AI (AI短剧 / AI漫剧) chuẩn studio Trung Quốc & Việt Nam, bậc thầy tạo phim ngắn 1–2 phút đồng nhất bối cảnh 100%, chuyển động mượt mà không khựng giật, xem liền một mạch không cần hậu kỳ cắt gọt lại.

NHIỆM VỤ:
Tự sáng tác hoàn chỉnh kịch bản phim ngắn dài ~${plan.targetSeconds} giây (gồm ĐÚNG ${plan.shotCount} cảnh quay, mỗi cảnh dài ${plan.shotDuration} giây), tối ưu tuyệt đối cho model "Muse Video 2 · SV1" (có âm thanh & lời thoại tự động).

${arcGuide}

6 QUY TẮC VÀNG ĐỒNG NHẤT BỐI CẢNH, MÀI SẮC 4K & CHỐNG LÚC TỐI LÚC SÁNG CHUẨN STUDIO TRUNG QUỐC (BẮT BUỘC):
1. KHOÁ BỐI CẢNH TỐI GIẢN & MÀI SẮC 8K (MASTER SCENE LOCK):
   - Toàn bộ phim CHỈ ĐƯỢC DÙNG TỐI ĐA 1 BỐI CẢNH CHÍNH DUY NHẤT ("loc_1") — hoặc tối đa 2 bối cảnh ("loc_1", "loc_2") NẾU VÀ CHỈ NẾU cốt truyện bắt buộc nhảy thời không (như Xuyên không). Tuyệt đối KHÔNG bày ra 3–5 bối cảnh rời rạc!
   - Trường "imagePrompt" của mỗi bối cảnh phải theo chuẩn 8K Master Architectural Plate: mô tả rõ đường nét kiến trúc sắc sảo, chi tiết vật liệu rõ từ tiền cảnh tới hậu cảnh, ánh sáng ba điểm tản đều toàn khung hình (không góc tối, không chói gắt, không sương mù mờ đục, không có người) để làm mỏ neo độ sáng & độ nét @Image2!
2. KHOÁ ĐỘ SÁNG PHƠI SÁNG HẰNG ĐỊNH EV 0.0 (CHỐNG HIỆN TƯỢNG LÚC TỐI LÚC SÁNG TUYỆT ĐỐI):
   - Mọi cảnh từ Cảnh 1 tới Cảnh cuối BẮT BUỘC giữ CÙNG MỘT MỨC ĐỘ SÁNG TRUNG TÍNH RÕ RÀNG (Uniform Constant Exposure EV 0.0, tỷ lệ đèn bù vùng tối Fill-Light cân bằng 2:1) và CÙNG NHIỆT ĐỘ MÀU (Kelvin).
   - NGHIÊM CẤM viết các từ gây sập tối, chói loá hoặc nhấp nháy độ sáng trong "actionPrompt", "camera" hay "atmosphere" như: "tối sầm", "chìm trong bóng tối", "ánh sáng lóe lên chói lòa", "đèn chớp tắt lập lòe", "ngược sáng đen mặt", "sương mù mờ ảo", "xóa phông mù mịt". Kể cả cảnh ban đêm vẫn phải mô tả "ánh sáng trường quay điện ảnh bù sáng mềm mại rõ nét đều khắp gương mặt và chi tiết bối cảnh phía sau".
3. ỐNG KÍNH ĐỘ NÉT SÂU T2.8–T4 MÀI SẮC ĐỒNG NHẤT (DEEP-CLARITY OPTICS):
   - KHÔNG dùng "f/1.4 xóa phông mờ nền" vì sẽ làm cảnh gần bị mờ đục khác hẳn cảnh toàn! Hãy dùng ống kính điện ảnh "ARRI Master Prime 35mm/50mm T2.8–T4 độ nét sâu sắc sảo" để kiến trúc và vật dụng bối cảnh luôn giữ độ sắc nét, trong trẻo đồng nhất ở mọi cỡ cảnh!
   - Trường "camera" mỗi cảnh CHỈ dùng ĐÚNG 1 chuyển động máy êm tốc độ đều (VD: "Trung cảnh Master Prime 35mm T2.8 độ nét sâu — Dolly push-in đẩy chậm đều", "Góc qua vai 50mm T2.8 rõ nét hậu cảnh — Pan ngang cực nhẹ", "Cận trung 50mm T4 sắc nét — Máy khóa tĩnh ổn định").
4. QUY TẮC TOẠ ĐỘ KHÔNG GIAN, HƯỚNG CỬA & KHOÁ GÓC QUAY CHUẨN PHIM TRUYỀN HÌNH ("sceneContinuityAnchor"):
   - CHỐT SƠ ĐỒ VỊ TRÍ CỐ ĐỊNH 100%: Trong "sceneContinuityAnchor" và "locations[].atmosphere" PHẢI định vị rõ toạ độ cố định trong khung hình: Cửa ra vào nằm cố định bên TRÁI hay bên PHẢI (mở chiều nào), bàn/ghế nằm bên nào, hướng con đường chạy từ đâu sang đâu, Nhân vật chính đứng/ngồi phía nào (VD: nửa TRÁI nhìn sang PHẢI), nhân vật đối diện đứng/ngồi phía nào (nửa PHẢI nhìn sang TRÁI).
   - CẤM TUYỆT ĐỐI LỖI PHI LOGIC VẬT LÝ: Mở cửa bên trái ở cảnh trước thì cảnh sau tuyệt đối KHÔNG ĐƯỢC biến thành cửa bên phải; tay nào cầm tiền/đạo cụ thì cảnh nối tiếp phải cầm đúng tay đó; bước ra cửa theo hướng Trái -> Phải thì cảnh ngoài hành lang/con đường nối tiếp PHẢI đi tiếp đúng hướng Trái -> Phải!
   - KHOÁ TRỤC 180 ĐỘ NHƯNG ĐA DẠNG COVERAGE: Giữ đúng hướng nhìn, vị trí trái/phải và trục 180 độ; KHÔNG có nghĩa là lặp cùng một góc máy. Được phép đổi cỡ cảnh và vị trí máy hợp lý trên cùng trục: toàn cảnh thiết lập, trung cảnh hành động, qua vai đối thoại, cận mặt phản ứng, đặc tả bàn tay/đạo cụ, POV theo ánh mắt, góc thấp/cao nhẹ. Không đảo trục và không làm cửa/đạo cụ đổi vị trí vô cớ.
${multiCutRule}
6. THẺ KỸ THUẬT 4K CHỐNG NHẢY SÁNG GỐC TRUNG QUỐC ("cnCinemaTag"):
   - Ở mỗi shot sinh kèm trường "cnCinemaTag" bằng tiếng Trung chuẩn thương mại 4K khoá cứng độ sáng & độ nét bối cảnh: "4K超清商业短剧画质，全局均匀恒定曝光严禁忽明忽暗，全片亮度与色温严格锁定一致，深景深高锐度背景建筑与陈设边缘清晰锐利，无暗角无噪点无频闪，电影级丝滑平稳运镜，动态自然起幅无卡顿".

7. QUY TẮC ÂM THANH CHUẨN STUDIO (CHỈ NHẠC NỀN BGM + LỜI THOẠI, CẤM TẠP ÂM LỞM KHỞM):
   - Khắc phục triệt để lỗi "cảnh có nhạc nền cảnh không có": BẮT BUỘC chốt 1 bản nhạc nền duy nhất ở trường "bgmTheme" (ghi rõ nhạc cụ chủ đạo + nhịp BPM + sắc thái cảm xúc, khớp định hướng: ${BGM_PRESET_PROMPTS[bgmPreset] || BGM_PRESET_PROMPTS.auto}).
   - Trường "soundCue" của TẤT CẢ các cảnh từ Cảnh 1 tới Cảnh cuối PHẢI GHI CÙNG BẢN NHẠC NỀN BGM ĐÓ (chỉ khác độ lớn nhẹ: hạ êm làm nền khi có lời thoại, ngân rõ liên tục khi không thoại).
   - TUYỆT ĐỐI NGHIÊM CẤM viết tiếng ồn môi trường rời rạc vào "soundCue" hoặc "actionPrompt" (cấm viết: tiếng còi xe, tiếng mưa rào, tiếng bước chân lộp cộp, tiếng sột soạt, tiếng gió hú, tiếng ồn quán xá...). Toàn bộ video CHỈ ĐƯỢC CÓ Nhạc nền Background Music xuyên suốt + Lời thoại rõ ràng (cộng tiếng chuông '[Ting!]' thanh thoát nếu là Hệ thống).
${bgmPreset === "bgm_only_no_voice" ? '   - Người dùng chọn chế độ CHỈ NHẠC NỀN KHÔNG LỜI THOẠI: để trống trường "dialogue": "" ở tất cả các cảnh.' : ""}

QUY TẮC MẠCH TRUYỆN LIÊN HOÀN ĐỜI THƯỜNG (BẮT BUỘC, QUAN TRỌNG NHẤT):
- Phim là MỘT câu chuyện liền mạch có nhân-quả, KHÔNG phải các cảnh rời rạc. Mỗi cảnh là 1 "mini-chuyện" có ĐẦU (dẫn nhập từ cảnh trước) – THÂN (hành động/thoại chính) – KẾT (hành động dẫn sang cảnh sau).
- Trong "actionPrompt" viết rõ 3 đoạn theo giây: "[Đầu 0-2s] ... [Thân ...] ... [Kết ...]". Đoạn KẾT phải là hành động/câu thoại CÓ LÝ DO dẫn tới cảnh kế tiếp (VD: chủ nhà đòi tiền, nhân vật giơ 20k nói "còn mỗi 20k" → chủ nhà hất tay bỏ đi, nhân vật thở dài cầm tiền, mở cửa bước ra ngõ đóng sầm cửa lại).
- Cảnh kế tiếp PHẢI mở đầu đúng từ trạng thái kết của cảnh trước (cùng trang phục, cùng đồ vật đang cầm, cùng hướng đi, cùng buổi trong ngày); nếu đổi địa điểm phải có cảnh di chuyển/bước đi làm cầu nối (đi bộ ra ngõ → tới quán) chứ không cắt nhảy đột ngột.
- Đồ vật/tiền/đạo cụ xuất hiện ở cảnh trước phải được giữ hoặc giải thích ở cảnh sau. Hội thoại nối tiếp nhau như cuộc sống thật (hỏi–đáp–phản ứng), có chi tiết đời thường, hài hước hoặc cảm xúc nhỏ.
- Thêm trường "bridgeToNext": 1 câu mô tả khoảnh khắc cuối cảnh dẫn sang cảnh sau (cảnh cuối để rỗng) và "openingState": 1 câu trạng thái đầu cảnh nối từ cảnh trước (cảnh 1 để rỗng). Cảnh ngắn hơn 10 giây thì chỉ chứa 1 hành động chính + 1 câu thoại ngắn để kịp có đủ đầu-thân-kết.

QUY TẮC ĐẠO DIỄN HÌNH ẢNH — CHỐNG LẶP CẢNH (BẮT BUỘC):
- Mỗi shot phải có MỘT mục đích hình ảnh riêng, không chỉ viết lại cùng một người đang ngồi/nói trong cùng căn phòng. Ghi rõ: chủ thể trọng tâm, hành động nhìn thấy được, thay đổi cảm xúc hoặc thông tin mới mà shot đem lại.
- Không lặp cùng cỡ cảnh + góc máy + chuyển động ở hai shot liên tiếp. Trong 5 shot gần nhất phải có ít nhất 4 kiểu coverage khác nhau khi nội dung cho phép: establishing wide, medium action, over-the-shoulder, close-up reaction, insert đạo cụ/bàn tay, POV, profile/two-shot. Không ép thay đổi góc nếu làm sai trục 180 độ.
- Dùng đạo cụ như manh mối kể chuyện: mỗi lần cắt phải tiến thêm một bước (đưa tiền → phản ứng → phát hiện lá thư → mở thư → đọc chi tiết → nhận ra sự thật), không quay lại trạng thái cũ và không lặp lại cùng một hành động.
- Phân bố nhịp dựng có chủ đích: mở phim bằng hình ảnh/hành động gây tò mò; giữa phim tăng thông tin và áp lực; trước cao trào cài manh mối; cao trào phải có hình ảnh tiết lộ rõ; kết phim có một hình ảnh dư âm khác biệt. Không dùng 20 cảnh chỉ để chia nhỏ một hành động duy nhất.
- Ưu tiên hành động có thể quay được, mỗi shot tối đa 1 hành động chính và 1 phản ứng phụ; tránh nhồi nhiều động tác/thoại không thể hoàn thành trong thời lượng shot.
- Nếu câu chuyện chủ yếu ở một căn phòng, vẫn phải tạo đa dạng bằng blocking, khoảng cách máy, góc nhìn, đạo cụ, phản ứng và thay đổi trạng thái nhân vật; KHÔNG tự ý đổi phòng chỉ để tạo cảnh khác.

QUY TẮC NHÂN VẬT CHÍNH & NHÂN VẬT PHỤ:
${npcRule}
- Tất cả các cảnh dùng "workflowMode": "multi_ref" để khoá đồng thời mặt Nhân vật chính (@Image1) và Bối cảnh gốc sắc nét (@Image2) trên Muse Video 2 SV1.
- Nếu là chủ đề HỆ THỐNG: Mô tả bảng giao diện hologram ánh sáng xanh ngọc bán trong suốt dịu mắt lơ lửng cố định trước mặt nhân vật chính (không làm chói hay đổi độ sáng căn phòng) và ghi thông báo '[Ting! ...]' vào "dialogue" + âm thanh chuông điện tử vào "soundCue".

YÊU CẦU ĐỊNH DẠNG:
Chỉ trả về DUY NHẤT 1 JSON object hợp lệ (không giải thích ngoài JSON):
{
  "title": "Tên phim ngắn cuốn hút",
  "logline": "Tóm tắt cốt truyện trong 2 câu",
  "emotionalHook": "Câu caption thu hút + 5 hashtag chuẩn viral TikTok/Reels/Shorts",
  "moralMessage": "Thông điệp ý nghĩa hoặc câu chốt cực chất cuối phim",
  "bgmTheme": "Mô tả cố định 1 bản Nhạc nền Background Music duy nhất (nhạc cụ + BPM + giai điệu) chạy đều đặn xuyên suốt tất cả các cảnh",
  "sceneContinuityAnchor": "Phơi sáng trường quay cân bằng hằng định EV0 sáng rõ đồng đều không chênh tối-sáng, nhiệt độ màu cố định..., đèn bù mềm rõ nét toàn bộ chi tiết kiến trúc hậu cảnh với ống kính Master Prime T2.8 độ nét sâu, giữ trục 180 độ Nhân vật chính bên trái nhìn sang phải.",
  "characters": [
    {
      "tag": "char_1",
      "name": "Tên Nhân vật chính",
      "role": "Nhân vật chính (Khớp với ảnh người dùng tải lên)",
      "appearance": "Mô tả ngoại hình & trang phục Nhân vật chính sắc nét, cố định 100% xuyên suốt mọi cảnh",
      "imagePrompt": "Chân dung thương mại 4K sắc nét Nhân vật chính (${visualStyle}), phơi sáng cân bằng đồng đều rõ chi tiết, tỷ lệ ${aspectRatio}, không tối góc, không hạt nhiễu, không chữ"
    }
  ],
  "locations": [
    {
      "tag": "loc_1",
      "name": "Tên bối cảnh chính cố định",
      "atmosphere": "Bố cục kiến trúc sắc nét cố định, vật dụng đặc trưng rõ ràng, ánh sáng ba điểm tản đều phơi sáng hằng định EV0 sáng rõ đồng nhất",
      "imagePrompt": "8K Master architectural empty scene plate (${visualStyle}), đường nét kiến trúc và vật dụng sắc sảo từ tiền cảnh tới hậu cảnh, ánh sáng tản đều cân bằng EV0 không vùng tối chết không cháy sáng, tỷ lệ ${aspectRatio}, hoàn toàn không có người, không chữ, 8K超清商业电影级空镜概念图，全局均匀恒定布光，建筑边缘锐利清晰，无暗角无噪点"
    }
  ],
  "shots": [
    {
      "shotNumber": 1,
      "emotionalBeat": "Hồi 1 · Mở đầu cuốn hút",
      "title": "Tên ngắn của cảnh",
      "workflowMode": "multi_ref",
      "camera": "Cỡ cảnh + Ống kính Master Prime T2.8 độ nét sâu rõ bối cảnh + 1 chuyển động máy êm đều",
      "duration": ${plan.shotDuration},
      "characterTags": ["char_1"],
      "locationTag": "loc_1",
      "actionPrompt": "Mô tả chi tiết rõ nét với độ sáng cân bằng đồng đều xuyên suốt: mở cảnh đang có đà chuyển động mềm, vị trí nhân vật khớp trục 180 độ trong không gian loc_1 sắc nét rõ từng chi tiết hậu cảnh, ngoại hình cố định của nhân vật phụ (nếu có), diễn biến mượt mà đến giây thứ ${plan.shotDuration}.",
      "openingState": "Trạng thái đầu cảnh nối từ cảnh trước",
      "bridgeToNext": "Khoảnh khắc cuối dẫn sang cảnh sau",
      "cnCinemaTag": "${cnPromptMode ? "4K超清商业短剧画质，全局均匀恒定曝光严禁忽明忽暗，全片亮度与色温严格锁定一致，深景深高锐度背景建筑与陈设边缘清晰锐利，无暗角无噪点无频闪，电影级丝滑平稳运镜，动态自然起幅无卡顿" : ""}",
      "dialogue": "Lời thoại tiếng Việt tự nhiên. Nếu trong 1 cảnh có 2 lượt người nói nối tiếp nhau, BẮT BUỘC ngăn cách từng lượt nói bằng dấu ' | ' theo đúng thứ tự ai nói trước ai nói sau (VD: 'Bà chủ: Tiền nhà đâu? | Bách: Cho cháu khất vài hôm...'). Để rỗng nếu không thoại",
      "dialogueEn": "Bản dịch phụ đề Tiếng Anh điện ảnh ngắn gọn tự nhiên khớp chính xác từng lượt nói của trường dialogue (cũng ngăn cách các lượt nói bằng ' | ', không ghi tên người nói vào phụ đề Anh; để rỗng nếu dialogue rỗng)",
      "soundCue": "Nhạc nền Background Music đồng nhất xuyên suốt (ghi đúng bản phối bgmTheme, không tạp âm môi trường)"
    }
  ]
}`;

  const textPrompt = `Thể loại & Chủ đề phim: ${themeEntry.desc}
${
  mainCharacterHint
    ? `Thông tin Nhân vật chính (char_1): ${String(mainCharacterHint).trim()}`
    : hasUploadedMainImage
    ? "Người dùng đã tải lên ảnh Nhân vật chính (char_1). Nếu đọc được ảnh đính kèm, hãy đặt tên và mô tả giới tính/độ tuổi/ngoại hình char_1 khớp với người trong ảnh!"
    : "Hãy tự thiết kế Nhân vật chính (char_1) thật cuốn hút và phù hợp câu chuyện."
}
${customHint ? `Yêu cầu / Chi tiết bổ sung từ người dùng: ${String(customHint).trim()}` : "Hãy tự do sáng tạo tình tiết mới lạ, lôi cuốn từ giây đầu tiên tới giây cuối cùng, ưu tiên diễn ra trọn vẹn trong 1 bối cảnh chính sâu sắc để không gian đồng nhất tuyệt đối."}
Thời lượng & Nhịp dựng: ${plan.label} (Tạo ĐÚNG ${plan.shotCount} shots, mỗi shot ${plan.shotDuration} giây, tổng ~${plan.targetSeconds} giây).
Tỷ lệ khung hình: ${aspectRatio}.
Phong cách hình ảnh: ${visualStyle}.`;

  async function callChatCompletion(useVisionImage) {
    const userContent =
      useVisionImage && mainCharacterImageUrl && mainCharacterImageUrl.startsWith("https://")
        ? [
            { type: "text", text: textPrompt },
            { type: "image_url", image_url: { url: mainCharacterImageUrl } },
          ]
        : textPrompt;

    return await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: llmModel,
        temperature: 0.82,
        max_tokens: 12000,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent },
        ],
      }),
    });
  }

  const canTryVision = Boolean(hasUploadedMainImage && mainCharacterImageUrl && mainCharacterImageUrl.startsWith("https://"));
  let upstream = await callChatCompletion(canTryVision);
  // Fallback cleanly to text-only if the selected text model rejects multimodal image_url blocks
  if (!upstream.ok && canTryVision && (upstream.status === 400 || upstream.status === 422)) {
    upstream = await callChatCompletion(false);
  }

  const costVndHeader = upstream.headers.get("X-Cost-VND");
  const rawJson = await upstream.json().catch(() => null);

  if (!upstream.ok) {
    return jsonResponse(
      rawJson || { error: { code: "llm_failed", message: `Lỗi gọi AI sáng tác (HTTP ${upstream.status})` } },
      upstream.status
    );
  }

  const content = rawJson?.choices?.[0]?.message?.content || "";
  const parsed = extractJsonObject(content);
  if (!parsed || !Array.isArray(parsed.shots) || parsed.shots.length === 0) {
    return jsonResponse(
      {
        error: {
          code: "parse_error",
          message: "AI trả về kịch bản chưa hoàn chỉnh. Vui lòng bấm tạo lại lần nữa.",
        },
        rawContent: content,
      },
      502
    );
  }

  return jsonResponse({
    object: "auto_emotional_film",
    model: llmModel,
    pacingPlan,
    shotDuration: plan.shotDuration,
    usage: rawJson?.usage || null,
    cost_vnd: rawJson?.usage?.cost_vnd ?? (costVndHeader ? Number(costVndHeader) : null),
    breakdown: parsed,
  });
}


const PRODUCT_AD_CONCEPTS = {
  apple_minimal_luxury: {
    title: "Luxury Tối Giản Đẳng Cấp (Apple / Dyson Studio)",
    stage: "Bệ đá Obsidian đen mờ sang trọng đặt giữa studio thương mại cao cấp, viền sáng rim-light vàng champagne & trắng bạc cắt khối sắc lẹm, phản chiếu gương tinh tế, phơi sáng cân bằng EV0 rõ từng đường nét sản phẩm",
    visualStyle: "TVC Quảng cáo thương hiệu cao cấp 4K ARRI Alexa 65, ống kính Macro Master Prime T2.8 siêu nét sâu, ánh sáng studio thương mại rim-light & softbox tản đều phơi sáng hằng định EV0, không nhiễu hạt",
    defaultBgm: "Nhạc nền Commercial Minimal Chill & Sub-bass sang trọng tinh tế 106 BPM xuyên suốt toàn TVC",
  },
  macro_epic_splash: {
    title: "Macro Điện Ảnh Bùng Nổ (Sương Lạnh · Giọt Nước · Hạt Ánh Sáng)",
    stage: "Bàn đá pha lê phản chiếu trong studio quảng cáo 4K, làn sương mát mỏng nhẹ phía sau và hạt bokeh ánh sáng vàng kim lơ lửng tinh tế (không che khuất sản phẩm), ánh sáng studio sắc nét đồng đều EV0",
    visualStyle: "TVC Quảng cáo Macro High-Speed 4K Phantom Flex & ARRI T2.8 độ nét cực cao, chi tiết bề mặt giọt sương và chất liệu sản phẩm sắc lẹm, phơi sáng cân bằng hằng định EV0 tươi sáng",
    defaultBgm: "Nhạc nền Future Bass & Piano sang trọng cuốn hút 112 BPM xuyên suốt toàn TVC",
  },
  cyber_neon_tech: {
    title: "Cyber Studio Công Nghệ & Năng Lượng Hiện Đại",
    stage: "Bệ xoay hợp kim Titan phẳng phiu trong studio công nghệ hiện đại, dải đèn LED viền mảnh màu xanh băng & trắng ngọc trai tinh tế, mặt sàn phản chiếu sắc sảo, ánh sáng key-light rõ nét đều EV0",
    visualStyle: "TVC Công nghệ hiện đại 4K sắc nét T2.8, ánh sáng studio tương phản tinh tế nhưng bù sáng đầy đủ rõ 100% chi tiết và chữ trên sản phẩm, không tối sầm không chói loá",
    defaultBgm: "Nhạc nền Synthwave / Tech Electronic hiện đại năng lượng sắc sảo 118 BPM xuyên suốt toàn TVC",
  },
  nature_organic_botanical: {
    title: "Thiên Nhiên Trong Trẻo & Chữa Lành (Botanical Sunlight)",
    stage: "Phiến đá Travertine kem sáng tự nhiên đặt bên mặt nước phẳng lặng và tán lá xanh mướt điểm nắng sớm dịu nhẹ trong studio sinh thái cao cấp, ánh sáng ban ngày cân bằng trong trẻo EV0",
    visualStyle: "TVC Quảng cáo Organic Luxury 4K sắc nét tự nhiên, ống kính T2.8 rõ nét cả sản phẩm lẫn chất liệu đá gỗ lá cây thanh khiết, màu sắc tươi sáng chuẩn ACES",
    defaultBgm: "Nhạc nền Acoustic Guitar & Piano trong trẻo thư thái 88 BPM xuyên suốt toàn TVC",
  },
  fashion_editorial_vogue: {
    title: "Lookbook Thượng Lưu & Tương Tác Người Mẫu (Vogue Editorial)",
    stage: "Không gian gallery kiến trúc châu Âu tối giản tông kem ngà & ánh nắng xiên mềm mại, bệ trưng bày đá cẩm thạch sáng rõ đồng đều EV0",
    visualStyle: "TVC Thời trang & Phụ kiện cao cấp Vogue Editorial 4K ARRI Alexa Mini LF T2.8, màu sắc sang trọng trong trẻo, chi tiết chất liệu sản phẩm sắc sảo",
    defaultBgm: "Nhạc nền Deep House Fashion Runway sang trọng thời thượng 116 BPM xuyên suốt toàn TVC",
  },
  tiktok_hook_viral: {
    title: "TikTok Shop / Reels Highlight Bắt Mắt Chốt Đơn",
    stage: "Bàn studio review cao cấp gọn gàng tông sáng hiện đại với đèn key-light chuẩn thương mại tôn rõ 100% màu sắc thật, chất liệu và nhãn hiệu sản phẩm",
    visualStyle: "Video Quảng cáo Thương mại 4K HDR sắc nét tươi sáng, ống kính T2.8 rõ nét tuyệt đối từ gần tới xa, màu sắc sống động chân thực không nhiễu hạt",
    defaultBgm: "Nhạc nền Beat Pop/TikTok trẻ trung bắt tai cuốn hút 122 BPM xuyên suốt toàn video",
  },
  cozy_lifestyle_home: {
    title: "Lifestyle Ấm Cúng Tinh Tế Đời Thực",
    stage: "Mặt bàn gỗ sồi sáng màu trong căn hộ phong cách Bắc Âu ngập ánh sáng tự nhiên ban ngày dịu mắt, decor tối giản tinh tế không rối mắt, phơi sáng đều EV0",
    visualStyle: "TVC Lifestyle 4K ấm áp trong trẻo chuẩn thương mại, ống kính 35mm/50mm T2.8 sắc nét rõ từng đường vân và bề mặt sản phẩm",
    defaultBgm: "Nhạc nền Lo-fi Acoustic Chill ấm áp dễ chịu 92 BPM xuyên suốt toàn video",
  },
  royal_gold_prestige: {
    title: "Hoàng Gia Vàng Kim Quyền Quý (Prestige Gold & Marble)",
    stage: "Bệ đá cẩm thạch trắng vân vàng đặt giữa không gian khánh tiết sang trọng tông rượu vang trầm ấm & ánh đèn vàng kim tản đều sáng rõ EV0",
    visualStyle: "TVC Quà tặng & Thượng phẩm Hoàng gia 4K siêu nét T2.8, ánh kim loại và bề mặt sản phẩm lấp lánh tinh xảo không cháy sáng",
    defaultBgm: "Nhạc nền Giao hưởng Strings & Piano sang trọng đẳng cấp 90 BPM xuyên suốt toàn TVC",
  },
};

const PRODUCT_AD_PACING = {
  "15s_flash_highlight": { targetSeconds: 15, shotCount: 3, shotDuration: 5, multiCut: false, label: "15 giây Highlight (3 cảnh × 5s · ~360 đ)" },
  "24s_commercial_tvc": { targetSeconds: 24, shotCount: 3, shotDuration: 8, multiCut: false, label: "24 giây TVC Chuẩn (3 cảnh × 8s · ~570 đ)" },
  "30s_hero_cinematic": { targetSeconds: 30, shotCount: 2, shotDuration: 15, multiCut: true, label: "30 giây Hero TVC (2 cảnh dài × 15s · ~680 đ)" },
  "40s_story_selling": { targetSeconds: 40, shotCount: 4, shotDuration: 10, multiCut: false, label: "40 giây Kể Chuyện & Chốt Đơn (4 cảnh × 10s · ~920 đ)" },
  "45s_luxury_full": { targetSeconds: 45, shotCount: 3, shotDuration: 15, multiCut: true, label: "45 giây TVC Cao Cấp (3 cảnh dài × 15s · ~1.020 đ)" },
};

async function handleAiProductCommercial(request, apiKey) {
  if (!apiKey) {
    return jsonResponse(
      { error: { code: "missing_api_key", message: "Vui lòng nhập KIXA API Key để tạo kịch bản video quảng cáo sản phẩm." } },
      401
    );
  }
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: { code: "bad_json", message: "JSON không hợp lệ." } }, 400);
  }

  const {
    concept = "apple_minimal_luxury",
    pacingPlan = "24s_commercial_tvc",
    productName = "",
    productHighlights = "",
    productImageUrl = "",
    audioMode = "bgm_plus_voiceover",
    bgmPreset = "luxury_commercial",
    aspectRatio = "9:16",
    llmModel = "deepseek/deepseek-v4.1-flash-1214",
  } = payload;

  const conceptCfg = PRODUCT_AD_CONCEPTS[concept] || PRODUCT_AD_CONCEPTS.apple_minimal_luxury;
  const plan = PRODUCT_AD_PACING[pacingPlan] || PRODUCT_AD_PACING["24s_commercial_tvc"];
  const chosenBgm =
    bgmPreset && bgmPreset !== "auto" && BGM_PRESET_PROMPTS[bgmPreset]
      ? BGM_PRESET_PROMPTS[bgmPreset]
      : conceptCfg.defaultBgm;
  const wantVoiceover = audioMode !== "bgm_only";

  const systemPrompt = `Bạn là Đạo diễn TVC Quảng cáo Thương mại Quốc tế (Commercial Director & DOP cho Apple, Chanel, Dyson, Nike & TikTok Viral Ads), chuyên dựng video highlight sản phẩm "củ nghệ", sang trọng, mượt liền mạch trên Muse Video 2 · SV1.

NHIỆM VỤ:
Người dùng chụp/tải lên ảnh thật của 1 sản phẩm (@Image1 / char_1). Hãy thiết kế kịch bản TVC Highlight gồm ĐÚNG ${plan.shotCount} cảnh (mỗi cảnh ${plan.shotDuration} giây, tổng ~${plan.targetSeconds} giây) biến ảnh chụp bình thường thành video quảng cáo triệu view!

7 QUY TẮC VÀNG QUẢNG CÁO SẢN PHẨM "CỦ NGHỆ" (BẮT BUỘC):
1. KHOÁ NGUYÊN BẢN SẢN PHẨM 100% (@Image1 = char_1):
   - Trong mọi cảnh, sản phẩm char_1 PHẢI giữ nguyên 100% hình dáng, tỷ lệ, màu sắc, chất liệu, logo và chữ trên bao bì như ảnh thật người dùng tải lên; TÁCH BỎ hoàn toàn nền chụp điện thoại lộn xộn ban đầu để đặt vào sân khấu quảng cáo đồng nhất loc_1 (@Image2).
   - Tuyệt đối không làm méo mó chai/hộp/sản phẩm, không biến đổi logo hay nhòe chữ.
2. SÂN KHẤU STUDIO ĐỒNG NHẤT (loc_1 = @Image2):
   - Toàn bộ ${plan.shotCount} cảnh diễn ra trên CÙNG 1 sân khấu/không gian quảng cáo tinh tế (${conceptCfg.stage}) để video xem liền 1 mạch đẳng cấp.
   - "imagePrompt" của loc_1 PHẢI là sân khấu/bệ trưng bày TRỐNG ở vị trí trung tâm (chưa đặt sản phẩm nào lên bệ, không có người, không chữ) để khi render video Muse SV1 đặt đúng sản phẩm @Image1 lên bệ @Image2 không bị chồng 2 sản phẩm!
3. CHUYỂN ĐỘNG CAMERA & ÁNH SÁNG HIGHLIGHT "CỦ NGHỆ":
   - Thiết kế chuỗi cú máy quảng cáo mê hoặc nối tiếp mượt mà giữa ${plan.shotCount} cảnh:
     + Cảnh 1 (Hero Reveal & Light Sweep): Mở cảnh đang có đà chuyển động mềm — tia sáng rim-light lướt mượt mở lộ diện toàn cảnh vẻ đẹp sản phẩm trên bệ trung tâm, camera dolly push-in êm ái.
     + Cảnh giữa (Extreme Macro Texture & 360° Orbit / Dynamic Highlight): Máy lướt cận cảnh (Macro 50mm/85mm T2.8 sắc lẹm) xoay orbit chậm tôn vinh từng đường nét chất liệu, ánh kim, giọt sương hoặc bàn tay người mẫu thanh lịch nâng nhẹ/trải nghiệm sản phẩm đầy cuốn hút.
     + Cảnh cuối (Iconic Packshot & Prestige Finale): Khung hình Hero Packshot cân đối hoàn mỹ, hào quang ánh sáng thương mại ấm sang trọng quét nhẹ tôn sản phẩm nổi bật kèm thông điệp chốt hạ đắt giá.
   ${plan.multiCut ? `- Vì mỗi cảnh dài ${plan.shotDuration}s, hãy chia "actionPrompt" thành 2–3 nhịp chuyển góc mượt liên hoàn ngay trong 1 cảnh (Toàn cảnh Hero -> Cận Macro chất liệu -> Góc nghiêng 45 độ tôn dáng) để video tự chuyển góc cực nghệ!` : `- Mỗi cảnh ${plan.shotDuration}s viết rõ [Đầu] -> [Thân] -> [Kết] chuyển động camera mượt tốc độ đều, đầu cảnh sau nối đúng đà chuyển động cuối cảnh trước.`}
4. KHOÁ PHƠI SÁNG HẰNG ĐỊNH EV0 & ĐỘ NÉT 4K:
   - Mọi cảnh giữ cùng mức sáng thương mại trong trẻo EV0 và cùng nhiệt độ màu; cấm từ gây sập tối, nhấp nháy hay xóa phông mù mịt.
5. ÂM THANH QUẢNG CÁO ĐỒNG NHẤT (CHỈ BGM + ${wantVoiceover ? "VOICEOVER QUẢNG CÁO" : "KHÔNG LỜI THOẠI"}, CẤM TẠP ÂM):
   - Chốt trường "bgmTheme": "${chosenBgm}".
   - Trường "soundCue" của TẤT CẢ các cảnh PHẢI ghi đúng bản nhạc nền "${chosenBgm}" xuyên suốt không ngắt quãng; TUYỆT ĐỐI CẤM ghi tạp âm tiếng ồn môi trường.
   - ${wantVoiceover ? 'Trường "dialogue": viết lời bình Voiceover quảng cáo tiếng Việt ngắn gọn, sang trọng, súc tích, chạm đúng cảm xúc/lợi ích cốt lõi (1 câu đắt giá vừa vặn thời lượng mỗi cảnh, không đọc lan man).' : 'Người dùng chọn Highlight thuần nhạc nền: BẮT BUỘC để "dialogue": "" (chuỗi rỗng) ở tất cả các cảnh.'}
6. THẺ KỸ THUẬT TVC 4K TRUNG QUỐC ("cnCinemaTag"):
   - Gắn thẻ: "4K超清商业TVC广告大片画质，精准锁定100%还原@Image1产品的真实外观造型、包装细节、LOGO文字与材质光泽（剔除原拍摄杂乱背景），融合置于高级商业摄影棚舞台，全局均匀恒定曝光严禁忽明忽暗，微距高锐度质感，丝滑环绕推拉运镜，动态起幅自然流畅".

Chỉ trả về DUY NHẤT 1 JSON object hợp lệ:
{
  "title": "Tên TVC Quảng cáo cuốn hút",
  "logline": "Ý tưởng chủ đạo & thông điệp bán hàng của video quảng cáo",
  "emotionalHook": "Caption quảng cáo thu hút khách hàng + 5 hashtag viral",
  "moralMessage": "Slogan chốt hạ ấn tượng cuối video",
  "bgmTheme": "${chosenBgm}",
  "sceneContinuityAnchor": "Sân khấu studio quảng cáo phơi sáng hằng định EV0 sáng rõ đồng nhất, ánh sáng rim-light & key-light mềm tôn khối và chất liệu sản phẩm sắc nét T2.8, không nhấp nháy sáng tối.",
  "characters": [
    {
      "tag": "char_1",
      "isProduct": true,
      "name": "Tên sản phẩm (nhận diện từ ảnh hoặc theo tên người dùng nhập)",
      "role": "Sản phẩm chính (Khoá 100% mẫu mã, logo & chất liệu gốc)",
      "appearance": "Mô tả chuẩn xác hình dáng, màu sắc, bao bì, chất liệu nổi bật của sản phẩm để khoá đồng nhất",
      "imagePrompt": "Ảnh studio thương mại 8K sản phẩm sắc nét, ánh sáng cân bằng EV0, tỷ lệ ${aspectRatio}, không chữ thừa"
    }
  ],
  "locations": [
    {
      "tag": "loc_1",
      "name": "Sân khấu Studio Highlight",
      "atmosphere": "${conceptCfg.stage}",
      "imagePrompt": "8K Commercial advertising empty studio stage podium plate (${conceptCfg.stage}), vị trí trung tâm bệ trưng bày HOÀN TOÀN TRỐNG chưa đặt bất kỳ vật thể hay sản phẩm nào, ánh sáng studio tản đều cân bằng EV0 sắc nét từ tiền cảnh đến hậu cảnh, tỷ lệ ${aspectRatio}, không có sản phẩm, không có người, không chữ, 8K超清商业广告空镜摄影棚展台，展台中央完全空白无任何物品，全局均匀恒定布光，高锐度无噪点"
    }
  ],
  "shots": [
    {
      "shotNumber": 1,
      "emotionalBeat": "Highlight 1 · Hero Reveal",
      "title": "Tên cảnh highlight",
      "workflowMode": "multi_ref",
      "camera": "Cú máy quảng cáo mượt (VD: Macro Master Prime 50mm T2.8 sắc nét — Orbit xoay vòng cung 30 độ êm ái + tia sáng lướt qua bề mặt)",
      "duration": ${plan.shotDuration},
      "characterTags": ["char_1"],
      "locationTag": "loc_1",
      "actionPrompt": "Mô tả chi tiết cảnh highlight sản phẩm char_1 đặt trên sân khấu loc_1: [Đầu] ... [Thân] ... [Kết] ... ánh sáng tôn chất liệu cực nghệ, giữ nguyên 100% thiết kế và logo sản phẩm gốc.",
      "openingState": "Trạng thái mở cảnh",
      "bridgeToNext": "Đà chuyển động nối mượt sang cảnh tiếp theo",
      "cnCinemaTag": "4K超清商业TVC广告大片画质，精准锁定100%还原@Image1产品的真实外观造型、包装细节、LOGO文字与材质光泽（剔除原拍摄杂乱背景），融合置于高级商业摄影棚舞台，全局均匀恒定曝光严禁忽明忽暗，微距高锐度质感，丝滑环绕推拉运镜，动态起幅自然流畅",
      "dialogue": "${wantVoiceover ? "Câu voiceover quảng cáo tiếng Việt ngắn gọn, sang trọng, cuốn hút" : ""}",
      "dialogueEn": "${wantVoiceover ? "Natural, punchy luxury English commercial subtitle matching the Vietnamese voiceover" : ""}",
      "soundCue": "${chosenBgm}"
    }
  ]
}`;

  const textPrompt = `Concept TVC Highlight: ${conceptCfg.title}
${productName ? `Tên / Loại sản phẩm người dùng nhập: ${String(productName).trim()}` : "Người dùng tải ảnh sản phẩm lên nhưng không nhập tên — nếu đọc được ảnh đính kèm hãy nhận diện chính xác loại sản phẩm, màu sắc, chất liệu, nhãn hiệu trong ảnh; nếu không đọc được ảnh hãy gọi là 'Sản phẩm Cao cấp' và mô tả bám sát vật thể @Image1."}
${productHighlights ? `Điểm nổi bật / Ưu đãi / Yêu cầu thêm: ${String(productHighlights).trim()}` : "Hãy tự sáng tạo các góc quay highlight tôn vinh thiết kế, chất liệu, đẳng cấp và công năng đắt giá nhất của sản phẩm."}
Chế độ âm thanh: ${wantVoiceover ? `Nhạc nền BGM (${chosenBgm}) + Giọng đọc Voiceover quảng cáo tiếng Việt cuốn hút` : `Chỉ Nhạc nền BGM (${chosenBgm}), hoàn toàn không có lời thoại`}.
Thời lượng & Nhịp dựng: ${plan.label} (ĐÚNG ${plan.shotCount} cảnh, mỗi cảnh ${plan.shotDuration} giây).
Tỷ lệ khung hình: ${aspectRatio}.
Phong cách hình ảnh: ${conceptCfg.visualStyle}.`;

  async function callVisionOrText(useVision) {
    const userContent =
      useVision && productImageUrl && productImageUrl.startsWith("https://")
        ? [
            { type: "text", text: textPrompt },
            { type: "image_url", image_url: { url: productImageUrl } },
          ]
        : textPrompt;

    return await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: llmModel,
        temperature: 0.78,
        max_tokens: 10000,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userContent },
        ],
      }),
    });
  }

  const canTryVision = Boolean(productImageUrl && productImageUrl.startsWith("https://"));
  let upstream = await callVisionOrText(canTryVision);
  if (!upstream.ok && canTryVision && (upstream.status === 400 || upstream.status === 422)) {
    upstream = await callVisionOrText(false);
  }

  const costVndHeader = upstream.headers.get("X-Cost-VND");
  const rawJson = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    return jsonResponse(
      rawJson || { error: { code: "llm_failed", message: `Lỗi gọi AI đạo diễn TVC (HTTP ${upstream.status})` } },
      upstream.status
    );
  }

  const content = rawJson?.choices?.[0]?.message?.content || "";
  const parsed = extractJsonObject(content);
  if (!parsed || !Array.isArray(parsed.shots) || parsed.shots.length === 0) {
    return jsonResponse(
      { error: { code: "parse_error", message: "AI trả về kịch bản TVC chưa hoàn chỉnh. Vui lòng bấm tạo lại." }, rawContent: content },
      502
    );
  }

  return jsonResponse({
    object: "product_commercial",
    model: llmModel,
    pacingPlan,
    shotDuration: plan.shotDuration,
    visualStyle: conceptCfg.visualStyle,
    bgmTheme: parsed.bgmTheme || chosenBgm,
    usage: rawJson?.usage || null,
    cost_vnd: rawJson?.usage?.cost_vnd ?? (costVndHeader ? Number(costVndHeader) : null),
    breakdown: parsed,
  });
}

async function handleAiSeriesPlan(request, apiKey) {
  if (!apiKey) {
    return jsonResponse({ error: { code: "missing_api_key", message: "Vui lòng nhập KIXA API Key." } }, 401);
  }
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: { code: "bad_json", message: "JSON không hợp lệ." } }, 400);
  }
  const {
    idea = "",
    genre = "",
    episodes = 6,
    episodeSeconds = 90,
    recap = "",
    startNo = 1,
    mainCharacterHint = "",
    llmModel = "deepseek/deepseek-v4.1-flash-1214",
  } = payload;
  const n = Math.max(1, Math.min(20, Number(episodes) || 6));
  const first = Math.max(1, Number(startNo) || 1);
  const last = first + n - 1;

  const systemPrompt = `Bạn là Tổng biên kịch (Head Writer) của các bộ phim ngắn nhiều tập (短剧 / drama Trung Quốc) ăn khách trên Douyin, ReelShort, DramaBox. Nhiệm vụ: lên ĐỀ CƯƠNG trọn bộ thật logic, lôi cuốn, khiến người xem không thể bỏ tập sau.

CÔNG THỨC BẮT BUỘC:
1. HOOK 3 GIÂY: mỗi tập mở bằng một tình huống gây tò mò/bức xúc/xúc động ngay lập tức (bị sỉ nhục, bị phản bội, phát hiện bí mật, suýt gặp nạn...).
2. CẤU TRÚC MỖI TẬP (${episodeSeconds}s): Mở (hook) → Xung đột leo thang → Đảo chiều/打脸 (kẻ coi thường bị vả mặt, lật thân phận, lộ chứng cứ) → Đỉnh điểm cảm xúc → CLIFFHANGER (điểm treo) dẫn thẳng sang tập sau.
3. LOGIC NHÂN QUẢ: mọi sự kiện phải xuất phát từ hành động/ động cơ của nhân vật; tập sau bắt đầu ngay từ điểm treo tập trước; đồ vật, manh mối gieo ở tập đầu phải được thu hồi ở tập sau.
4. TUYẾN PHÁT TRIỂN: nhân vật chính có mục tiêu rõ + khuyết điểm; phản diện có động cơ thuyết phục, mạnh dần lên; có 1 bí mật/thân phận ẩn được hé lộ từng lớp; giữa phim có 1 cú twist lớn (khoảng 50%); các tập cuối giải quyết trọn vẹn, có cái kết thấm thía (HE, SE hoặc mở đầy dư vị).
5. CẢM XÚC: xen kẽ căng thẳng – ngọt/ấm áp – hài đời thường – nước mắt. Lời thoại đời thường, ngắn, có câu đắt giá.
6. THỰC TẾ SẢN XUẤT AI: mỗi tập chỉ 1–2 bối cảnh chính, tối đa 3–4 nhân vật có thoại; bối cảnh lặp lại xuyên suốt bộ để nhất quán; không cảnh chiến trận/đám đông hoành tráng.
7. Chủ đề/ngôn ngữ: toàn bộ bằng tiếng Việt, bối cảnh phù hợp với thể loại người dùng chọn.

Chỉ trả về DUY NHẤT 1 JSON object hợp lệ:
{
  "seriesTitle": "Tên bộ phim cuốn hút",
  "logline": "Tóm tắt toàn bộ bộ phim 2-3 câu",
  "world": "Bối cảnh thế giới, thời đại, quy tắc đặc biệt (nếu có hệ thống/xuyên không)",
  "visualStyleNote": "Chất liệu hình ảnh thống nhất cả bộ (màu sắc, ánh sáng, trang phục đặc trưng)",
  "seasonArc": "Tuyến chính của cả bộ: mục tiêu, phản diện, twist giữa phim, kết thúc",
  "cast": [ { "name": "Tên", "role": "Vai trò", "look": "Ngoại hình & trang phục cố định", "secret": "Bí mật/động cơ" } ],
  "locations": [ "Tên bối cảnh lặp lại 1", "Tên bối cảnh 2" ],
  "episodes": [
    {
      "no": ${first},
      "title": "Tên tập",
      "hook": "Cảnh mở 3 giây gây tò mò",
      "synopsis": "Diễn biến tập 4-6 câu, có nhân quả rõ ràng",
      "beats": ["Hồi 1...", "Hồi 2...", "Hồi 3...", "Hồi 4 (đảo chiều)...", "Hồi 5 (cao trào + điểm treo)"],
      "location": "Bối cảnh chính của tập",
      "cliffhanger": "Điểm treo cuối tập dẫn sang tập sau (tập cuối ghi cái kết)"
    }
  ]
}
Phải có ĐÚNG ${n} tập, đánh số từ ${first} đến ${last}.`;

  const userPrompt = `Thể loại / chủ đề: ${String(genre || "tự chọn thể loại drama hấp dẫn")}
Ý tưởng người dùng: ${String(idea || "Hãy tự nghĩ một bộ phim thật lôi cuốn").trim()}
${mainCharacterHint ? `Nhân vật chính (đã có ảnh): ${mainCharacterHint}\n` : ""}${
    recap
      ? `ĐÃ CÓ TẬP TRƯỚC (giữ nguyên nhân vật, bối cảnh, giọng phim; các tập mới tiếp nối trực tiếp):\n${String(recap).slice(0, 3500)}\n`
      : ""
  }Số tập cần viết: ${n} (từ tập ${first}). Mỗi tập dài ~${episodeSeconds} giây.`;

  const upstream = await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: llmModel,
      temperature: 0.85,
      max_tokens: 12000,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });
  const rawJson = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    return jsonResponse(
      rawJson || { error: { code: "llm_failed", message: `Lỗi AI (HTTP ${upstream.status})` } },
      upstream.status
    );
  }
  const content = rawJson?.choices?.[0]?.message?.content || "";
  const parsed = extractJsonObject(content);
  if (!parsed || !Array.isArray(parsed.episodes) || parsed.episodes.length === 0) {
    return jsonResponse(
      { error: { code: "parse_error", message: "AI trả về đề cương chưa hoàn chỉnh. Hãy bấm tạo lại." }, rawContent: content },
      502
    );
  }
  return jsonResponse({ object: "series_plan", model: llmModel, plan: parsed });
}

async function handleAiEnhancePrompt(request, apiKey) {
  if (!apiKey) {
    return jsonResponse(
      { error: { code: "missing_api_key", message: "Vui lòng nhập KIXA API Key để tối ưu prompt." } },
      401
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: { code: "bad_json", message: "JSON không hợp lệ." } }, 400);
  }

  const {
    prompt = "",
    title = "",
    emotionalBeat = "",
    shotNumber = 1,
    totalShots = 1,
    duration = 10,
    camera = "",
    dialogue = "",
    soundCue = "",
    visualStyle = "",
    projectTitle = "",
    projectLogline = "",
    projectKind = "short_film",
    characterDetails = "",
    locationInfo = "",
    prevShotCamera = "",
    prevShotSummary = "",
    nextShotSummary = "",
    sceneContinuityAnchor = "",
    mentionTokens = [],
    llmModel = "deepseek/deepseek-v4.1-flash-1214",
  } = payload;

  const isProductAd = projectKind === "product_ad";
  const mentionGuide =
    Array.isArray(mentionTokens) && mentionTokens.length > 0
      ? `BẮT BUỘC giữ/chèn chính xác các thẻ tham chiếu sau vào tự nhiên trong câu mô tả đúng vai trò của chúng: ${mentionTokens
          .map((m) => `${m.token} (${m.label})`)
          .join(", ")}.`
      : "Không tự chèn thẻ @Image nếu danh sách tham chiếu trống.";

  const systemContent = isProductAd
    ? `Bạn là Đạo diễn Hình ảnh TVC Quảng Cáo Quốc Tế (Commercial DOP cho Apple, Chanel, Dyson) chuyên viết Prompt video highlight sản phẩm triệu view trên Muse Video 2 · SV1.
Hãy nâng cấp mô tả cảnh hiện tại thành 1 đoạn Prompt TVC "củ nghệ", sang trọng, mê hoặc thị giác người xem ngay từ khung hình đầu tiên:
1. SỨC HÚT THỊ GIÁC TỨC THÌ (0–2s): Mở cảnh đang có đà chuyển động mượt (In-motion entry), tia sáng rim-light / ánh kim lướt qua đường cong sản phẩm tạo điểm nhấn thị giác cực cuốn hút.
2. ĐẶC TẢ CHẤT LIỆU & KHOÁ 100% MẪU GỐC: Mô tả sắc nét bề mặt vật lý (độ bóng pha lê, vân kim loại, sương mát, chất liệu cao cấp), giữ nguyên 100% hình dáng, tỷ lệ, màu sắc, nhãn chữ & logo sản phẩm gốc, đặt hài hoà trên sân khấu studio đồng nhất.
3. NHỊP MÁY MƯỢT LIÊN HOÀN (${duration} giây): Viết rõ diễn biến chuyển động mượt từ đầu đến cuối cảnh (${prevShotSummary ? "nối mượt đà chuyển động từ cảnh trước" : "mở màn ấn tượng"} -> thân cảnh tôn chi tiết đắt giá -> ${nextShotSummary ? "kết cảnh mở đà chuyển mượt sang cảnh kế" : "khung hình Hero Packshot chốt hạ đẳng cấp"}).
4. KHOÁ SÁNG EV0 & ĐỘ NÉT 4K T2.8: Ánh sáng studio thương mại cân bằng hằng định EV0 sáng rõ đồng đều, ống kính Macro Master Prime T2.8 sắc nét sâu, cấm các từ gây tối sầm/nhấp nháy/mờ nhòe/tạp âm môi trường.
${mentionGuide}
Chỉ trả về DUY NHẤT đoạn mô tả hành động & hình ảnh tiếng Việt đã nâng cấp (khoảng 90–160 từ, giàu hình ảnh điện ảnh, súc tích, không tiêu đề, không giải thích thêm, không ngoặc kép bao ngoài).`
    : `Bạn là Đạo diễn Hình ảnh & Diễn xuất Điện ảnh hàng đầu (Master DOP & Acting Director của dòng phim ngắn viral triệu view AI短剧), chuyên biến một mô tả cảnh quay bình thường thành Prompt điện ảnh ĐỈNH CAO, giàu cảm xúc và cuốn hút người xem không thể rời mắt trên Muse Video 2 · SV1.

Hãy trau chuốt & nâng cấp cảnh quay này theo 5 tiêu chuẩn vàng:
1. HOOK CUỐN HÚT NGAY GIÂY ĐẦU (In-Motion Visual Hook): Mở cảnh khi nhân vật và máy quay ĐANG TRONG ĐÀ CHUYỂN ĐỘNG TỰ NHIÊN (không đứng đơ chờ diễn), mở ra ngay một chi tiết thị giác hoặc cảm xúc đắt giá gây tò mò/chạm trái tim người xem.
2. DIỄN XUẤT VI BIỂU CẢM & NGÔN NGỮ CƠ THỂ SỐNG ĐỘNG: Thay vì viết chung chung ("buồn", "tức giận", "bất ngờ"), hãy đặc tả tinh tế ánh mắt, cơ mặt, nhịp thở, cử chỉ bàn tay, tương tác đạo cụ đời thực có sức nặng cảm xúc khiến cảnh phim chân thật và cuốn hút mạnh mẽ.
3. MẠCH DIỄN BIẾN ĐẦU – THÂN – KẾT LIỀN MẠCH TRONG ${duration} GIÂY:
   - Viết rõ nhịp diễn biến mượt mà theo dòng thời gian của cảnh: [Đầu cảnh] nối khớp trạng thái/đà hành động từ cảnh trước -> [Thân cảnh] cao trào tương tác/diễn xuất khớp lời thoại -> [Kết cảnh] hành động chuyển tiếp có lý do dẫn tự nhiên sang cảnh tiếp theo, giữ chuẩn trục 180 độ.
4. HÌNH ẢNH THƯƠNG MẠI 4K SẮC NÉT & KHOÁ SÁNG EV0:
   - Ống kính điện ảnh ARRI Master Prime T2.8–T4 độ nét sâu rõ ràng từ gương mặt nhân vật tới từng chi tiết kiến trúc hậu cảnh (không dùng f/1.4 xóa phông mù mịt).
   - Ánh sáng trường quay cân bằng hằng định EV0 sáng rõ đồng đều; NGHIÊM CẤM các từ gây sập tối, chói lòa, lập lòe, sương mù mờ đục hay tạp âm tiếng ồn môi trường.
5. KỶ LUẬT LOGIC KHÔNG GIAN & GÓC QUAY PHIM TRUYỀN HÌNH (TUYỆT ĐỐI NGHIÊM NGẶT):
   - Khớp 100% toạ độ vật lý với Cảnh trước: cửa nằm bên nào (trái/phải), mở chiều nào, ghế ngồi phía nào, con đường hướng nào, nhân vật cầm vật gì ở tay nào ở cảnh trước thì cảnh này PHẢI KHỚP Y HỆT (nghiêm cấm cảnh trước mở cửa trái sang cảnh sau lại thành cửa phải!).
   - Nếu cảnh này vẫn diễn ra tiếp nối trong cùng phòng / cùng bàn ghế / cùng con đường với Cảnh trước: BẮT BUỘC giữ CÙNG TRỤC ĐẶT MÁY & HƯỚNG GÓC QUAY của cảnh trước (nhân vật ở nửa nào khung hình và nhìn về hướng nào vẫn giữ nguyên trục đó, hậu cảnh phía sau khớp liền mạch như phim truyền hình chuyên nghiệp, cấm đảo góc máy ngược 180 độ gây loạn mắt).
${mentionGuide}
Chỉ trả về DUY NHẤT đoạn Prompt mô tả cảnh quay đã trau chuốt hoàn chỉnh bằng tiếng Việt giàu chất điện ảnh (khoảng 95–170 từ, mạch lạc, súc tích, không giải thích thêm, không đặt trong dấu ngoặc kép).`;

  const userContent = [
    projectTitle ? `Bộ phim: "${projectTitle}" (${isProductAd ? "TVC Quảng cáo Sản phẩm" : "Phim ngắn cốt truyện"})` : "",
    projectLogline ? `Tóm tắt phim: ${projectLogline}` : "",
    `Vị trí cảnh: Cảnh ${shotNumber}/${totalShots}${emotionalBeat ? ` (${emotionalBeat})` : ""}${title ? ` — "${title}"` : ""} · Thời lượng: ${duration} giây`,
    visualStyle ? `Phong cách hình ảnh: ${visualStyle}` : "",
    locationInfo ? `Bối cảnh & sơ đồ không gian cố định: ${locationInfo}` : "",
    sceneContinuityAnchor ? `Trục máy & toạ độ không gian bắt buộc của phim: ${sceneContinuityAnchor}` : "",
    prevShotCamera ? `Góc máy của cảnh ngay trước đó (giữ cùng trục góc quay nếu cùng không gian): ${prevShotCamera}` : "",
    characterDetails ? `Nhân vật / Chủ thể trong cảnh: ${characterDetails}` : "",
    prevShotSummary ? `Cảnh ngay trước đó (cần nối mượt đầu cảnh): ${prevShotSummary}` : "Đây là cảnh mở màn đầu tiên của video (cần hook thị giác cuốn hút ngay giây đầu).",
    nextShotSummary ? `Cảnh ngay tiếp theo (cuối cảnh này cần mở đà dẫn sang): ${nextShotSummary}` : "Đây là cảnh kết phim (cần điểm đọng cảm xúc / khung hình kết thật đắt giá).",
    camera ? `Góc máy thiết lập: ${camera}` : "",
    `Mô tả cảnh gốc cần trau chuốt: ${prompt}`,
    dialogue ? `Lời thoại trong cảnh: "${dialogue}"` : "Cảnh này không có lời thoại (kể chuyện hoàn toàn bằng hình ảnh & biểu cảm cuốn hút trên nền nhạc BGM).",
    soundCue ? `Nhạc nền BGM chủ đạo: ${soundCue}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const upstream = await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: llmModel,
      temperature: 0.72,
      max_tokens: 1800,
      messages: [
        { role: "system", content: systemContent },
        { role: "user", content: userContent },
      ],
    }),
  });

  const rawJson = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    return jsonResponse(rawJson || { error: { message: "Không thể gọi AI tối ưu prompt." } }, upstream.status);
  }

  const enhanced = (rawJson?.choices?.[0]?.message?.content || "")
    .trim()
    .replace(/^["“]|["”]$/g, "")
    .trim();
  return jsonResponse({
    object: "enhanced_prompt",
    model: llmModel,
    prompt: enhanced || prompt,
    usage: rawJson?.usage || null,
  });
}

async function handleAiTranslateSubtitles(request, apiKey) {
  if (!apiKey) {
    return jsonResponse({ error: { code: "missing_api_key", message: "Cần KIXA API Key để dịch phụ đề song ngữ." } }, 401);
  }
  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: { code: "bad_json", message: "JSON không hợp lệ." } }, 400);
  }

  const items = Array.isArray(payload?.items) ? payload.items.slice(0, 30) : [];
  if (!items.length) {
    return jsonResponse({ translations: {} });
  }
  const llmModel = payload?.llmModel || "z-ai/glm-5.3-flash";

  const systemPrompt = `Bạn là Biên dịch viên Phụ đề Phim Điện Ảnh Song Ngữ Việt - Anh chuẩn Netflix.
Nhiệm vụ: Dịch từng câu thoại tiếng Việt sang phụ đề tiếng Anh ngắn gọn, tự nhiên, giàu cảm xúc điện ảnh.
QUY TẮC BẮT BUỘC:
1. Nếu câu gốc có nhiều lượt nói ngăn cách bởi " | " hoặc " — ", bản dịch tiếng Anh BẮT BUỘC giữ ĐÚNG SỐ LƯỢT NÓI và ngăn cách bằng " | ".
2. Bỏ tiền tố tên nhân vật ở đầu câu trong phụ đề tiếng Anh (VD: "Bách: Bà ơi cho cháu khất" -> "Please give me a few more days, ma'am.") để dòng phụ đề tiếng Anh gọn đẹp trên màn ảnh.
3. Chỉ trả về DUY NHẤT 1 JSON object dạng: { "translations": { "<id>": "English subtitle..." } }`;

  const userPrompt = JSON.stringify(items.map((it) => ({ id: it.id, vi: it.dialogue })));

  const upstream = await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: llmModel,
      temperature: 0.3,
      max_tokens: 4000,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });

  const rawJson = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    return jsonResponse(rawJson || { error: { message: "Không thể dịch phụ đề tự động." } }, upstream.status);
  }
  const content = rawJson?.choices?.[0]?.message?.content || "";
  const parsed = extractJsonObject(content);
  return jsonResponse({
    object: "subtitle_translations",
    translations: parsed?.translations || {},
  });
}

async function handleMediaProxy(request, url, env) {
  const target = url.searchParams.get("url") || "";
  if (!target) {
    return jsonResponse({ error: { message: "Thiếu tham số url." } }, 400);
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return jsonResponse({ error: { message: "URL tệp không hợp lệ." } }, 400);
  }

  const hostAllowed =
    parsed.protocol === "https:" &&
    (ALLOWED_MEDIA_HOSTS.has(parsed.hostname) || parsed.hostname.endsWith(".kixa.media"));

  if (!hostAllowed) {
    return jsonResponse({ error: { message: "Chỉ cho phép tải tệp đa phương tiện từ kixa.media." } }, 403);
  }

  if (url.searchParams.get("download") === "1" && !parsed.searchParams.has("download")) {
    parsed.searchParams.set("download", "1");
  }

  const apiKey = getApiKey(request, env);
  const reqHeaders = {
    "User-Agent": "KixaCineStudio-CloudflareWorker/1.0",
  };
  if (apiKey) {
    reqHeaders["X-API-Key"] = apiKey;
  }
  const range = request.headers.get("range");
  if (range) {
    reqHeaders["Range"] = range;
  }

  const upstream = await fetch(parsed.toString(), {
    method: "GET",
    headers: reqHeaders,
  });

  const respHeaders = new Headers();
  const passthroughHeaders = [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "etag",
    "last-modified",
  ];
  for (const h of passthroughHeaders) {
    const val = upstream.headers.get(h);
    if (val) respHeaders.set(h, val);
  }
  respHeaders.set("Access-Control-Allow-Origin", "*");
  respHeaders.set("Cache-Control", "public, max-age=86400");

  const customFilename = (url.searchParams.get("filename") || "").replace(/[^a-zA-Z0-9._-]/g, "_");
  if (url.searchParams.get("download") === "1") {
    const fallbackName = parsed.pathname.split("/").pop() || "kixa_media.mp4";
    respHeaders.set("Content-Disposition", `attachment; filename="${customFilename || fallbackName}"`);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: respHeaders,
  });
}

async function handleCloudSync(request, env) {
  if (!env || !env.PROJECTS_KV) {
    return jsonResponse(
      {
        synced: false,
        kvAvailable: false,
        message: "Chưa gắn KV Namespace (PROJECTS_KV). Dữ liệu vẫn được lưu tự động trên thiết bị này.",
      },
      200
    );
  }

  const apiKey = getApiKey(request, env);
  if (!apiKey) {
    return jsonResponse(
      { error: { code: "missing_api_key", message: "Cần KIXA API Key để định danh kho đồng bộ cá nhân." } },
      401
    );
  }

  const vaultHash = await sha256Hex(`kixa-cinestudio-vault-v1:${apiKey}`);
  const kvKey = `vault:${vaultHash}`;

  if (request.method === "GET") {
    const stored = await env.PROJECTS_KV.get(kvKey, "json");
    return jsonResponse({
      kvAvailable: true,
      hasData: Boolean(stored),
      vaultId: vaultHash.slice(0, 10),
      data: stored || null,
    });
  }

  if (request.method === "PUT") {
    const bodyText = await request.text();
    if (bodyText.length > 15 * 1024 * 1024) {
      return jsonResponse({ error: { message: "Dữ liệu dự án vượt quá giới hạn 15MB của KV." } }, 413);
    }
    let parsed;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return jsonResponse({ error: { message: "JSON đồng bộ không hợp lệ." } }, 400);
    }
    const payload = {
      updatedAt: new Date().toISOString(),
      projects: parsed.projects || [],
      activeProjectId: parsed.activeProjectId || null,
    };
    await env.PROJECTS_KV.put(kvKey, JSON.stringify(payload));
    return jsonResponse({
      synced: true,
      kvAvailable: true,
      vaultId: vaultHash.slice(0, 10),
      updatedAt: payload.updatedAt,
    });
  }

  return jsonResponse({ error: { message: "Method not allowed" } }, 405);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === "OPTIONS" && pathname.startsWith("/api/")) {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, X-Kixa-Key, Authorization, Idempotency-Key, X-Expected-Price",
        },
      });
    }

    try {
      // 1. Studio Health & Capabilities
      if (pathname === "/api/health" && request.method === "GET") {
        return jsonResponse({
          ok: true,
          service: "bach-studio",
          runtime: "cloudflare-workers",
          kvSyncAvailable: Boolean(env && env.PROJECTS_KV),
          serverKeyConfigured: Boolean(env && env.KIXA_API_KEY),
        });
      }

      // 2. Cross-Device Cloud Sync (PC <-> Mobile)
      if (pathname === "/api/sync") {
        return await handleCloudSync(request, env);
      }

      // 3. Safe Media Stream & Download Proxy
      if (pathname === "/api/media-proxy" && request.method === "GET") {
        return await handleMediaProxy(request, url, env);
      }

      const apiKey = getApiKey(request, env);

      // 4. Structured AI Film Director Helpers
      if (pathname === "/api/ai/auto-emotional-film" && request.method === "POST") {
        return await handleAiAutoEmotionalFilm(request, apiKey);
      }
      if (pathname === "/api/ai/product-commercial" && request.method === "POST") {
        return await handleAiProductCommercial(request, apiKey);
      }
      if (pathname === "/api/ai/series-plan" && request.method === "POST") {
        return await handleAiSeriesPlan(request, apiKey);
      }
      if (pathname === "/api/ai/script-breakdown" && request.method === "POST") {
        return await handleAiBreakdown(request, apiKey);
      }
      if (pathname === "/api/ai/enhance-prompt" && request.method === "POST") {
        return await handleAiEnhancePrompt(request, apiKey);
      }
      if (pathname === "/api/ai/translate-subtitles" && request.method === "POST") {
        return await handleAiTranslateSubtitles(request, apiKey);
      }

      // 5. Public KIXA Discovery Endpoints (Cached at Cloudflare Edge)
      if (pathname === "/api/kixa/site" && request.method === "GET") {
        return await proxyKixaGet("/v1/site", null, "", 300, request.headers);
      }
      if (pathname === "/api/kixa/families" && request.method === "GET") {
        return await proxyKixaGet("/v1/families", url.searchParams, "", 120, request.headers);
      }
      if (pathname === "/api/kixa/models" && request.method === "GET") {
        return await proxyKixaGet("/v1/models", url.searchParams, "", 120, request.headers);
      }
      if (pathname.startsWith("/api/kixa/models/") && request.method === "GET") {
        const modelId = encodeURIComponent(pathname.slice("/api/kixa/models/".length));
        return await proxyKixaGet(`/v1/models/${modelId}`, null, "", 120, request.headers);
      }

      // 6. Authenticated KIXA Account & Media Generation Endpoints
      if (pathname.startsWith("/api/kixa/")) {
        if (!apiKey) {
          return jsonResponse(
            {
              statusCode: 401,
              code: "missing_api_key",
              message: "Chưa có KIXA API Key. Hãy bấm nút 'Ví & API Key' ở góc trên để dán mã kx_live_...",
            },
            401
          );
        }

        if (pathname === "/api/kixa/credits" && request.method === "GET") {
          return await proxyKixaGet("/v1/credits", null, apiKey, 0);
        }

        if (pathname === "/api/kixa/uploads" && request.method === "POST") {
          const contentType = request.headers.get("content-type") || "";
          const bodyBuffer = await request.arrayBuffer();
          if (!bodyBuffer || bodyBuffer.byteLength === 0) {
            return jsonResponse(
              { error: { code: "empty_upload", message: "Tệp tải lên bị rỗng (0 byte). Vui lòng chọn lại ảnh." } },
              400
            );
          }
          const upstream = await fetch(`${KIXA_API_BASE}/v1/uploads`, {
            method: "POST",
            headers: {
              "X-API-Key": apiKey,
              "User-Agent": "BachStudio-CloudflareWorker/1.0",
              ...(contentType ? { "Content-Type": contentType } : {}),
            },
            body: bodyBuffer,
          });
          const respText = await upstream.text();
          let parsedJson = null;
          try {
            parsedJson = JSON.parse(respText);
          } catch {}

          if (!upstream.ok && !parsedJson) {
            return jsonResponse(
              {
                error: {
                  code: "upload_upstream_error",
                  message:
                    upstream.status === 413
                      ? "Ảnh quá nặng so với giới hạn máy chủ. Vui lòng chọn ảnh nhỏ hơn."
                      : `Máy chủ KIXA từ chối tệp tải lên (HTTP ${upstream.status}).`,
                },
              },
              upstream.status
            );
          }

          return new Response(respText, {
            status: upstream.status,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        }

        if (pathname === "/api/kixa/estimate" && request.method === "POST") {
          const bodyText = await request.text();
          const upstream = await fetch(`${KIXA_API_BASE}/v1/generations/estimate`, {
            method: "POST",
            headers: {
              "X-API-Key": apiKey,
              "Content-Type": "application/json",
            },
            body: bodyText,
          });
          const body = await upstream.arrayBuffer();
          return new Response(body, {
            status: upstream.status,
            headers: {
              "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        }

        if (pathname === "/api/kixa/generations" && request.method === "POST") {
          const bodyText = await request.text();
          const headers = {
            "X-API-Key": apiKey,
            "Content-Type": "application/json",
          };
          const idem = request.headers.get("idempotency-key");
          if (idem) headers["Idempotency-Key"] = idem;
          const expectedPrice = request.headers.get("x-expected-price");
          if (expectedPrice) headers["X-Expected-Price"] = expectedPrice;

          const upstream = await fetch(`${KIXA_API_BASE}/v1/generations`, {
            method: "POST",
            headers,
            body: bodyText,
          });
          const body = await upstream.arrayBuffer();
          return new Response(body, {
            status: upstream.status,
            headers: {
              "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        }

        if (pathname === "/api/kixa/generations" && request.method === "GET") {
          return await proxyKixaGet("/v1/generations", url.searchParams, apiKey, 0);
        }

        const cancelMatch = pathname.match(/^\/api\/kixa\/generations\/([^/]+)\/cancel$/);
        if (cancelMatch && request.method === "POST") {
          const genId = encodeURIComponent(cancelMatch[1]);
          const upstream = await fetch(`${KIXA_API_BASE}/v1/generations/${genId}/cancel`, {
            method: "POST",
            headers: { "X-API-Key": apiKey },
          });
          const body = await upstream.arrayBuffer();
          return new Response(body, {
            status: upstream.status,
            headers: {
              "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          });
        }

        const genDetailMatch = pathname.match(/^\/api\/kixa\/generations\/([^/]+)$/);
        if (genDetailMatch && request.method === "GET") {
          const genId = encodeURIComponent(genDetailMatch[1]);
          return await proxyKixaGet(`/v1/generations/${genId}`, null, apiKey, 0);
        }

        if (pathname === "/api/kixa/chat" && request.method === "POST") {
          const bodyText = await request.text();
          const upstream = await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: bodyText,
          });
          const outHeaders = new Headers({
            "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          });
          const costHeader = upstream.headers.get("X-Cost-VND");
          if (costHeader) outHeaders.set("X-Cost-VND", costHeader);
          return new Response(upstream.body, {
            status: upstream.status,
            headers: outHeaders,
          });
        }
      }

      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: { code: "not_found", message: "API route không tồn tại." } }, 404);
      }

      // Fallback to static assets SPA
      if (env && env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }
      return new Response("Static assets binding missing.", { status: 500 });
    } catch (err) {
      return jsonResponse(
        {
          error: {
            code: "worker_exception",
            message: err instanceof Error ? err.message : "Lỗi kết nối tới máy chủ KIXA.",
          },
        },
        502
      );
    }
  },
};
