(function () {
  const CFG = globalThis.YTScoutConfig;
  const SETTINGS_KEY = "ytScoutSettingsV1";
  const CACHE_KEY = "ytScoutCacheV1";

  let settings = CFG.mergeSettings(null);
  let cache = {};

  const $ = (sel) => document.querySelector(sel);

  async function saveSettings() {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    updateHeaderStatus();
  }

  function updateHeaderStatus() {
    const badge = $("#key-badge");
    const hasKey = Boolean(settings.apiKey && settings.apiKey.trim());
    badge.textContent = hasKey ? "已连接" : "未配置 Key";
    badge.className = `status-pill ${hasKey ? "ok" : "warn"}`;
  }

  function renderPresets() {
    const wrap = $("#preset-list");
    wrap.innerHTML = "";
    for (const [id, preset] of Object.entries(CFG.PRESETS)) {
      const btn = document.createElement("button");
      btn.className = `preset-btn ${settings.presetId === id ? "active" : ""}`;
      btn.textContent = preset.name;
      btn.title = preset.desc;
      btn.addEventListener("click", async () => {
        settings.presetId = id;
        for (const dim of settings.dimensions) {
          if (Object.prototype.hasOwnProperty.call(preset.weights, dim.id)) {
            dim.weight = preset.weights[dim.id];
            dim.enabled = dim.weight !== 0;
          }
        }
        await saveSettings();
        renderPresets();
        renderDimensions();
      });
      wrap.appendChild(btn);
    }
  }

  function renderDimensions() {
    const container = $("#dim-groups");
    container.innerHTML = "";

    const groupOrder = [
      { key: "content", title: "硬核含金量", meta: "正向加权" },
      { key: "creator", title: "选题与复用", meta: "正向加权" },
      { key: "craft", title: "视听质感", meta: "正向加权" },
      { key: "penalty", title: "防踩雷扣分", meta: "负向扣分" },
      { key: "custom", title: "自定义维度", meta: "手动新增" },
      { key: "tag", title: "辅助分类标签", meta: "仅展示不计分" },
    ];

    for (const g of groupOrder) {
      const items = settings.dimensions.filter((d) => d.group === g.key);
      if (items.length === 0) continue;

      const card = document.createElement("div");
      card.className = "section-block";

      const head = document.createElement("div");
      head.className = "sec-head";
      const h2 = document.createElement("h2");
      h2.textContent = g.title;
      const meta = document.createElement("span");
      meta.className = "sec-meta";
      meta.textContent = g.meta;
      head.append(h2, meta);
      card.appendChild(head);

      for (const dim of items) {
        const row = document.createElement("div");
        row.className = "dim-item";
        const isPenalty = dim.group === "penalty" || dim.weight < 0;
        const isTag = dim.type === "choice";

        const top = document.createElement("div");
        top.className = "dim-top";

        const checkLabel = document.createElement("label");
        checkLabel.className = "dim-check";
        checkLabel.title = dim.instructions;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = Boolean(dim.enabled);
        cb.addEventListener("change", async () => {
          dim.enabled = cb.checked;
          await saveSettings();
        });
        const nameSpan = document.createElement("span");
        nameSpan.textContent = dim.label;
        checkLabel.append(cb, nameSpan);

        const rightBox = document.createElement("div");
        rightBox.style.display = "flex";
        rightBox.style.alignItems = "center";
        rightBox.style.gap = "6px";

        const typeBadge = document.createElement("span");
        typeBadge.className = "dim-type";
        typeBadge.textContent = dim.type === "noul" ? "是非" : dim.type === "score" ? "打分" : "标签";
        rightBox.appendChild(typeBadge);

        if (dim.group === "custom") {
          const delBtn = document.createElement("button");
          delBtn.className = "btn-del-dim";
          delBtn.textContent = "删除";
          delBtn.addEventListener("click", async () => {
            settings.dimensions = settings.dimensions.filter((d) => d.id !== dim.id);
            await saveSettings();
            renderDimensions();
          });
          rightBox.appendChild(delBtn);
        }

        top.append(checkLabel, rightBox);
        row.appendChild(top);

        if (!isTag) {
          const sliderRow = document.createElement("div");
          sliderRow.className = `dim-slider-row ${isPenalty ? "is-neg" : ""}`;

          const rng = document.createElement("input");
          rng.type = "range";
          if (dim.group === "penalty") {
            rng.min = "-30";
            rng.max = "0";
          } else if (dim.group === "custom") {
            rng.min = "-30";
            rng.max = "30";
          } else {
            rng.min = "0";
            rng.max = "30";
          }
          rng.value = String(dim.weight);

          const valSpan = document.createElement("span");
          const setValText = (w) => {
            valSpan.textContent = w > 0 ? `+${w}` : String(w);
            valSpan.className = `wt-val ${w > 0 ? "pos" : w < 0 ? "neg" : "zero"}`;
          };
          setValText(dim.weight);

          rng.addEventListener("input", () => {
            const w = parseInt(rng.value, 10);
            dim.weight = w;
            settings.presetId = "custom";
            setValText(w);
          });
          rng.addEventListener("change", async () => {
            await saveSettings();
            renderPresets();
          });

          sliderRow.append(rng, valSpan);
          row.appendChild(sliderRow);
        }

        card.appendChild(row);
      }

      container.appendChild(card);
    }
  }

  function renderApiControls() {
    $("#api-key-input").value = settings.apiKey || "";
    $("#sel-res").value = settings.resolution || "low";
    $("#rng-max-min").value = String(settings.maxMinutes || 38);
    $("#val-max-min").textContent = `${settings.maxMinutes || 38}m`;
    $("#rng-conc").value = String(settings.concurrency || 3);
    $("#val-conc").textContent = String(settings.concurrency || 3);
    $("#chk-auto").checked = Boolean(settings.autoScanVisible);

    const entries = Object.values(cache || {});
    const totalCny = entries.reduce((sum, e) => sum + (Number(e?.costCny) || 0), 0);
    $("#cache-summary").textContent = `已缓存 ${entries.length} 条 · 累计 ¥${totalCny.toFixed(2)}`;
  }

  function bindEvents() {
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
        document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
        tab.classList.add("active");
        $(`#tab-${tab.dataset.tab}`).classList.add("active");
      });
    });

    $("#btn-toggle-key").addEventListener("click", () => {
      const inp = $("#api-key-input");
      inp.type = inp.type === "password" ? "text" : "password";
    });

    $("#btn-save-key").addEventListener("click", async () => {
      settings.apiKey = $("#api-key-input").value.trim();
      await saveSettings();
      const msg = $("#test-result");
      msg.textContent = settings.apiKey ? "API Key 已保存到本机浏览器" : "已清空 API Key";
      msg.className = "test-msg ok";
    });

    $("#btn-test-key").addEventListener("click", async () => {
      const key = $("#api-key-input").value.trim();
      const msg = $("#test-result");
      msg.textContent = "正在连接 Gemini Decision 1...";
      msg.className = "test-msg";
      try {
        const resp = await chrome.runtime.sendMessage({ type: "TEST_API_KEY", apiKey: key });
        if (!resp || !resp.ok) throw new Error(resp?.error || "连通失败");
        settings.apiKey = key;
        await saveSettings();
        msg.textContent = `连通成功，延迟 ${resp.ms} ms`;
        msg.className = "test-msg ok";
      } catch (err) {
        msg.textContent = `测试失败：${err?.message || err}`;
        msg.className = "test-msg err";
      }
    });

    $("#sel-res").addEventListener("change", async (e) => {
      settings.resolution = e.target.value;
      await saveSettings();
    });

    $("#rng-max-min").addEventListener("input", (e) => {
      $("#val-max-min").textContent = `${e.target.value}m`;
    });
    $("#rng-max-min").addEventListener("change", async (e) => {
      settings.maxMinutes = parseInt(e.target.value, 10);
      await saveSettings();
    });

    $("#rng-conc").addEventListener("input", (e) => {
      $("#val-conc").textContent = e.target.value;
    });
    $("#rng-conc").addEventListener("change", async (e) => {
      settings.concurrency = parseInt(e.target.value, 10);
      await saveSettings();
    });

    $("#chk-auto").addEventListener("change", async (e) => {
      settings.autoScanVisible = e.target.checked;
      await saveSettings();
    });

    $("#btn-add-custom").addEventListener("click", async () => {
      const label = $("#custom-label").value.trim();
      const inst = $("#custom-inst").value.trim();
      const weight = Math.max(-30, Math.min(30, parseInt($("#custom-weight").value, 10) || 10));
      if (!label || !inst) return;
      const id = `custom_${Date.now().toString(36)}`;
      settings.dimensions.push({
        id,
        group: "custom",
        groupLabel: "自定义",
        label,
        shortLabel: label.slice(0, 6),
        type: "noul",
        weight,
        enabled: true,
        instructions: inst,
      });
      $("#custom-label").value = "";
      $("#custom-inst").value = "";
      await saveSettings();
      renderDimensions();
    });

    $("#btn-reset-weights").addEventListener("click", async () => {
      const keepKey = settings.apiKey;
      settings = CFG.mergeSettings({ apiKey: keepKey });
      await saveSettings();
      renderPresets();
      renderDimensions();
      renderApiControls();
    });

    $("#btn-clear-cache").addEventListener("click", async () => {
      await chrome.runtime.sendMessage({ type: "CLEAR_CACHE" });
      cache = {};
      renderApiControls();
    });
  }

  async function init() {
    const stored = await chrome.storage.local.get([SETTINGS_KEY, CACHE_KEY]);
    settings = CFG.mergeSettings(stored[SETTINGS_KEY]);
    cache = stored[CACHE_KEY] || {};

    updateHeaderStatus();
    renderPresets();
    renderDimensions();
    renderApiControls();
    bindEvents();

    if (!settings.apiKey || !settings.apiKey.trim()) {
      document.querySelector(".tab[data-tab='api']")?.click();
    }
  }

  init();
})();
