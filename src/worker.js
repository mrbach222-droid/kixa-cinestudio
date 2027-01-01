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
      "actionPrompt": "Mô tả chi tiết hình ảnh, diễn xuất, biểu cảm, chuyển động vật lý, ánh sáng và âm thanh môi trường cho cảnh này. Nhắc rõ tên nhân vật và hành động cụ thể.",
      "dialogue": "Lời thoại nhân vật hoặc lời dẫn chuyện (để chuỗi rỗng nếu cảnh không có thoại)",
      "soundCue": "Âm thanh môi trường / nhạc nền (VD: Tiếng mưa rào nhẹ, tiếng màn trập máy ảnh cơ)"
    }
  ]
}

QUY TẮC CHỌN "workflowMode" CHO TỪNG SHOT:
- "multi_ref": Mặc định tốt nhất khi cảnh có nhân vật/bối cảnh cần giữ đúng mặt & trang phục từ hồ sơ nhân vật.
- "i2v": Cảnh toàn thiết lập không gian (Establishing shot) hoặc cảnh tĩnh giàu bố cục tạo từ 1 ảnh mở đầu.
- "start_end": Cảnh chuyển giao biến đổi không gian/thời gian mượt giữa khung đầu và khung cuối.
- "lipsync": Cảnh cận mặt nhân vật nói lời thoại quan trọng cần khớp môi chính xác.

Hãy tạo đúng ${clampedShots} shots có nhịp điệu điện ảnh rõ ràng (Mở đầu -> Cao trào -> Kết đọng cảm xúc).`;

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

const EMOTIONAL_THEMES = {
  random_touching:
    "Tự sáng tạo một câu chuyện đời thường Việt Nam mới lạ, tránh lối mòn cũ kỹ, có chi tiết đắt giá và cú lật mở (twist) nhân văn lấy nước mắt người xem ở hồi cuối.",
  parents_sacrifice:
    "Tình mẫu tử / phụ tử thầm lặng của cha mẹ nghèo lao động (giấu nỗi vất vả, nhường điều tốt nhất cho con, kỷ vật nhỏ bé bị hiểu lầm cho tới khi sự thật hé lộ).",
  loyal_pet:
    "Tình cảm trung thành vô điều kiện giữa chú chó hoặc chú mèo nhỏ với người chủ nghèo / người già neo đơn dưới mưa gió, đánh thức lòng trắc ẩn sâu sắc.",
  childhood_poverty:
    "Đứa trẻ nghèo vùng cao hoặc xóm trọ lao động quá đỗi hiểu chuyện, nâng niu từng đồng tiền lẻ hoặc món quà nhỏ dành cho người thân khiến người lớn nghẹn ngào.",
  stranger_kindness:
    "Lòng tốt âm thầm giữa những người xa lạ khốn khó giữa đêm mưa thành phố — người cho đi phần cuối cùng của mình và sự hồi đáp bất ngờ chạm tới trái tim.",
  elderly_loneliness:
    "Ông bà tuổi xế chiều neo đơn, trí nhớ lúc nhớ lúc quên nhưng tình thương dành cho con cháu vẫn vẹn nguyên qua một vật kỷ niệm bình dị.",
  redemption_twist:
    "Một người có vẻ ngoài lam lũ / bị hiểu lầm và xua đuổi suốt đầu phim, nhưng cú twist cuối phim tiết lộ sự hy sinh thầm lặng cứu giúp người khác của họ.",
  silent_hero:
    "Những người lao động thầm lặng trong đêm (cô lao công, chú bảo vệ già, người nhặt ve chai) với nghĩa cử cao đẹp không ai ngờ tới.",
};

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
    pacingPlan = "90s_cinema",
    customHint = "",
    aspectRatio = "9:16",
    visualStyle = "Điện ảnh 35mm chân thực, ánh sáng chiều sâu Kodak Vision3 500T, hạt phim tự nhiên",
    llmModel = "deepseek/deepseek-v4.1-flash-1214",
  } = payload;

  // Pacing plans optimized specifically for Muse Video 2 SV1 (70đ for 3s, 120đ for 5s, 190đ for 8s)
  const PACING_CONFIGS = {
    "60s_70d": { targetSeconds: 60, shotCount: 20, shotDuration: 3, label: "60 giây (20 cảnh × 3s · đúng gói 70 đ/cảnh)" },
    "75s_120d": { targetSeconds: 75, shotCount: 15, shotDuration: 5, label: "75 giây (15 cảnh × 5s · 120 đ/cảnh)" },
    "90s_cinema": { targetSeconds: 96, shotCount: 12, shotDuration: 8, label: "1 phút 36 giây (12 cảnh × 8s · 190 đ/cảnh)" },
    "120s_epic": { targetSeconds: 120, shotCount: 15, shotDuration: 8, label: "2 phút (15 cảnh × 8s · 190 đ/cảnh)" },
  };

  const plan = PACING_CONFIGS[pacingPlan] || PACING_CONFIGS["90s_cinema"];
  const themeInstruction = EMOTIONAL_THEMES[theme] || EMOTIONAL_THEMES.random_touching;

  const systemPrompt = `Bạn là Đạo diễn & Biên kịch Phim ngắn Điện ảnh Nhân văn hàng đầu Việt Nam, bậc thầy kể chuyện chạm vào lòng trắc ẩn và lấy nước mắt khán giả chỉ trong 1–2 phút.

NHIỆM VỤ:
Tự sáng tác hoàn toàn một kịch bản phim ngắn cảm động dài ~${plan.targetSeconds} giây (gồm ĐÚNG ${plan.shotCount} cảnh quay, mỗi cảnh dài ${plan.shotDuration} giây), tối ưu cho model video AI "Muse Video 2 · SV1" (giữ đồng nhất mặt nhân vật bằng ảnh tham chiếu và tạo âm thanh môi trường/thoại tự nhiên).

NGUYÊN TẮC KỂ CHUYỆN LẤY NƯỚC MẮT (CẤU TRÚC 5 HỒI):
1. Hồi 1 - Mở đầu giữ chân (Cảnh 1–2): Bắt đầu ngay bằng một hình ảnh cận cảnh đời thường gây tò mò và xót xa (đôi bàn tay nứt nẻ, hộp cơm nguội, ánh mắt ướt mưa, đồng tiền lẻ vuốt phẳng...).
2. Hồi 2 - Hoàn cảnh éo le & Thử thách (Cảnh 3 đến ~35% phim): Khắc họa sự thiếu thốn, sự hy sinh âm thầm hoặc sự hiểu lầm/lạnh nhạt của người đời.
3. Hồi 3 - Chi tiết chạm tim (Giữa phim): Một cử chỉ nâng niu nhỏ bé, sự nhẫn nại dịu dàng.
4. Hồi 4 - Cao trào vỡ òa / Cú Twist sự thật (~75%–90% phim): Lật mở lý do thật sự phía sau hành động đầu phim khiến người xem nghẹn lòng rơi nước mắt ("Show, don't tell" — dùng hình ảnh cận mặt, đôi mắt đỏ hoe, kỷ vật mở ra).
5. Hồi 5 - Dư âm nhân văn (1–2 cảnh cuối): Khoảnh khắc lắng đọng, ánh sáng ấm áp của lòng trắc ẩn kèm 1 câu thoại/lời dẫn sâu sắc nhớ mãi.

TỐI ƯU CHI PHÍ CHO MUSE 70Đ:
- Chỉ xây dựng tối đa 2 đến 3 nhân vật cốt lõi và 1 đến 2 bối cảnh chính để tiết kiệm tiền tạo ảnh gốc nhưng giữ mặt nhân vật đồng nhất 100% xuyên suốt ${plan.shotCount} cảnh.
- Tất cả các cảnh dùng "workflowMode": "multi_ref" (hoặc "i2v" cho đại cảnh không người) để chạy trọn gói trên Muse Video 2 SV1 siêu rẻ có sẵn âm thanh, không bắt người dùng thu âm ngoài.
- Trong "actionPrompt" của mỗi cảnh: mô tả thật chi tiết ngôn ngữ cơ thể, biểu cảm ánh mắt, giọt nước mắt, đạo cụ, ánh sáng điện ảnh Việt Nam chân thực để model Muse dựng hình giàu cảm xúc nhất.

YÊU CẦU ĐỊNH DẠNG:
Chỉ trả về DUY NHẤT 1 JSON object hợp lệ (không có văn bản giải thích ngoài JSON):
{
  "title": "Tên phim ngắn giàu cảm xúc",
  "logline": "Tóm tắt cốt truyện cảm động trong 2 câu",
  "emotionalHook": "Câu caption + 5 hashtag chuẩn viral TikTok/Reels/Shorts khơi gợi sự đồng cảm",
  "moralMessage": "Thông điệp nhân văn đọng lại cuối phim",
  "characters": [
    {
      "tag": "char_1",
      "name": "Tên nhân vật",
      "role": "Vai trò & độ tuổi",
      "appearance": "Mô tả cố định khuôn mặt, làn da, mái tóc, trang phục mộc mạc đặc trưng giữ nguyên suốt phim",
      "imagePrompt": "Prompt chi tiết vẽ ảnh chân dung nửa người nhân vật rõ nét khuôn mặt và trang phục trên nền ánh sáng điện ảnh tự nhiên (${visualStyle}), tỷ lệ ${aspectRatio}, không chữ"
    }
  ],
  "locations": [
    {
      "tag": "loc_1",
      "name": "Tên bối cảnh Việt Nam gần gũi",
      "atmosphere": "Ánh sáng, thời tiết, không khí cảm xúc",
      "imagePrompt": "Prompt chi tiết vẽ bối cảnh không có người (${visualStyle}), tỷ lệ ${aspectRatio}, giàu chiều sâu điện ảnh, không chữ"
    }
  ],
  "shots": [
    {
      "shotNumber": 1,
      "emotionalBeat": "Hồi 1 · Mở đầu chạm mắt",
      "title": "Tên ngắn của cảnh",
      "workflowMode": "multi_ref",
      "camera": "Cỡ cảnh & chuyển động máy (ưu tiên Đặc tả / Cận cảnh biểu cảm đôi mắt, bàn tay & Trung cảnh dolly chậm)",
      "duration": ${plan.shotDuration},
      "characterTags": ["char_1"],
      "locationTag": "loc_1",
      "actionPrompt": "Mô tả chi tiết diễn xuất tinh tế, biểu cảm khuôn mặt, hành động cụ thể, ánh sáng và bối cảnh trong ${plan.shotDuration} giây.",
      "dialogue": "Lời dẫn chuyện trầm ấm hoặc lời thoại ngắn đắt giá (để rỗng nếu cảnh diễn xuất im lặng lấy cảm xúc)",
      "soundCue": "Âm thanh tự nhiên & tiếng nhạc piano/violin mộc mạc nhẹ nhàng"
    }
  ]
}`;

  const userPrompt = `Chủ đề cảm xúc: ${themeInstruction}
${customHint ? `Gợi ý / Chi tiết người dùng muốn đưa thêm vào phim: ${String(customHint).trim()}` : "Hãy tự do sáng tạo cốt truyện mới mẻ, chân thật và lấy nước mắt nhất."}
Thời lượng & Nhịp dựng: ${plan.label} (Tạo ĐÚNG ${plan.shotCount} shots, mỗi shot ${plan.shotDuration} giây, tổng ~${plan.targetSeconds} giây).
Tỷ lệ khung hình: ${aspectRatio}.
Phong cách hình ảnh: ${visualStyle}.`;

  const upstream = await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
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
        { role: "user", content: userPrompt },
      ],
    }),
  });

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
    camera = "",
    dialogue = "",
    soundCue = "",
    visualStyle = "",
    mentionTokens = [],
    llmModel = "z-ai/glm-5.3-flash",
  } = payload;

  const mentionGuide =
    Array.isArray(mentionTokens) && mentionTokens.length > 0
      ? `BẮT BUỘC giữ/chèn đúng các thẻ tham chiếu sau vào câu mô tả đúng vai trò của chúng: ${mentionTokens
          .map((m) => `${m.token} (${m.label})`)
          .join(", ")}.`
      : "Không dùng thẻ @Image nếu không có tệp đính kèm.";

  const upstream = await fetch(`${KIXA_API_BASE}/v1/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: llmModel,
      temperature: 0.65,
      max_tokens: 1500,
      messages: [
        {
          role: "system",
          content: `Bạn là Đạo diễn Hình ảnh (DOP) chuyên viết prompt tạo video AI điện ảnh trên KIXA (Seedance 2.6, Kling 4.5, Wan 3.0, Muse Video 2).
Hãy nâng cấp mô tả cảnh quay thành 1 đoạn prompt tiếng Việt giàu hình ảnh điện ảnh (cỡ cảnh, chuyển động máy quay mượt, ánh sáng, chất liệu, biểu cảm tự nhiên, âm thanh/thoại nếu có).
${mentionGuide}
Chỉ trả về đúng nội dung prompt đã nâng cấp, không giải thích thêm, không đặt trong dấu ngoặc kép.`,
        },
        {
          role: "user",
          content: `Phong cách phim: ${visualStyle}
Góc máy: ${camera}
Mô tả cảnh hiện tại: ${prompt}
Lời thoại (nếu có): ${dialogue}
Âm thanh (nếu có): ${soundCue}`,
        },
      ],
    }),
  });

  const rawJson = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    return jsonResponse(rawJson || { error: { message: "Không thể gọi AI tối ưu prompt." } }, upstream.status);
  }

  const enhanced = (rawJson?.choices?.[0]?.message?.content || "").trim();
  return jsonResponse({
    object: "prompt_enhancement",
    prompt: enhanced,
    usage: rawJson?.usage || null,
    cost_vnd: rawJson?.usage?.cost_vnd ?? null,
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
      if (pathname === "/api/ai/script-breakdown" && request.method === "POST") {
        return await handleAiBreakdown(request, apiKey);
      }
      if (pathname === "/api/ai/enhance-prompt" && request.method === "POST") {
        return await handleAiEnhancePrompt(request, apiKey);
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
          const upstream = await fetch(`${KIXA_API_BASE}/v1/uploads`, {
            method: "POST",
            headers: {
              "X-API-Key": apiKey,
              ...(contentType ? { "Content-Type": contentType } : {}),
            },
            body: request.body,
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
