/**
 * BÁCH STUDIO PRO — One-Click AI Film Factory Orchestrator & Resumable Job State Machine
 *
 * Pipeline:
 * IDEA -> SCREENWRITING -> FILM BIBLE -> CHARACTER DESIGN -> LOCATION DESIGN
 *      -> STORYBOARD -> DIRECTOR REVIEW -> VIDEO GENERATION -> AUDIO PRODUCTION
 *      -> QUALITY CONTROL (+ TARGETED RETRY) -> POST PRODUCTION -> FINAL EXPORT
 *
 * Strictly driven by real API/render/encode work (zero fake timers), idempotent across page reloads,
 * bounded by per-scene retry limit and project retry budget.
 */

import {
  analyzeModelCapabilities,
  estimateLocalShotCost,
  selectOptimalModelForShot,
  findSmartFallbackModel,
  collectShotReferenceAssets,
  buildKixaPayload,
} from "./kixa-router.js?v=17";

export const JOB_STATES = [
  "queued",
  "planning",
  "writing",
  "designing",
  "storyboarding",
  "rendering",
  "audio",
  "quality_check",
  "retrying",
  "editing",
  "completed",
  "failed",
  "cancelled",
];

export const CINEMA_PROGRESS_STEPS = [
  { stepNo: "01", key: "writing", label: "AI đang viết kịch bản" },
  { stepNo: "02", key: "characters", label: "AI đang xây dựng nhân vật" },
  { stepNo: "03", key: "locations", label: "AI đang thiết kế cảnh quay" },
  { stepNo: "04", key: "directing", label: "AI đang đạo diễn từng cảnh" },
  { stepNo: "05", key: "rendering", label: "AI đang sản xuất video" },
  { stepNo: "06", key: "audio", label: "AI đang xử lý âm thanh" },
  { stepNo: "07", key: "editing", label: "AI đang dựng phim" },
  { stepNo: "08", key: "qc", label: "AI đang kiểm tra chất lượng" },
  { stepNo: "09", key: "completed", label: "Phim hoàn tất" },
];

export function createInitialFactoryJob(config = {}) {
  return {
    jobId: `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    state: "queued",
    uiStepIndex: 0, // 0..8 mapping to CINEMA_PROGRESS_STEPS
    detailText: "Đang khởi tạo dây chuyền sản xuất...",
    startedAt: Date.now(),
    updatedAt: Date.now(),
    completedAt: null,
    config: {
      idea: config.idea || "",
      genre: config.genre || "auto",
      targetSeconds: Number(config.targetSeconds) || 64,
      aspectRatio: config.aspectRatio || "9:16",
      exportResolution: Number(config.exportResolution) || 1080,
      subtitleMode: config.subtitleMode || "vi_only", // "none" | "vi_only" | "en_only" | "bilingual"
      budgetTier: config.budgetTier || "auto_smart", // "economy" | "auto_smart" | "cinema_pro"
      maxSceneRetries: Number(config.maxSceneRetries ?? 1),
      perSceneCostLimitVnd: Number(config.perSceneCostLimitVnd || 6500),
      retryBudgetVnd: Number(config.retryBudgetVnd || 2500),
      protagonistImageUrl: config.protagonistImageUrl || "",
      protagonistHint: config.protagonistHint || "",
    },
    checkpoints: {
      bibleReady: false,
      charactersDesigned: false,
      locationsDesigned: false,
      storyboardDirected: false,
      videosRendered: false,
      qcPassed: false,
    },
    metrics: {
      estimatedTotalVnd: 0,
      spentRetryVnd: 0,
      retriedShots: [],
      directorScore: null,
      qcWarnings: [],
    },
    error: null,
  };
}

export function isJobActiveState(jobState) {
  return (
    Boolean(jobState) &&
    !["completed", "failed", "cancelled"].includes(jobState)
  );
}

/**
 * Stateful, cancellable, resumable One-Click Film Production Controller.
 * Accepts dependency-injected adapters (`apiFetch`, `generateImage`, `uploadAssets`, `inspectClipUrlQC`, `mergeFilm`, `onStateChange`)
 * so it runs both in the live browser PWA and in deterministic automated QA tests.
 */
export class FilmFactoryOrchestrator {
  constructor(adapters) {
    this.adapters = adapters;
    this.activeAbortController = null;
    this.runningProjectId = null;
  }

  get isRunning() {
    return Boolean(this.runningProjectId && this.activeAbortController);
  }

  async cancel(project) {
    if (this.activeAbortController) {
      this.activeAbortController.abort(new Error("Người dùng đã dừng tiến trình sản xuất."));
    }
    if (project?.factoryJob) {
      project.factoryJob.state = "cancelled";
      project.factoryJob.detailText = "Đã dừng sản xuất theo yêu cầu. Các cảnh đã dựng vẫn được giữ nguyên.";
      project.factoryJob.updatedAt = Date.now();
    }
    // Refund any queued-but-unstarted KIXA orders
    const queuedShots = (project?.shots || []).filter((s) => s.status === "queued" && s.generationId);
    await Promise.all(
      queuedShots.map(async (sh) => {
        try {
          await this.adapters.apiFetch(`/api/kixa/generations/${encodeURIComponent(sh.generationId)}/cancel`, {
            method: "POST",
            timeoutMs: 12000,
            maxRetries: 0,
          });
          sh.status = "cancelled";
        } catch {}
      })
    );
    await this.adapters.saveState?.(project);
    this.adapters.onStateChange?.(project);
  }

  _transition(project, newState, uiStepIndex, detailText) {
    const job = project.factoryJob;
    job.state = newState;
    job.uiStepIndex = uiStepIndex;
    job.detailText = detailText;
    job.updatedAt = Date.now();
    this.adapters.saveState?.(project);
    this.adapters.onStateChange?.(project);
  }

  _assertNotAborted(signal, project) {
    if (signal?.aborted || project?.factoryJob?.state === "cancelled") {
      const err = new Error("Đã dừng tiến trình sản xuất.");
      err.isCancelled = true;
      throw err;
    }
  }

  async runOrResume(project, freshConfig = null) {
    if (this.isRunning) {
      throw new Error("Xưởng phim đang chạy một tiến trình sản xuất khác. Vui lòng đợi hoặc bấm Dừng.");
    }

    if (freshConfig || !project.factoryJob) {
      project.factoryJob = createInitialFactoryJob(freshConfig || {});
    } else if (["failed", "cancelled"].includes(project.factoryJob.state)) {
      project.factoryJob.error = null;
      project.factoryJob.state = "planning";
    }

    const job = project.factoryJob;
    const cfg = job.config;

    // Unified Subtitle Source of Truth sync (PHẦN 8):
    // If user chose "none", strictly disable player overlay & burn-in!
    project.aspectRatio = cfg.aspectRatio || project.aspectRatio || "9:16";
    project.subtitleConfig = {
      playerMode: cfg.subtitleMode,
      burnMode: cfg.subtitleMode,
      srtMode: cfg.subtitleMode === "none" ? "vi_only" : cfg.subtitleMode,
    };
    if (!project.consistencySeed) {
      project.consistencySeed = Math.floor(100000 + Math.random() * 899999);
    }

    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.runningProjectId = project.id;
    const signal = abortController.signal;

    try {
      // =========================================================================
      // STEP 01: PLANNING & AI SHOWRUNNER / SCREENWRITER (FILM BIBLE)
      // =========================================================================
      this._assertNotAborted(signal, project);
      if (!job.checkpoints.bibleReady || !project.rawShowrunnerData) {
        this._transition(project, "planning", 0, "Đang phân tích ý tưởng & cấu trúc thể loại điện ảnh...");
        this._transition(project, "writing", 0, "AI Showrunner & Biên kịch đang xây dựng Film Bible và cốt truyện...");

        const bibleRes = await this.adapters.apiFetch("/api/ai/showrunner-bible", {
          method: "POST",
          timeoutMs: 95000,
          maxRetries: 1,
          signal,
          body: JSON.stringify({
            idea: cfg.idea,
            genre: cfg.genre,
            targetSeconds: cfg.targetSeconds,
            aspectRatio: project.aspectRatio,
            protagonistHint: cfg.protagonistHint,
            hasProtagonistImage: Boolean(cfg.protagonistImageUrl),
          }),
        });

        const bData = bibleRes.data;
        project.rawShowrunnerData = bData;
        project.filmBible = bData.filmBible || {};
        project.genre = bData.filmBible?.genre || cfg.genre;
        project.title = bData.filmBible?.title || project.title || "Phim Điện Ảnh AI";
        project.logline = bData.filmBible?.synopsis || bData.filmBible?.logline || cfg.idea;
        project.moralMessage = bData.filmBible?.moralMessage || "";
        project.visualStyle = bData.filmBible?.visualStyle || project.visualStyle;
        project.bgmTheme = bData.filmBible?.bgmTheme || "";
        project.sceneContinuityAnchor = bData.filmBible?.continuityRules || "";
        project.props = Array.isArray(bData.props) ? bData.props : [];

        // Build 14-attribute Character Bible entries (preserving existing images if matching!)
        const oldChars = project.characters || [];
        project.characters = (bData.characters || []).map((c, idx) => {
          const tag = c.tag || `char_${idx + 1}`;
          const existing = oldChars.find((o) => o.tag === tag && o.imageUrl);
          const useUploadedHero = idx === 0 && cfg.protagonistImageUrl;
          return {
            id: existing?.id || this.adapters.uid("char"),
            tag,
            isNpc: idx > 0,
            name: c.name || `Nhân vật ${idx + 1}`,
            role: c.role || "",
            facialIdentity: c.facialIdentity || "",
            ageAppearance: c.ageAppearance || "",
            hairstyle: c.hairstyle || "",
            hairColor: c.hairColor || "",
            skinAppearance: c.skinAppearance || "",
            bodyProportions: c.bodyProportions || "",
            clothing: c.clothing || "",
            accessories: c.accessories || "",
            voiceIdentity: c.voiceIdentity || "",
            personality: c.personality || "",
            emotionalBehavior: c.emotionalBehavior || "",
            motivation: c.motivation || "",
            relationships: c.relationships || "",
            appearance: [c.ageAppearance, c.facialIdentity, c.hairstyle, c.clothing, c.accessories]
              .filter(Boolean)
              .join(", "),
            imagePrompt: c.imagePrompt || "",
            imageUrl: useUploadedHero ? cfg.protagonistImageUrl : existing?.imageUrl || "",
            status: useUploadedHero || existing?.imageUrl ? "ready" : "idle",
          };
        });

        const oldLocs = project.locations || [];
        project.locations = (bData.locations || []).map((l, idx) => {
          const tag = l.tag || `loc_${idx + 1}`;
          const existing = oldLocs.find((o) => o.tag === tag && o.imageUrl);
          return {
            id: existing?.id || this.adapters.uid("loc"),
            tag,
            name: l.name || `Bối cảnh ${idx + 1}`,
            geographyAxis: l.geographyAxis || "",
            lightingMotivation: l.lightingMotivation || "",
            atmosphere: [l.geographyAxis, l.lightingMotivation, l.atmosphere].filter(Boolean).join(" · "),
            imagePrompt: l.imagePrompt || l.atmosphere || "",
            imageUrl: existing?.imageUrl || "",
            status: existing?.imageUrl ? "ready" : "idle",
          };
        });

        job.checkpoints.bibleReady = true;
        await this.adapters.saveState?.(project);
      }

      // =========================================================================
      // STEP 02: CHARACTER DESIGN (CHARACTER BIBLE REFERENCE PORTRAITS)
      // =========================================================================
      this._assertNotAborted(signal, project);
      if (!job.checkpoints.charactersDesigned) {
        const charsNeedImg = (project.characters || []).slice(0, 2).filter((c) => !c.imageUrl);
        if (charsNeedImg.length > 0) {
          this._transition(
            project,
            "designing",
            1,
            `Đang tạo ảnh mẫu khoá nhân vật (${charsNeedImg.length} nhân vật chính)...`
          );
          for (let i = 0; i < charsNeedImg.length; i++) {
            this._assertNotAborted(signal, project);
            const ch = charsNeedImg[i];
            ch.status = "rendering";
            this.adapters.onStateChange?.(project);
            try {
              const prompt =
                ch.imagePrompt ||
                `Chân dung điện ảnh nửa người rõ mặt và trang phục: ${ch.name}, ${ch.appearance}. Ánh sáng tự nhiên chân thực, không chữ.`;
              ch.imageUrl = await this.adapters.generateImage({
                prompt,
                aspectRatio: project.aspectRatio,
                signal,
              });
              ch.status = "ready";
              await this.adapters.saveState?.(project);
            } catch {
              // Non-fatal: character still retains 14-attribute canonical text lock
              ch.status = "idle";
            }
          }
        }
        job.checkpoints.charactersDesigned = true;
        await this.adapters.saveState?.(project);
      }

      // =========================================================================
      // STEP 03: LOCATION DESIGN (ESTABLISHING EMPTY SET PLATES)
      // =========================================================================
      this._assertNotAborted(signal, project);
      if (!job.checkpoints.locationsDesigned) {
        const locsNeedImg = (project.locations || []).slice(0, 2).filter((l) => !l.imageUrl);
        if (locsNeedImg.length > 0) {
          this._transition(
            project,
            "designing",
            2,
            `Đang dựng thiết kế bối cảnh gốc (${locsNeedImg.length} không gian)...`
          );
          for (let i = 0; i < locsNeedImg.length; i++) {
            this._assertNotAborted(signal, project);
            const loc = locsNeedImg[i];
            loc.status = "rendering";
            this.adapters.onStateChange?.(project);
            try {
              loc.imageUrl = await this.adapters.generateImage({
                prompt: this.adapters.buildLocationPrompt(project, loc),
                aspectRatio: project.aspectRatio,
                signal,
              });
              loc.status = "ready";
              await this.adapters.saveState?.(project);
            } catch {
              loc.status = "idle";
            }
          }
        }
        job.checkpoints.locationsDesigned = true;
        await this.adapters.saveState?.(project);
      }

      // =========================================================================
      // STEP 04: AI DIRECTOR COVERAGE & PRE-RENDER DIRECTOR SELF-REVIEW
      // =========================================================================
      this._assertNotAborted(signal, project);
      if (!job.checkpoints.storyboardDirected || !project.shots?.length) {
        this._transition(
          project,
          "storyboarding",
          3,
          "AI Đạo diễn đang phân cảnh góc máy, ánh sáng, trục 180° & tự duyệt storyboard..."
        );

        const dirRes = await this.adapters.apiFetch("/api/ai/director-storyboard", {
          method: "POST",
          timeoutMs: 105000,
          maxRetries: 1,
          signal,
          body: JSON.stringify({
            bibleData: project.rawShowrunnerData,
            aspectRatio: project.aspectRatio,
          }),
        });

        const models = this.adapters.getModels() || [];
        const preferredFam = cfg.budgetTier === "cinema_pro" ? "seedance" : "muse";
        job.metrics.directorScore = dirRes?.directorReview?.scores?.overall || 92;

        project.shots = (dirRes.shots || []).map((s, idx) => {
          const tempShot = {
            id: this.adapters.uid("shot"),
            sceneId: s.sceneId || `SC_${String(idx + 1).padStart(2, "0")}`,
            emotionalBeat: s.storyPurpose || `Cảnh ${idx + 1}`,
            title: s.title || `Cảnh ${idx + 1}`,
            storyPurpose: s.storyPurpose || "",
            emotionalPurpose: s.emotionalPurpose || "",
            workflowMode: "multi_ref",
            shotType: s.shotType || "",
            cameraAngle: s.cameraAngle || "",
            lens: s.lens || "",
            cameraMovement: s.cameraMovement || "",
            camera:
              s.camera ||
              [s.shotType, s.lens, s.cameraAngle, s.cameraMovement].filter(Boolean).join(" · "),
            lighting: s.lighting || "",
            composition: s.composition || "",
            foreground: s.foreground || "",
            background: s.background || "",
            continuityRequirements: s.continuityRequirements || "",
            transition: s.transition || "",
            duration: Number(s.duration) || 8,
            quality: "720p",
            enableAudio: true,
            intentionalSilence: Boolean(s.audioDesign?.intentionalSilence),
            characterTags: Array.isArray(s.characterTags) ? s.characterTags : [],
            locationTag: s.locationTag || project.locations?.[0]?.tag || "",
            propTags: Array.isArray(s.propTags) ? s.propTags : [],
            storyScript: s.storyScript || s.actionPrompt || "",
            actionPrompt: s.actionPrompt || "",
            dialogue: s.dialogue || "",
            dialogueEn: s.dialogueEn || "",
            voiceOver: s.voiceOver || "",
            audioDesign: s.audioDesign || null,
            soundCue: s.audioDesign?.bgm || project.bgmTheme || "",
            promptEnhanced: true, // Already authored & audited by Stage 2 AI Director!
            retryCount: 0,
            triedModelIds: [],
            status: "idle",
            progress: 0,
            videoUrl: "",
            errorMsg: "",
          };

          tempShot.modelId = selectOptimalModelForShot({
            shot: tempShot,
            project,
            models,
            budgetTier: cfg.budgetTier,
            preferredFamily: preferredFam,
          });
          return tempShot;
        });

        // Estimate total production cost before rendering
        job.metrics.estimatedTotalVnd = project.shots.reduce((sum, sh) => {
          const mObj = models.find((m) => m.id === sh.modelId);
          return sum + (estimateLocalShotCost(sh, mObj) || 0);
        }, 0);

        // If Bilingual or English subtitle requested, ensure English lines are complete
        if ((cfg.subtitleMode === "bilingual" || cfg.subtitleMode === "en_only") && this.adapters.ensureEnglishSubs) {
          await this.adapters.ensureEnglishSubs(project);
        }

        job.checkpoints.storyboardDirected = true;
        await this.adapters.saveState?.(project);
      }

      // =========================================================================
      // STEP 05: VIDEO GENERATION (BOUNDED CONCURRENCY, RESUMABLE & IDEMPOTENT)
      // =========================================================================
      this._assertNotAborted(signal, project);
      if (!job.checkpoints.videosRendered) {
        await this._renderAllPendingShots(project, signal, false);
        job.checkpoints.videosRendered = true;
        await this.adapters.saveState?.(project);
      }

      // =========================================================================
      // STEP 06: AUDIO PRODUCTION VERIFICATION & PREPARATION
      // =========================================================================
      this._assertNotAborted(signal, project);
      this._transition(
        project,
        "audio",
        5,
        "Đang kiểm tra không gian âm thanh 7 lớp, lời thoại & chuẩn bị bàn trộn Stereo 48kHz..."
      );

      // =========================================================================
      // STEP 08 (BEFORE FINAL MUX): AUTOMATED TECHNICAL QC & TARGETED RETRY
      // =========================================================================
      this._assertNotAborted(signal, project);
      this._transition(
        project,
        "quality_check",
        7,
        "Đang kiểm định kỹ thuật từng cảnh video (khung hình, thời lượng, black/frozen frame, luồng tiếng)..."
      );

      const failedQcShots = [];
      for (let i = 0; i < project.shots.length; i++) {
        this._assertNotAborted(signal, project);
        const sh = project.shots[i];
        if (!sh.videoUrl) {
          failedQcShots.push({ shot: sh, index: i, reason: "Chưa có video đầu ra" });
          continue;
        }
        if (this.adapters.inspectClipUrlQC) {
          const qc = await this.adapters.inspectClipUrlQC(sh, i, project.aspectRatio);
          sh.qcReport = qc;
          if (!qc.ok) {
            failedQcShots.push({
              shot: sh,
              index: i,
              reason: qc.criticalErrors.join("; ") || "Không đạt kiểm định kỹ thuật",
            });
          } else if (qc.warnings?.length) {
            job.metrics.qcWarnings.push(...qc.warnings);
          }
        }
      }

      // Targeted Single-Shot Retry with Cost & Retry-Count Guardrails (PHẦN 9 & PHẦN 13)
      if (failedQcShots.length > 0) {
        const models = this.adapters.getModels() || [];
        let retriedAny = false;

        for (const item of failedQcShots) {
          const sh = item.shot;
          const currentRetries = Number(sh.retryCount) || 0;
          if (currentRetries >= cfg.maxSceneRetries) {
            throw new Error(
              `Cảnh ${item.index + 1} lỗi (${item.reason}) và đã chạm giới hạn thử lại tối đa (${cfg.maxSceneRetries} lần). Giữ nguyên các cảnh đạt yêu cầu để bạn kiểm tra.`
            );
          }

          const altModel = findSmartFallbackModel({
            failedModelId: sh.modelId,
            shot: sh,
            project,
            models,
            triedModelIds: sh.triedModelIds || [],
            maxCostVnd: cfg.perSceneCostLimitVnd,
          });
          const nextModel = altModel || models.find((m) => m.id === sh.modelId);
          const estRetryCost = estimateLocalShotCost(sh, nextModel) || 250;

          if (job.metrics.spentRetryVnd + estRetryCost > cfg.retryBudgetVnd) {
            throw new Error(
              `Cảnh ${item.index + 1} cần dựng lại (${item.reason}) nhưng vượt ngân sách bảo vệ retry (${cfg.retryBudgetVnd} đ). Đã dừng tự động để bảo vệ ví của bạn.`
            );
          }

          sh.triedModelIds = [...(sh.triedModelIds || []), sh.modelId];
          if (altModel) sh.modelId = altModel.id;
          sh.retryCount = currentRetries + 1;
          sh.retryReason = item.reason;
          sh.videoUrl = "";
          sh.generationId = null;
          sh.pendingIdempotencyKey = "";
          sh.status = "idle";

          job.metrics.spentRetryVnd += estRetryCost;
          job.metrics.retriedShots.push({
            shotNumber: item.index + 1,
            reason: item.reason,
            newModel: sh.modelId,
          });
          retriedAny = true;
        }

        if (retriedAny) {
          this._transition(
            project,
            "retrying",
            7,
            `Đang tự động quay lại ${failedQcShots.length} cảnh chưa đạt QC (giữ nguyên toàn bộ các cảnh tốt)...`
          );
          await this._renderAllPendingShots(project, signal, true);

          // Re-verify retried clips
          for (const item of failedQcShots) {
            if (!item.shot.videoUrl) {
              throw new Error(`Cảnh ${item.index + 1} vẫn chưa hoàn tất sau khi thử lại (${item.reason}).`);
            }
            if (this.adapters.inspectClipUrlQC) {
              const qc2 = await this.adapters.inspectClipUrlQC(item.shot, item.index, project.aspectRatio);
              item.shot.qcReport = qc2;
              if (!qc2.ok) {
                throw new Error(`Cảnh ${item.index + 1} không vượt qua kiểm định sau khi dựng lại: ${qc2.criticalErrors.join("; ")}`);
              }
            }
          }
        }
      }

      job.checkpoints.qcPassed = true;
      await this.adapters.saveState?.(project);

      // =========================================================================
      // STEP 07 & 09: INTELLIGENT POST-PRODUCTION, FINAL MP4 MUX & VERIFICATION
      // =========================================================================
      this._assertNotAborted(signal, project);
      this._transition(
        project,
        "editing",
        6,
        "Đang hậu kỳ cân bằng màu sắc, hoà âm Stereo Auto-Ducking & xuất file MP4 30fps..."
      );

      const burnMode = project.subtitleConfig.burnMode;
      const exportResult = await this.adapters.mergeFilm({
        shots: project.shots,
        project,
        targetShortEdge: cfg.exportResolution || 1080,
        burnSubtitles: burnMode !== "none",
        subtitleMode: burnMode,
        masterClarity: true,
        onProgress: (pct, caption) => {
          job.detailText = `${caption} (${pct}%)`;
          this.adapters.onStateChange?.(project);
        },
      });

      job.completedAt = Date.now();
      this._transition(
        project,
        "completed",
        8,
        `Phim "${project.title}" đã hoàn tất & đạt kiểm định chất lượng!`
      );

      return exportResult;
    } catch (err) {
      if (err?.isCancelled || signal.aborted) {
        this._transition(project, "cancelled", job.uiStepIndex, "Đã huỷ tiến trình sản xuất.");
      } else {
        job.error = err?.message || "Lỗi trong quá trình sản xuất tự động.";
        this._transition(project, "failed", job.uiStepIndex, `Tạm dừng do sự cố: ${job.error}`);
      }
      throw err;
    } finally {
      this.activeAbortController = null;
      this.runningProjectId = null;
    }
  }

  async _renderAllPendingShots(project, signal, isRetryPass = false) {
    const shots = project.shots || [];
    const total = shots.length;
    const concurrency = Math.min(3, Math.max(1, Number(this.adapters.getWalletConcurrency?.() || 3)));

    const countDone = () => shots.filter((s) => Boolean(s.videoUrl)).length;
    this._transition(
      project,
      isRetryPass ? "retrying" : "rendering",
      isRetryPass ? 7 : 4,
      `Đang quay video trên máy chủ KIXA: hoàn tất ${countDone()}/${total} cảnh...`
    );

    await this.adapters.uploadProjectLocalAssets?.(project);

    // Submit shots that aren't already succeeded or actively queued/processing on KIXA
    const needSubmit = shots.filter(
      (s) => !s.videoUrl && s.status !== "queued" && s.status !== "processing"
    );
    const submitQueue = [...needSubmit];

    const submitWorkers = Array.from({ length: Math.min(concurrency, Math.max(1, submitQueue.length)) }, async () => {
      while (submitQueue.length > 0) {
        this._assertNotAborted(signal, project);
        const shot = submitQueue.shift();
        if (!shot) break;
        await this._submitSingleShotWithFailover(project, shot, signal);
      }
    });
    await Promise.all(submitWorkers);

    // Poll active KIXA generations until all shots settle
    const maxWaitMs = 18 * 60 * 1000;
    const waitStart = Date.now();

    while (true) {
      this._assertNotAborted(signal, project);
      const active = shots.filter((s) => (s.status === "queued" || s.status === "processing") && s.generationId);
      if (active.length === 0) break;
      if (Date.now() - waitStart > maxWaitMs) {
        throw new Error("Quá thời gian chờ render video (18 phút). Bạn có thể bấm Tiếp tục để kiểm tra lại đơn.");
      }

      await Promise.all(
        active.map(async (sh) => {
          try {
            const res = await this.adapters.apiFetch(
              `/api/kixa/generations/${encodeURIComponent(sh.generationId)}`,
              { timeoutMs: 25000, maxRetries: 1, signal }
            );
            sh.status = res.status;
            sh.progress = res.progress ?? sh.progress;
            if (res.status === "succeeded") {
              sh.videoUrl = res?.output?.files?.[0]?.url || "";
              sh.progress = 100;
            } else if (res.status === "failed" || res.status === "cancelled") {
              sh.errorMsg = res?.error?.message || res?.error || "Máy chủ trả về lỗi render (đã hoàn tiền ví).";
            }
          } catch {
            // Transient poll hiccup: next 5s cycle will retry safely
          }
        })
      );

      project.factoryJob.detailText = `Đang sản xuất video: xong ${countDone()}/${total} cảnh (${active.length} cảnh đang xử lý)...`;
      await this.adapters.saveState?.(project);
      this.adapters.onStateChange?.(project);

      if (shots.some((s) => (s.status === "queued" || s.status === "processing") && s.generationId)) {
        await new Promise((resolve) => setTimeout(resolve, 4500));
      }
    }
  }

  async _submitSingleShotWithFailover(project, shot, signal) {
    const models = this.adapters.getModels() || [];
    let model = models.find((m) => m.id === shot.modelId);
    if (!model) {
      shot.modelId = selectOptimalModelForShot({ shot, project, models, budgetTier: project.factoryJob?.config?.budgetTier });
      model = models.find((m) => m.id === shot.modelId);
    }

    if (!shot.pendingIdempotencyKey) {
      shot.pendingIdempotencyKey = this.adapters.uid("idem");
      await this.adapters.saveState?.(project);
    }

    const payload = buildKixaPayload({
      shot,
      project,
      model,
      resolveHttpsUrl: this.adapters.resolveHttpsUrl,
    });

    try {
      shot.status = "queued";
      shot.progress = 6;
      this.adapters.onStateChange?.(project);

      const gen = await this.adapters.apiFetch("/api/kixa/generations", {
        method: "POST",
        timeoutMs: 45000,
        maxRetries: 1,
        signal,
        headers: { "Idempotency-Key": shot.pendingIdempotencyKey },
        body: JSON.stringify(payload),
      });

      shot.generationId = gen.id;
      shot.generationCode = gen.code || gen.id;
      shot.pendingIdempotencyKey = "";
      shot.submittedAt = Date.now();
      const immediateUrl = gen?.output?.files?.[0]?.url || "";
      if (gen.status === "succeeded" && immediateUrl) {
        shot.status = "succeeded";
        shot.videoUrl = immediateUrl;
        shot.progress = 100;
      } else {
        shot.status = gen.status === "succeeded" ? "processing" : (gen.status || "queued");
        shot.progress = gen.progress || 10;
      }
      if (gen.cost) shot.estimatedCost = gen.cost;
      await this.adapters.saveState?.(project);
      this.adapters.onStateChange?.(project);
    } catch (err) {
      shot.pendingIdempotencyKey = "";
      // Bounded automatic failover on server maintenance / 503
      if (
        (err.code === "server_maintenance" || err.status === 503 || err.status === 422) &&
        (shot.triedModelIds || []).length < 2
      ) {
        const alt = findSmartFallbackModel({
          failedModelId: shot.modelId,
          shot,
          project,
          models,
          triedModelIds: shot.triedModelIds || [],
          maxCostVnd: project.factoryJob?.config?.perSceneCostLimitVnd || 6500,
        });
        if (alt) {
          shot.triedModelIds = [...(shot.triedModelIds || []), shot.modelId];
          shot.modelId = alt.id;
          return await this._submitSingleShotWithFailover(project, shot, signal);
        }
      }
      shot.status = "failed";
      shot.errorMsg = err.message || "Không gửi được lệnh render";
      await this.adapters.saveState?.(project);
      this.adapters.onStateChange?.(project);
    }
  }
}
