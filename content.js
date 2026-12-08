/**
 * YT Decision Scout — YouTube Waterfall Overlay & Editorial Popover Engine
 * - 100% Trusted-Types-safe DOM APIs (zero innerHTML)
 * - Mounted on card container (OUTSIDE thumbnail <a>) + active ytd-video-preview suppression
 *   so hovering a score badge NEVER triggers YouTube's inline mini-player!
 */
(function () {
  const CFG = globalThis.YTScoutConfig;
  if (!CFG) return;

  const SETTINGS_KEY = "ytScoutSettingsV1";
  const CACHE_KEY = "ytScoutCacheV1";
  const SVG_NS = "http://www.w3.org/2000/svg";

  let settings = CFG.mergeSettings(null);
  let cache = {};
  const loadingState = new Map(); // videoId -> { startTs, timerId }
  const errorState = new Map();   // videoId -> errorMessage
  const cardRegistry = new Map(); // cardEl -> { videoId, thumbEl, badgeWrap, title, channel, durationSec }

  let popoverEl = null;
  let popoverVideoId = null;
  let popoverPinned = false;
  let popoverExpanded = false;
  let hoverCloseTimer = null;
  let previewReleaseTimer = null;
  let dockEl = null;
  let toastEl = null;
  let toastTimer = null;
  let autoObserver = null;
  let scanDebounceTimer = null;

  /** Trusted-Types-safe DOM builder */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "className") node.className = v;
        else if (k === "textContent") node.textContent = v;
        else if (k === "style" && typeof v === "object") {
          for (const [sk, sv] of Object.entries(v)) {
            if (sk.startsWith("--")) node.style.setProperty(sk, sv);
            else node.style[sk] = sv;
          }
        } else if (k === "dataset" && typeof v === "object") {
          for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
        } else if (k.startsWith("on") && typeof v === "function") {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === "string" || typeof child === "number") {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  /** Minimal crisp 1.5px stroke geometric SVG icons (zero emoji UI) */
  function iconSvg(kind) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.6");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");

    const add = (tag, attrs) => {
      const n = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      svg.appendChild(n);
    };

    if (kind === "radar") {
      add("circle", { cx: "8", cy: "8", r: "6" });
      add("circle", { cx: "8", cy: "8", r: "2.5" });
      add("line", { x1: "8", y1: "8", x2: "12.2", y2: "3.8" });
    } else if (kind === "scan") {
      add("path", { d: "M2.5 5.5V3.5a1 1 0 0 1 1-1h2" });
      add("path", { d: "M10.5 2.5h2a1 1 0 0 1 1 1v2" });
      add("path", { d: "M13.5 10.5v2a1 1 0 0 1-1 1h-2" });
      add("path", { d: "M5.5 13.5h-2a1 1 0 0 1-1-1v-2" });
      add("circle", { cx: "8", cy: "8", r: "2" });
    } else if (kind === "refresh") {
      add("path", { d: "M13.5 8a5.5 5.5 0 1 1-1.4-3.7" });
      add("polyline", { points: "13.5 2.5 13.5 5.5 10.5 5.5" });
    } else if (kind === "close") {
      add("line", { x1: "4", y1: "4", x2: "12", y2: "12" });
      add("line", { x1: "12", y1: "4", x2: "4", y2: "12" });
    } else if (kind === "alert") {
      add("circle", { cx: "8", cy: "8", r: "6" });
      add("line", { x1: "8", y1: "5", x2: "8", y2: "8.5" });
      add("circle", { cx: "8", cy: "11", r: "0.6", fill: "currentColor" });
    }
    return svg;
  }

  /**
   * Actively suppress YouTube's inline video preview player while pointer is over our badge or popover.
   * Also cancels YouTube's hover timer on the underlying thumbnail so mini-player never pops up.
   */
  function lockPreviewSuppression(thumbEl) {
    clearTimeout(previewReleaseTimer);
    document.documentElement.classList.add("ytds-suppress-preview");

    // Immediately pause any active preview <video> if the cursor crossed the thumbnail on the way in
    const previewVideos = document.querySelectorAll(
      "ytd-video-preview video, #video-preview video, #inline-preview-player video"
    );
    for (const v of previewVideos) {
      try {
        if (!v.paused) v.pause();
      } catch {}
    }

    // Tell YouTube's thumbnail hover handler that the cursor left the thumbnail
    if (thumbEl) {
      const targets = [thumbEl, thumbEl.closest("a"), thumbEl.closest("yt-lockup-view-model")].filter(Boolean);
      for (const t of targets) {
        try {
          t.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
          t.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
          t.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
        } catch {}
      }
    }
  }

  function releasePreviewSuppression() {
    clearTimeout(previewReleaseTimer);
    previewReleaseTimer = setTimeout(() => {
      if (popoverEl && popoverEl.classList.contains("visible") && popoverEl.matches(":hover")) {
        return;
      }
      if (document.querySelector(".ytds-badge-wrap:hover")) {
        return;
      }
      document.documentElement.classList.remove("ytds-suppress-preview");
    }, 200);
  }

  function showToast(msg, isErr = false, ms = 3600) {
    if (!toastEl || !document.body.contains(toastEl)) {
      toastEl = el("div", { id: "ytds-toast" });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.toggle("is-err", isErr);
    toastEl.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("visible"), ms);
  }

  function extractVideoId(href) {
    if (!href) return null;
    try {
      const u = new URL(href, "https://www.youtube.com");
      if (u.pathname !== "/watch") return null;
      const v = u.searchParams.get("v");
      if (!v || v.length < 8) return null;
      const list = u.searchParams.get("list");
      if (list && list.startsWith("RD")) return null;
      return v;
    } catch {
      return null;
    }
  }

  function findCardMetadata(cardEl) {
    if (
      cardEl.querySelector(
        "ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer, ytd-ad-slot-renderer, ad-badge-view-model, a[href*='/shorts/']"
      )
    ) {
      return null;
    }

    const watchLink = cardEl.querySelector("a[href*='/watch?v=']");
    if (!watchLink) return null;
    const videoId = extractVideoId(watchLink.getAttribute("href"));
    if (!videoId) return null;

    const thumbEl =
      cardEl.querySelector("yt-thumbnail-view-model") ||
      cardEl.querySelector("ytd-thumbnail") ||
      cardEl.querySelector("a#thumbnail");
    if (!thumbEl) return null;

    const badgeNodes = cardEl.querySelectorAll(
      "yt-thumbnail-badge-view-model, badge-shape, ytd-thumbnail-overlay-time-status-renderer"
    );
    let durationSec = null;
    for (const node of badgeNodes) {
      const parsed = CFG.parseDurationSeconds(node.textContent);
      if (parsed !== null) {
        durationSec = parsed;
        break;
      }
    }

    const titleEl = cardEl.querySelector(
      "#video-title, h3 a[href*='/watch'], a[id='video-title-link'], .yt-lockup-metadata-view-model-wiz__title"
    );
    const title = (titleEl?.textContent || watchLink.getAttribute("title") || "").trim();

    const channelEl = cardEl.querySelector(
      "ytd-channel-name a, a[href^='/@'], a[href^='/channel/'], .yt-content-metadata-view-model-wiz__metadata-text"
    );
    const channel = (channelEl?.textContent || "").trim();

    return { videoId, thumbEl, title, channel, durationSec };
  }

  function stopBubble(e) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") {
      e.stopImmediatePropagation();
    }
  }

  function stopHoverBubble(e) {
    // Only stop propagation to parent elements; NEVER stopImmediatePropagation on our own pill listeners!
    e.stopPropagation();
  }

  function getTierCssVar(tierClass) {
    switch (tierClass) {
      case "tier-s": return "var(--ytds-tier-s)";
      case "tier-a": return "var(--ytds-tier-a)";
      case "tier-b": return "var(--ytds-tier-b)";
      case "tier-d": return "var(--ytds-tier-d)";
      default: return "var(--ytds-tier-c)";
    }
  }

  function ensurePopover() {
    if (popoverEl && document.body.contains(popoverEl)) return popoverEl;
    popoverEl = el("div", {
      id: "ytds-popover",
      onMouseenter: () => {
        clearTimeout(hoverCloseTimer);
        lockPreviewSuppression(null);
      },
      onMouseleave: () => {
        if (!popoverPinned) scheduleHidePopover();
        releasePreviewSuppression();
      },
    });
    document.body.appendChild(popoverEl);

    document.addEventListener("click", (e) => {
      if (!popoverEl || !popoverEl.classList.contains("visible")) return;
      if (popoverEl.contains(e.target)) return;
      if (e.target?.closest?.(".ytds-badge-wrap")) return;
      hidePopover(true);
    });
    window.addEventListener(
      "scroll",
      () => {
        if (!popoverPinned && popoverEl?.classList.contains("visible")) {
          hidePopover(true);
        }
      },
      { passive: true }
    );
    return popoverEl;
  }

  function scheduleHidePopover() {
    clearTimeout(hoverCloseTimer);
    hoverCloseTimer = setTimeout(() => {
      if (!popoverPinned) hidePopover(true);
    }, 200);
  }

  function hidePopover(force = false) {
    if (!force && popoverPinned) return;
    popoverPinned = false;
    popoverExpanded = false;
    popoverVideoId = null;
    if (popoverEl) popoverEl.classList.remove("visible");
    releasePreviewSuppression();
  }

  function renderPopoverContent(videoId, anchorEl) {
    const entry = cache[videoId];
    if (!entry || !entry.answers) return;

    const evalRes = CFG.computeWeightedEvaluation(entry.answers, settings.dimensions);
    if (!evalRes) return;

    const pop = ensurePopover();
    if (popoverVideoId !== videoId) {
      popoverExpanded = false;
    }
    popoverVideoId = videoId;

    const accentVar = getTierCssVar(evalRes.tierClass);
    const sortedDims = [...evalRes.breakdown].sort(
      (a, b) => Math.abs(b.pointImpact) - Math.abs(a.pointImpact)
    );
    const visibleDims = popoverExpanded ? sortedDims : sortedDims.slice(0, 5);

    const headNode = el(
      "div",
      { className: "ytds-pop-head" },
      el(
        "div",
        { className: "ytds-pop-meta" },
        el(
          "div",
          { className: "ytds-pop-verdict-row" },
          el(
            "span",
            { className: "ytds-pop-tier-pill", style: { "--tier-accent": accentVar } },
            `${evalRes.grade} 级`
          ),
          el("span", { className: "ytds-pop-verdict" }, evalRes.verdict)
        ),
        el("div", { className: "ytds-pop-title" }, entry.title || videoId)
      ),
      el(
        "div",
        { className: "ytds-pop-score-col" },
        el("span", { className: "ytds-pop-big-num" }, evalRes.totalScore),
        el("span", { className: "ytds-pop-denom" }, "/100")
      )
    );

    const tagsNode =
      evalRes.choiceTags.length > 0
        ? el(
            "div",
            { className: "ytds-pop-tags" },
            ...evalRes.choiceTags.map((t) =>
              el("span", { className: "ytds-choice-chip" }, t.label, el("strong", null, t.display))
            )
          )
        : null;

    const secLabel = el(
      "div",
      { className: "ytds-pop-section-label" },
      el("span", null, popoverExpanded ? `全部 ${sortedDims.length} 项加权维度` : "核心决定性维度"),
      el("span", null, "原值 / 得分影响")
    );

    const listNode = el(
      "div",
      { className: "ytds-pop-list" },
      ...visibleDims.map((d) => {
        const isPen = d.weight < 0;
        const pct = Math.round(d.norm * 100);
        const impactStr =
          d.weight === 0
            ? "0"
            : isPen
              ? d.pointImpact.toFixed(1)
              : `+${d.pointImpact.toFixed(1)}`;
        const wtCls = d.weight > 0 ? "pos" : d.weight < 0 ? "neg" : "";
        return el(
          "div",
          {
            className: "ytds-dim-row",
            title: `${d.label}（权重 ${d.weight > 0 ? "+" + d.weight : d.weight}）`,
          },
          el("span", { className: "ytds-dim-name" }, d.shortLabel),
          el(
            "div",
            { className: "ytds-dim-bar-bg" },
            el("div", {
              className: `ytds-dim-bar-fill ${isPen ? "is-penalty" : ""}`,
              style: { width: `${pct}%` },
            })
          ),
          el("span", { className: "ytds-dim-raw" }, d.rawDisplay),
          el("span", { className: `ytds-dim-wt ${wtCls}` }, impactStr)
        );
      })
    );

    const expandBtn =
      sortedDims.length > 5
        ? el(
            "button",
            {
              type: "button",
              className: "ytds-expand-btn",
              onClick: (e) => {
                stopBubble(e);
                popoverPinned = true;
                popoverExpanded = !popoverExpanded;
                renderPopoverContent(videoId, anchorEl);
              },
            },
            popoverExpanded ? "收起次要维度" : `展开全部 ${sortedDims.length} 项维度`
          )
        : null;

    const costCnyFen = ((entry.costCny || 0) * 100).toFixed(1);
    const tokensK = entry.inputTokens ? `${(entry.inputTokens / 1000).toFixed(0)}K` : "-";
    const missingEnabled = settings.dimensions.filter(
      (d) => d.enabled && !Object.prototype.hasOwnProperty.call(entry.answers, d.id)
    ).length;
    const footInfo =
      missingEnabled > 0
        ? `${entry.elapsedSec || "-"}s · ${costCnyFen}分 · ${missingEnabled}项新维度待重测`
        : `${entry.elapsedSec || "-"}s · ¥${(entry.costCny || 0).toFixed(3)} · ${tokensK} tok`;

    const footNode = el(
      "div",
      { className: "ytds-pop-foot" },
      el("span", null, footInfo),
      el(
        "div",
        { className: "ytds-pop-actions" },
        el(
          "button",
          {
            type: "button",
            className: "ytds-pop-btn",
            onClick: (e) => {
              stopBubble(e);
              hidePopover(true);
              triggerEvaluate(videoId, { force: true });
            },
          },
          iconSvg("refresh"),
          "重测"
        ),
        el(
          "button",
          {
            type: "button",
            className: "ytds-pop-btn",
            title: "关闭",
            onClick: (e) => {
              stopBubble(e);
              hidePopover(true);
            },
          },
          iconSvg("close")
        )
      )
    );

    pop.replaceChildren(
      ...[headNode, tagsNode, secLabel, listNode, expandBtn, footNode].filter(Boolean)
    );

    // Position cleanly inside viewport without clipping
    pop.style.visibility = "hidden";
    pop.classList.add("visible");
    const rect = anchorEl.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = rect.left;
    if (left + popRect.width > vw - 14) {
      left = Math.max(14, vw - popRect.width - 14);
    }
    let top = rect.bottom + 8;
    if (top + popRect.height > vh - 14) {
      top = Math.max(14, rect.top - popRect.height - 8);
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.visibility = "visible";
  }

  function renderBadge(cardEl) {
    const meta = cardRegistry.get(cardEl);
    if (!meta) return;

    const { videoId, thumbEl, badgeWrap, durationSec } = meta;
    badgeWrap.replaceChildren();
    cardEl.classList.remove("ytds-card-dim");

    const maxSec = (Number(settings.maxMinutes) || 38) * 60;
    const entry = cache[videoId];
    const loading = loadingState.get(videoId);
    const errMsg = errorState.get(videoId);

    const pill = el("button", {
      type: "button",
      className: "ytds-pill",
      onMousedown: stopBubble,
      onPointerenter: (e) => {
        stopHoverBubble(e);
        lockPreviewSuppression(thumbEl);
      },
      onMouseenter: (e) => {
        stopHoverBubble(e);
        lockPreviewSuppression(thumbEl);
      },
      onMousemove: stopHoverBubble,
      onPointermove: stopHoverBubble,
      onMouseleave: () => {
        releasePreviewSuppression();
      },
    });

    if (loading) {
      const sec = ((Date.now() - loading.startTs) / 1000).toFixed(1);
      pill.classList.add("state-loading");
      pill.replaceChildren(
        el("span", { className: "ytds-spinner" }),
        el("span", null, `评估中 ${sec}s`)
      );
      pill.addEventListener("click", stopBubble);
      badgeWrap.appendChild(pill);
      return;
    }

    if (entry && entry.answers) {
      const evalRes = CFG.computeWeightedEvaluation(entry.answers, settings.dimensions);
      if (evalRes) {
        pill.classList.add("state-scored", evalRes.tierClass);
        const primaryTag = evalRes.microTags[0];
        const parts = [
          el("span", { className: "ytds-tier-indicator" }),
          el("span", { className: "ytds-score-num" }, evalRes.totalScore),
          el("span", { className: "ytds-grade-code" }, evalRes.grade),
        ];
        if (primaryTag) {
          parts.push(el("span", { className: "ytds-sep" }));
          parts.push(
            el(
              "span",
              { className: `ytds-inline-tag ${primaryTag.tone === "warn" ? "is-warn" : ""}` },
              primaryTag.text
            )
          );
        }
        pill.replaceChildren(...parts);
        pill.title = `${evalRes.verdict}（悬停查看详情，点击固定）`;

        pill.addEventListener("mouseenter", () => {
          clearTimeout(hoverCloseTimer);
          lockPreviewSuppression(thumbEl);
          if (!popoverPinned || popoverVideoId === videoId) {
            renderPopoverContent(videoId, pill);
          }
        });
        pill.addEventListener("mouseleave", () => {
          if (!popoverPinned) scheduleHidePopover();
          releasePreviewSuppression();
        });
        pill.addEventListener("click", (e) => {
          stopBubble(e);
          lockPreviewSuppression(thumbEl);
          if (popoverPinned && popoverVideoId === videoId) {
            hidePopover(true);
          } else {
            popoverPinned = true;
            renderPopoverContent(videoId, pill);
          }
        });

        badgeWrap.appendChild(pill);

        if (settings.filterMode === "high" && evalRes.totalScore < 70) {
          cardEl.classList.add("ytds-card-dim");
        } else if (settings.filterMode === "hide_low" && evalRes.totalScore < 55) {
          cardEl.classList.add("ytds-card-dim");
        }
        return;
      }
    }

    if (errMsg) {
      pill.classList.add("state-error");
      pill.replaceChildren(iconSvg("alert"), el("span", null, "重试"));
      pill.title = errMsg;
      pill.addEventListener("click", (e) => {
        stopBubble(e);
        triggerEvaluate(videoId, { force: true });
      });
      badgeWrap.appendChild(pill);
      return;
    }

    if (durationSec === -1) {
      pill.classList.add("state-skip");
      pill.textContent = "直播";
      pill.title = "直播流暂不支持直传决策评估";
      pill.addEventListener("click", stopBubble);
      badgeWrap.appendChild(pill);
      return;
    }

    if (typeof durationSec === "number" && durationSec > maxSec) {
      const mins = Math.round(durationSec / 60);
      pill.classList.add("state-skip");
      pill.textContent = `${mins}m 超上限`;
      pill.title = `超过当前 ${settings.maxMinutes} 分钟窗口上限，点击仍可尝试`;
      pill.addEventListener("click", (e) => {
        stopBubble(e);
        triggerEvaluate(videoId, { force: false });
      });
      badgeWrap.appendChild(pill);
      return;
    }

    pill.classList.add("state-idle");
    pill.replaceChildren(iconSvg("radar"), el("span", null, "AI 评分"));
    pill.title = "点击用 Gemini Decision 1 零下载评估整条视频（约 7 分钱 / 10 秒）";
    pill.addEventListener("click", (e) => {
      stopBubble(e);
      triggerEvaluate(videoId, { force: false });
    });
    badgeWrap.appendChild(pill);
  }

  function renderAllForVideo(videoId) {
    for (const [cardEl, meta] of cardRegistry.entries()) {
      if (!document.body.contains(cardEl)) {
        cardRegistry.delete(cardEl);
        continue;
      }
      if (meta.videoId === videoId) {
        renderBadge(cardEl);
      }
    }
    updateDockStats();
  }

  function renderAllBadges() {
    for (const [cardEl] of cardRegistry.entries()) {
      if (!document.body.contains(cardEl)) {
        cardRegistry.delete(cardEl);
        continue;
      }
      renderBadge(cardEl);
    }
    if (popoverVideoId && popoverEl?.classList.contains("visible")) {
      for (const [, meta] of cardRegistry.entries()) {
        if (meta.videoId === popoverVideoId) {
          const pill = meta.badgeWrap.querySelector(".ytds-pill");
          if (pill) renderPopoverContent(popoverVideoId, pill);
          break;
        }
      }
    }
    updateDockStats();
  }

  async function triggerEvaluate(videoId, { force = false } = {}) {
    if (loadingState.has(videoId)) return;

    let sampleMeta = { title: "", channel: "", durationSec: null };
    for (const meta of cardRegistry.values()) {
      if (meta.videoId === videoId) {
        sampleMeta = meta;
        break;
      }
    }

    errorState.delete(videoId);
    const startTs = Date.now();
    const timerId = setInterval(() => renderAllForVideo(videoId), 300);
    loadingState.set(videoId, { startTs, timerId });
    renderAllForVideo(videoId);

    try {
      const resp = await chrome.runtime.sendMessage({
        type: "EVALUATE_VIDEO",
        payload: {
          videoId,
          title: sampleMeta.title,
          channel: sampleMeta.channel,
          durationSec: sampleMeta.durationSec,
          force,
        },
      });
      if (!resp || !resp.ok) {
        throw new Error(resp?.error || "未知错误");
      }
      cache[videoId] = resp.entry;
    } catch (err) {
      const msg = err?.message || String(err);
      errorState.set(videoId, msg);
      showToast(`评估失败：${msg}`, true, 5000);
    } finally {
      const st = loadingState.get(videoId);
      if (st) clearInterval(st.timerId);
      loadingState.delete(videoId);
      renderAllForVideo(videoId);
    }
  }

  function getVisibleUnscoredVideoIds(limit = 8) {
    const maxSec = (Number(settings.maxMinutes) || 38) * 60;
    const vh = window.innerHeight;
    const candidates = [];
    const seen = new Set();

    for (const [cardEl, meta] of cardRegistry.entries()) {
      if (!document.body.contains(cardEl)) continue;
      if (seen.has(meta.videoId)) continue;
      if (cache[meta.videoId] || loadingState.has(meta.videoId)) continue;
      if (meta.durationSec === -1) continue;
      if (typeof meta.durationSec === "number" && meta.durationSec > maxSec) continue;

      const rect = meta.thumbEl.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 60) continue;
      if (rect.bottom >= 0 && rect.top <= vh + 240) {
        seen.add(meta.videoId);
        candidates.push({ videoId: meta.videoId, top: rect.top, left: rect.left });
      }
    }

    candidates.sort((a, b) => (Math.abs(a.top - b.top) < 40 ? a.left - b.left : a.top - b.top));
    return candidates.slice(0, limit).map((c) => c.videoId);
  }

  async function scanVisibleBatch() {
    const ids = getVisibleUnscoredVideoIds(8);
    if (ids.length === 0) {
      showToast("当前屏幕内可见视频都已评分，往下滑可继续扫描。", false, 2600);
      return;
    }
    showToast(`开始并发评估本屏 ${ids.length} 条视频（每条约 7 至 11 秒）`, false, 3000);
    await Promise.allSettled(ids.map((id) => triggerEvaluate(id)));
  }

  async function persistPartialSettings(patch) {
    const res = await chrome.storage.local.get(SETTINGS_KEY);
    const cur = CFG.mergeSettings(res[SETTINGS_KEY]);
    await chrome.storage.local.set({ [SETTINGS_KEY]: { ...cur, ...patch } });
  }

  function ensureDock() {
    if (dockEl && document.body.contains(dockEl)) return dockEl;

    const brand = el(
      "span",
      {
        className: "ytds-dock-brand",
        title: "点击折叠或展开控制条",
        onClick: () => dockEl.classList.toggle("collapsed"),
      },
      iconSvg("radar"),
      el("span", null, "选片雷达")
    );

    const scanBtn = el(
      "button",
      {
        type: "button",
        className: "ytds-dock-btn",
        dataset: { act: "scan-visible" },
        onClick: () => scanVisibleBatch(),
      },
      iconSvg("scan"),
      el("span", { dataset: { role: "scan-label" } }, "扫本屏")
    );

    const autoBtn = el(
      "button",
      {
        type: "button",
        className: "ytds-dock-chip",
        dataset: { act: "toggle-auto" },
        title: "开启后滑动首页时自动评估可见视频",
        onClick: async () => {
          settings.autoScanVisible = !settings.autoScanVisible;
          await persistPartialSettings({ autoScanVisible: settings.autoScanVisible });
          updateDockStats();
          if (settings.autoScanVisible) {
            showToast("已开启自动扫描", false, 2200);
            scanVisibleBatch();
          } else {
            showToast("已关闭自动扫描", false, 2000);
          }
        },
      },
      "自动扫 · 关"
    );

    const filterBtn = el(
      "button",
      {
        type: "button",
        className: "ytds-dock-chip",
        dataset: { act: "cycle-filter" },
        title: "按评分筛选或淡化低分视频",
        onClick: async () => {
          const order = ["all", "high", "hide_low"];
          const idx = order.indexOf(settings.filterMode);
          settings.filterMode = order[(idx + 1) % order.length];
          await persistPartialSettings({ filterMode: settings.filterMode });
          renderAllBadges();
        },
      },
      "全部"
    );

    const statEl = el("span", { className: "ytds-dock-stat", dataset: { role: "stat" } }, "0 条");

    dockEl = el(
      "div",
      { id: "ytds-dock" },
      brand,
      el("div", { className: "ytds-dock-body" }, scanBtn, autoBtn, filterBtn, statEl)
    );

    document.body.appendChild(dockEl);
    updateDockStats();
    return dockEl;
  }

  function updateDockStats() {
    if (!dockEl) return;
    const scanLabel = dockEl.querySelector("[data-role='scan-label']");
    const autoBtn = dockEl.querySelector("[data-act='toggle-auto']");
    const filterBtn = dockEl.querySelector("[data-act='cycle-filter']");
    const statEl = dockEl.querySelector("[data-role='stat']");

    const visibleUnscored = getVisibleUnscoredVideoIds(8).length;
    const activeCount = loadingState.size;
    if (scanLabel) {
      if (activeCount > 0) {
        scanLabel.textContent = `评估中 ${activeCount}`;
      } else {
        scanLabel.textContent = visibleUnscored > 0 ? `扫本屏 (${visibleUnscored})` : "扫本屏";
      }
    }

    autoBtn.textContent = settings.autoScanVisible ? "自动扫 · 开" : "自动扫 · 关";
    autoBtn.classList.toggle("active", Boolean(settings.autoScanVisible));

    const filterLabels = {
      all: "筛选 · 全部",
      high: "仅看 ≥70",
      hide_low: "淡化低分",
    };
    filterBtn.textContent = filterLabels[settings.filterMode] || "筛选 · 全部";
    filterBtn.classList.toggle("active", settings.filterMode !== "all");

    const entries = Object.values(cache);
    const totalCny = entries.reduce((sum, e) => sum + (Number(e?.costCny) || 0), 0);
    statEl.textContent = `${entries.length} 条 · ¥${totalCny.toFixed(2)}`;
  }

  function positionBadgeOnCard(cardEl, thumbEl, badgeWrap) {
    // Align badgeWrap cleanly to thumbEl's top-left corner while remaining a sibling OUTSIDE thumbEl!
    const cRect = cardEl.getBoundingClientRect();
    const tRect = thumbEl.getBoundingClientRect();
    if (tRect.width > 0 && cRect.width > 0) {
      const offsetLeft = Math.max(0, Math.round(tRect.left - cRect.left)) + 8;
      const offsetTop = Math.max(0, Math.round(tRect.top - cRect.top)) + 8;
      badgeWrap.style.left = `${offsetLeft}px`;
      badgeWrap.style.top = `${offsetTop}px`;
    } else {
      badgeWrap.style.left = "8px";
      badgeWrap.style.top = "8px";
    }
  }

  function mountCards() {
    const selectors = [
      "ytd-rich-item-renderer",
      "ytd-video-renderer",
      "ytd-grid-video-renderer",
      "ytd-compact-video-renderer",
    ];
    const nodes = document.querySelectorAll(selectors.join(","));

    for (const cardEl of nodes) {
      const meta = findCardMetadata(cardEl);
      const existing = cardRegistry.get(cardEl);

      if (!meta) {
        if (existing) {
          existing.badgeWrap.remove();
          cardRegistry.delete(cardEl);
        }
        continue;
      }

      if (existing) {
        if (
          existing.videoId === meta.videoId &&
          existing.thumbEl === meta.thumbEl &&
          existing.badgeWrap.isConnected
        ) {
          if (existing.durationSec === null && meta.durationSec !== null) {
            existing.durationSec = meta.durationSec;
            renderBadge(cardEl);
          }
          continue;
        }
        existing.badgeWrap.remove();
        cardRegistry.delete(cardEl);
      }

      // Mount badgeWrap directly on cardEl (OUTSIDE thumbnail <a> & yt-thumbnail-view-model!)
      cardEl.classList.add("ytds-card-host");
      const badgeWrap = el("div", {
        className: "ytds-badge-wrap",
        onMousedown: stopBubble,
        onClick: stopBubble,
        onMouseenter: (e) => {
          stopHoverBubble(e);
          lockPreviewSuppression(meta.thumbEl);
        },
        onPointerenter: (e) => {
          stopHoverBubble(e);
          lockPreviewSuppression(meta.thumbEl);
        },
        onMouseover: stopHoverBubble,
        onPointerover: stopHoverBubble,
        onMouseleave: () => {
          releasePreviewSuppression();
        },
      });
      positionBadgeOnCard(cardEl, meta.thumbEl, badgeWrap);
      cardEl.appendChild(badgeWrap);

      cardRegistry.set(cardEl, { ...meta, badgeWrap });
      renderBadge(cardEl);

      if (autoObserver) {
        autoObserver.observe(cardEl);
      }
    }

    updateDockStats();
  }

  function setupPreviewHoverGuard() {
    // Capture-phase pointermove guard: even if YouTube's <ytd-video-preview> already popped up
    // over a thumbnail and intercepts mouseenter, moving the cursor into ANY badge's bounding box
    // immediately hides/pauses the mini-player AND opens the breakdown popover reliably!
    window.addEventListener(
      "pointermove",
      (e) => {
        const x = e.clientX;
        const y = e.clientY;

        if (popoverEl && popoverEl.classList.contains("visible")) {
          const pr = popoverEl.getBoundingClientRect();
          // Include a 14px vertical bridge above/below popover so cursor moving from badge -> popover never flickers
          if (x >= pr.left - 8 && x <= pr.right + 8 && y >= pr.top - 16 && y <= pr.bottom + 14) {
            clearTimeout(hoverCloseTimer);
            lockPreviewSuppression(null);
            return;
          }
        }

        let hitMeta = null;
        for (const [cardEl, meta] of cardRegistry.entries()) {
          if (!cardEl.isConnected || !meta.badgeWrap.isConnected) continue;
          const r = meta.badgeWrap.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) {
            hitMeta = meta;
            break;
          }
        }

        if (hitMeta) {
          clearTimeout(hoverCloseTimer);
          lockPreviewSuppression(hitMeta.thumbEl);
          if (cache[hitMeta.videoId]?.answers && (!popoverPinned || popoverVideoId === hitMeta.videoId)) {
            const pill = hitMeta.badgeWrap.querySelector(".ytds-pill.state-scored");
            if (pill && (!popoverEl?.classList.contains("visible") || popoverVideoId !== hitMeta.videoId)) {
              renderPopoverContent(hitMeta.videoId, pill);
            }
          }
        } else {
          if (!popoverPinned && popoverEl?.classList.contains("visible")) {
            scheduleHidePopover();
          }
          if (document.documentElement.classList.contains("ytds-suppress-preview")) {
            releasePreviewSuppression();
          }
        }
      },
      { capture: true, passive: true }
    );
  }

  function setupObservers() {
    setupPreviewHoverGuard();
    autoObserver = new IntersectionObserver(
      (entries) => {
        if (!settings.autoScanVisible) return;
        for (const ent of entries) {
          if (!ent.isIntersecting) continue;
          const meta = cardRegistry.get(ent.target);
          if (!meta) continue;
          const maxSec = (Number(settings.maxMinutes) || 38) * 60;
          if (
            !cache[meta.videoId] &&
            !loadingState.has(meta.videoId) &&
            !errorState.has(meta.videoId) &&
            meta.durationSec !== -1 &&
            (meta.durationSec === null || meta.durationSec <= maxSec)
          ) {
            triggerEvaluate(meta.videoId);
          }
        }
      },
      { threshold: 0.45 }
    );

    const mo = new MutationObserver(() => {
      clearTimeout(scanDebounceTimer);
      scanDebounceTimer = setTimeout(mountCards, 260);
    });
    mo.observe(document.body, { childList: true, subtree: true });

    window.addEventListener("yt-navigate-finish", () => {
      hidePopover(true);
      setTimeout(mountCards, 450);
    });

    window.addEventListener(
      "scroll",
      () => {
        clearTimeout(scanDebounceTimer);
        scanDebounceTimer = setTimeout(updateDockStats, 250);
      },
      { passive: true }
    );
  }

  async function init() {
    try {
      const resp = await chrome.runtime.sendMessage({ type: "GET_STATE" });
      if (resp && resp.ok) {
        settings = CFG.mergeSettings(resp.settings);
        cache = resp.cache || {};
      }
    } catch {
      const stored = await chrome.storage.local.get([SETTINGS_KEY, CACHE_KEY]);
      settings = CFG.mergeSettings(stored[SETTINGS_KEY]);
      cache = stored[CACHE_KEY] || {};
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes[SETTINGS_KEY]) {
        settings = CFG.mergeSettings(changes[SETTINGS_KEY].newValue);
        renderAllBadges();
      }
      if (changes[CACHE_KEY]) {
        cache = changes[CACHE_KEY].newValue || {};
        renderAllBadges();
      }
    });

    ensureDock();
    setupObservers();
    mountCards();
  }

  init();
})();
