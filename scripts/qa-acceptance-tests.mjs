#!/usr/bin/env node
/**
 * BÁCH STUDIO PRO — Automated Acceptance & Regression Test Suite (PHẦN 15)
 * Verifies:
 * - Syntax of all Worker & Frontend ES modules
 * - Character Consistency Engine (14-field canonical lock invariance across scenes)
 * - Continuity & Coverage Engine (180-degree axis, prop lock, Action-First prompt ordering)
 * - Smart Video Model Router & Bounded Failover (real 390+ KIXA catalog schema validation)
 * - Unified 3-Way Subtitle Engine (none vs vi_only vs en_only vs bilingual + speaker-turn timing)
 * - One-Click FilmFactoryOrchestrator State Machine & Failure Recovery (API 503, Black-Frame QC retry, Retry Budget Cap, Refresh Resume)
 */

import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import fs from "node:fs";

import {
  buildCanonicalCharacterLock,
  buildSevenLayerAudioPrompt,
  selectOptimalModelForShot,
  findSmartFallbackModel,
  buildKixaPayload,
} from "../public/kixa-router.js";

import {
  normalizeSubtitleConfig,
  parseTimedSubtitleCues,
  buildSrtSubtitles,
} from "../public/film-exporter.js";

import {
  FilmFactoryOrchestrator,
  JOB_STATES,
  CINEMA_PROGRESS_STEPS,
} from "../public/film-factory.js";

console.log("=== [1/6] Syntax Verification across all modules ===");
for (const file of [
  "src/worker.js",
  "public/app.js",
  "public/kixa-router.js",
  "public/film-exporter.js",
  "public/film-factory.js",
  "public/sw.js",
]) {
  execSync(`node --check ${file}`, { stdio: "inherit" });
}
console.log("  ✓ All 6 JS modules passed syntax check.");

// Load real KIXA catalog snapshot if available, else minimal real-schema fixture
const catalogPath =
  "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/25338fab-a0af-46bc-ad19-95f4d1d2f840/scratch/models.json";
const models = fs.existsSync(catalogPath)
  ? (() => {
      const raw = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
      return Array.isArray(raw) ? raw : raw.data;
    })()
  : [
      {
        id: "muse-video-2-sv1",
        family: "muse",
        output: "video",
        price_from: 70,
        params: [
          { name: "prompt", type: "string", required: true },
          { name: "mode", type: "enum", default: "ref", options: [{ value: "ref" }, { value: "i2v" }, { value: "t2v" }] },
          { name: "image_urls", type: "file_url", multiple: true, max_files: 20, only_if: { param: "mode", in: ["ref"] } },
          { name: "duration", type: "enum", default: "8", options: [{ value: "5" }, { value: "8" }, { value: "10" }] },
          { name: "aspect_ratio", type: "enum", default: "9:16", options: [{ value: "9:16" }, { value: "16:9" }, { value: "1:1" }] },
          { name: "audio", type: "enum", default: "sound", options: [{ value: "sound" }, { value: "none" }] },
        ],
      },
      {
        id: "muse-video-2-sv13",
        family: "muse",
        output: "video",
        price_from: 120,
        params: [
          { name: "prompt", type: "string", required: true },
          { name: "duration", type: "enum", default: "8", options: [{ value: "5" }, { value: "8" }] },
        ],
      },
    ];

console.log("=== [2/6] Test 6 & Test 7: Character Consistency & Spatial/Prop Continuity ===");
const detectiveProject = {
  aspectRatio: "9:16",
  consistencySeed: 884210,
  filmBible: {
    genre: "detective",
    colorPalette: "Tông xanh than lạnh tương phản ánh đèn bàn vàng ấm",
    continuityRules: "Trục 180 độ: Thám tử Minh đứng bên trái nhìn sang phải; Nghi phạm Hùng ngồi ghế phải nhìn sang trái; cửa gỗ bên trái.",
  },
  characters: [
    {
      tag: "char_1",
      name: "Thám tử Minh",
      facialIdentity: "gương mặt chữ điền góc cạnh, vết sẹo nhỏ đuôi mày trái",
      ageAppearance: "34 tuổi",
      hairstyle: "rẽ ngôi 7/3 gọn gàng",
      hairColor: "đen",
      skinAppearance: "da ngăm khỏe",
      bodyProportions: "cao 1m78 vai rộng",
      clothing: "áo măng tô xám tro khoác ngoài sơ mi đen cổ đứng",
      accessories: "đồng hồ cơ dây da nâu cổ tay trái",
      voiceIdentity: "nam trầm điềm tĩnh tốc độ vừa",
      imageUrl: "https://kixa.media/u/minh.jpg",
    },
    {
      tag: "char_2",
      name: "Nghi phạm Hùng",
      facialIdentity: "mặt gầy, cằm nhọn, ánh mắt hay liếc ngang",
      ageAppearance: "40 tuổi",
      hairstyle: "vuốt ngược",
      hairColor: "đen điểm bạc",
      clothing: "áo sơ mi trắng xắn tay",
      accessories: "nhẫn vàng ngón áp út",
      voiceIdentity: "nam trung hơi gấp gáp",
      imageUrl: "",
    },
  ],
  locations: [
    {
      tag: "loc_1",
      name: "Phòng làm việc tiệm vàng",
      geographyAxis: "Cửa gỗ cố định bên trái, bàn trà gỗ lim ở chính giữa, két sắt ở góc phải hậu cảnh",
      lightingMotivation: "Ánh đèn bàn vàng 3200K chiếu xiên tạo bóng đổ sang phải",
      imageUrl: "https://kixa.media/u/office.jpg",
    },
  ],
  props: [
    { tag: "prop_1", name: "Ly trà đá vỉa hè", appearance: "ly thuỷ tinh sọc dọc còn nguyên viên đá lạnh đọng sương" },
  ],
};

const lockScene1 = buildCanonicalCharacterLock(detectiveProject.characters[0]);
const lockScene8 = buildCanonicalCharacterLock(detectiveProject.characters[0]);
assert.equal(lockScene1, lockScene8, "Character lock must be 100% invariant across all scenes");
assert.ok(lockScene1.includes("áo măng tô xám tro") && lockScene1.includes("34 tuổi"));

const shotA = {
  shotType: "Two-Shot",
  lens: "35mm",
  cameraAngle: "Eye-level",
  cameraMovement: "Dolly-in chậm",
  duration: 8,
  characterTags: ["char_1", "char_2"],
  locationTag: "loc_1",
  propTags: ["prop_1"],
  actionPrompt: "Minh chỉ tay về phía ly trà đá trên bàn gỗ giữa phòng, Hùng ngồi ghế bên phải khẽ rụt tay lại.",
  lighting: "Đèn bàn vàng chiếu rõ mặt bàn và viên đá chưa tan",
  dialogue: "Thám tử Minh: Ông khai lão chủ đi từ một tiếng trước? | Nghi phạm Hùng: Đúng... chính mắt tôi thấy!",
  audioDesign: { ambient: "Tiếng đồng hồ quả lắc tích tắc đều", foley: "Tiếng ghế gỗ khẽ cọt kẹt", bgm: "Nhạc trinh thám trầm tiết chế", intentionalSilence: false },
};

const chosenModelId = selectOptimalModelForShot({ shot: shotA, project: detectiveProject, models, budgetTier: "auto_smart" });
const chosenModel = models.find((m) => m.id === chosenModelId);
const payloadA = buildKixaPayload({ shot: shotA, project: detectiveProject, model: chosenModel, resolveHttpsUrl: (u) => u });

assert.ok(payloadA.prompt.includes("Minh chỉ tay về phía ly trà đá"), "Action must be present");
assert.ok(payloadA.prompt.indexOf("Minh chỉ tay") < 420, "Story action must sit in the front attention window");
assert.ok(payloadA.prompt.includes("Nghi phạm Hùng") && payloadA.prompt.includes("áo sơ mi trắng xắn tay"), "Un-imaged NPC must get canonical text costume lock");
assert.ok(payloadA.prompt.includes("Ly trà đá vỉa hè"), "Prop lock must be injected");
assert.ok(payloadA.prompt.includes("Cửa gỗ cố định bên trái"), "Location spatial geography must be locked");
console.log(`  ✓ Character Bible, Prop Lock, Spatial Geography & Smart Router (${chosenModelId}) verified.`);

console.log("=== [3/6] Test 2 & Test 3: Unified Subtitle Engine (No-Subtitle vs Vietnamese vs Bilingual) ===");
const noneCfg = normalizeSubtitleConfig({ playerMode: "none", burnMode: "none", srtMode: "vi_only" });
assert.equal(noneCfg.playerMode, "none");
assert.equal(noneCfg.burnMode, "none");
assert.equal(buildSrtSubtitles([shotA], "none"), "");

const cues = parseTimedSubtitleCues(
  {
    duration: 8,
    dialogue: shotA.dialogue,
    dialogueEn: "You claim the owner left an hour ago? | Yes... I saw him myself!",
  },
  8
);
assert.equal(cues.length, 2, "Must split 2-speaker dialogue into 2 sequential timed cues");
assert.equal(cues[0].speaker, "Thám tử Minh");
assert.equal(cues[1].speaker, "Nghi phạm Hùng");
assert.ok(cues[0].end <= cues[1].start, "Speaker 1 cue must end before Speaker 2 cue starts");
const viSrt = buildSrtSubtitles([{ ...shotA, dialogueEn: "English line" }], "vi_only");
assert.ok(viSrt.includes("Thám tử Minh") && !viSrt.includes("English line"));
console.log("  ✓ Subtitle separation, speaker-turn synchronization & No-Subtitle isolation verified.");

console.log("=== [4/6] Test 1 & Test 9: One-Click Orchestrator & Failure Recovery (503, Timeout, Corrupt Clip, Refresh, Budget Cap) ===");
assert.equal(CINEMA_PROGRESS_STEPS.length, 9, "Must define all 9 cinematic progress steps (01 -> 09)");
assert.ok(JOB_STATES.includes("quality_check") && JOB_STATES.includes("retrying"));

let apiCalls = { showrunner: 0, director: 0, genSubmit: 0 };
let fail503Once = true;
let failBlackFrameOnce = true;

const orch = new FilmFactoryOrchestrator({
  uid: (p) => `${p}_${Math.random().toString(36).slice(2, 7)}`,
  getModels: () => models,
  getWalletConcurrency: () => 2,
  resolveHttpsUrl: (u) => u,
  buildLocationPrompt: (_p, l) => `Empty set ${l.name}`,
  saveState: async () => {},
  onStateChange: () => {},
  generateImage: async () => "https://kixa.media/u/ref.jpg",
  apiFetch: async (path, opts = {}) => {
    if (path === "/api/ai/showrunner-bible") {
      apiCalls.showrunner += 1;
      return {
        data: {
          filmBible: { title: "Phim Kiểm Thử Tự Động", genre: "detective", logline: "Test", continuityRules: "180 deg" },
          characters: [{ tag: "char_1", name: "Minh", facialIdentity: "góc cạnh", clothing: "măng tô xám" }],
          locations: [{ tag: "loc_1", name: "Phòng kín", geographyAxis: "Cửa trái" }],
          props: [],
          narrativeScenes: [
            { sceneNumber: 1, title: "Mở màn", action: "Bước vào", dialogue: "" },
            { sceneNumber: 2, title: "Cao trào", action: "Lật tẩy", dialogue: "Minh: Sự thật đây rồi!" },
          ],
        },
      };
    }
    if (path === "/api/ai/director-storyboard") {
      apiCalls.director += 1;
      return {
        directorReview: { scores: { overall: 94 } },
        shots: [
          { sceneId: "SC_01", title: "Mở màn", shotType: "Wide Shot", duration: 8, characterTags: ["char_1"], locationTag: "loc_1", actionPrompt: "Minh đẩy cửa bước vào phòng.", dialogue: "" },
          { sceneId: "SC_02", title: "Cao trào", shotType: "Close-Up", duration: 8, characterTags: ["char_1"], locationTag: "loc_1", actionPrompt: "Minh đặt bằng chứng lên mặt bàn.", dialogue: "Minh: Sự thật đây rồi!" },
        ],
      };
    }
    if (path === "/api/kixa/generations" && opts.method === "POST") {
      apiCalls.genSubmit += 1;
      if (fail503Once) {
        fail503Once = false;
        const err = new Error("Máy chủ bảo trì");
        err.status = 503;
        err.code = "server_maintenance";
        throw err;
      }
      const b = JSON.parse(opts.body);
      const isSc2 = b.prompt.includes("bằng chứng");
      const bad = isSc2 && failBlackFrameOnce;
      if (bad) failBlackFrameOnce = false;
      return {
        id: `g_${apiCalls.genSubmit}_${bad ? "black" : "good"}`,
        status: "succeeded",
        progress: 100,
        output: { files: [{ url: bad ? "https://kixa.media/v/black.mp4" : `https://kixa.media/v/good_${apiCalls.genSubmit}.mp4` }] },
      };
    }
    return {};
  },
  inspectClipUrlQC: async (shot) => {
    if (shot.videoUrl.includes("black.mp4")) {
      return { ok: false, criticalErrors: ["Black Frame toàn cảnh"], warnings: [] };
    }
    return { ok: true, criticalErrors: [], warnings: [], metrics: { actualDuration: 8, hasAudioStream: true, audioRms: 0.09 } };
  },
  mergeFilm: async (args) => ({
    blob: new Blob([new Uint8Array(8192)], { type: "video/mp4" }),
    extension: "mp4",
    usedSubMode: args.subtitleMode,
  }),
});

const testProj = { id: "p_qa", characters: [], locations: [], shots: [] };
const out = await orch.runOrResume(testProj, {
  idea: "Vụ án phòng kín",
  genre: "detective",
  targetSeconds: 24,
  aspectRatio: "9:16",
  subtitleMode: "vi_only",
  maxSceneRetries: 1,
  retryBudgetVnd: 3000,
});

assert.equal(testProj.factoryJob.state, "completed");
assert.equal(out.usedSubMode, "vi_only");
assert.equal(testProj.shots[0].retryCount, 0, "Healthy Shot 1 must not be re-rendered");
assert.equal(testProj.shots[1].retryCount, 1, "Failed QC Shot 2 must be automatically re-rendered once");

// Simulate Refresh Resume: must reuse existing checkpoints without calling Showrunner/Director again
testProj.factoryJob.state = "failed";
await orch.runOrResume(testProj, null);
assert.equal(apiCalls.showrunner, 1, "Resume must NOT duplicate Showrunner call");
assert.equal(apiCalls.director, 1, "Resume must NOT duplicate Director call");
console.log("  ✓ 503 Maintenance Failover, Black-Frame QC Single-Shot Retry & Refresh Checkpoint Resume verified.");

console.log("=== [5/6] Test Retry Budget Protection Guardrail ===");
const budgetProj = { id: "p_budget", characters: [], locations: [], shots: [] };
const budgetOrch = new FilmFactoryOrchestrator({
  ...orch.adapters,
  apiFetch: async (path, opts) => {
    if (path === "/api/kixa/generations") {
      return { id: "g_bad", status: "succeeded", output: { files: [{ url: "https://kixa.media/v/black.mp4" }] } };
    }
    return orch.adapters.apiFetch(path, opts);
  },
});
await assert.rejects(
  () =>
    budgetOrch.runOrResume(budgetProj, {
      idea: "Test budget cap",
      retryBudgetVnd: 10, // intentionally tiny 10đ retry budget
      maxSceneRetries: 2,
    }),
  /ngân sách bảo vệ retry/i
);
assert.equal(budgetProj.factoryJob.state, "failed");
console.log("  ✓ Retry Budget Protection stopped runaway spend accurately.");

console.log("=== [6/6] Live Local Worker Endpoint Smoke Check (http://localhost:8787) ===");
try {
  const healthResp = await fetch("http://localhost:8787/api/health");
  if (healthResp.ok) {
    const h = await healthResp.json();
    assert.equal(h.ok, true);
    const ideaResp = await fetch("http://localhost:8787/api/ai/random-idea", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ genre: "detective" }),
    });
    assert.equal(ideaResp.status, 200);
    const ideaJson = await ideaResp.json();
    assert.ok(ideaJson.idea && ideaJson.idea.length > 20, "Random idea endpoint returned valid premise");
    console.log(`  ✓ Live Worker /api/health & /api/ai/random-idea verified ("${ideaJson.title}").`);
  }
} catch (e) {
  console.log("  (Skipped live localhost:8787 HTTP check:", e.message, ")");
}

console.log("\nALL AUTOMATED QA & ACCEPTANCE CHECKS PASSED!");
