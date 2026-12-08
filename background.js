import "./shared/config.js";

const {
  MODEL_ID,
  DECISIONS_ENDPOINT,
  buildQuestionsPayload,
  estimateCost,
  mergeSettings,
} = globalThis.YTScoutConfig;

const CACHE_KEY = "ytScoutCacheV1";
const SETTINGS_KEY = "ytScoutSettingsV1";
const MAX_CACHE_ENTRIES = 250;

// Active in-flight deduplication map: videoId -> Promise
const inflight = new Map();

// Simple concurrency semaphore queue
let activeWorkers = 0;
const waitQueue = [];

async function withConcurrency(limit, fn) {
  const maxConc = Math.max(1, Math.min(8, Number(limit) || 3));
  if (activeWorkers >= maxConc) {
    await new Promise((resolve) => waitQueue.push(resolve));
  }
  activeWorkers += 1;
  try {
    return await fn();
  } finally {
    activeWorkers -= 1;
    if (waitQueue.length > 0) {
      const next = waitQueue.shift();
      next();
    }
  }
}

async function getSettings() {
  const res = await chrome.storage.local.get(SETTINGS_KEY);
  return mergeSettings(res[SETTINGS_KEY]);
}

async function getCache() {
  const res = await chrome.storage.local.get(CACHE_KEY);
  return res[CACHE_KEY] && typeof res[CACHE_KEY] === "object" ? res[CACHE_KEY] : {};
}

async function saveCacheEntry(videoId, entry) {
  const cache = await getCache();
  cache[videoId] = entry;
  // Prune oldest entries if exceeding cap
  const keys = Object.keys(cache);
  if (keys.length > MAX_CACHE_ENTRIES) {
    keys
      .sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0))
      .slice(0, keys.length - MAX_CACHE_ENTRIES)
      .forEach((k) => delete cache[k]);
  }
  await chrome.storage.local.set({ [CACHE_KEY]: cache });
}

async function fetchWithRetry(url, options, maxRetries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const res = await fetch(url, options);
      if (res.ok) return res;
      const errText = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      let msg = `HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(errText);
        msg = parsed?.error?.message || msg;
      } catch {
        if (errText) msg = `${msg}: ${errText.slice(0, 180)}`;
      }
      throw new Error(msg);
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && String(err?.message || "").includes("Failed to fetch")) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error("请求失败");
}

async function evaluateVideo({ videoId, title, channel, durationSec, force = false }) {
  if (!videoId) throw new Error("缺少 videoId");

  const settings = await getSettings();
  if (!settings.apiKey || !settings.apiKey.trim()) {
    throw new Error("未配置 Gemini API Key，请先点击浏览器右上角插件图标填入 Key。");
  }

  if (!force) {
    const cache = await getCache();
    if (cache[videoId] && cache[videoId].answers) {
      return { cached: true, entry: cache[videoId] };
    }
  }

  if (inflight.has(videoId)) {
    return inflight.get(videoId);
  }

  const promise = withConcurrency(settings.concurrency, async () => {
    const questions = buildQuestionsPayload(settings.dimensions);
    if (Object.keys(questions).length === 0) {
      throw new Error("至少需要开启 1 个评判维度");
    }

    const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const payload = {
      model: MODEL_ID,
      input: [
        {
          type: "video",
          uri: ytUrl,
          mime_type: "video/mp4",
          resolution: settings.resolution || "low",
        },
      ],
      questions,
    };

    const t0 = Date.now();
    const res = await fetchWithRetry(DECISIONS_ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": settings.apiKey.trim(),
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    const cost = estimateCost(data.usage);

    const entry = {
      videoId,
      url: ytUrl,
      title: title || "",
      channel: channel || "",
      durationSec: durationSec || null,
      resolution: settings.resolution || "low",
      answers: data.answers || {},
      usage: data.usage || {},
      elapsedSec,
      inputTokens: cost.inputTokens,
      costUsd: cost.costUsd,
      costCny: cost.costCny,
      ts: Date.now(),
    };

    await saveCacheEntry(videoId, entry);
    return { cached: false, entry };
  }).finally(() => {
    inflight.delete(videoId);
  });

  inflight.set(videoId, promise);
  return promise;
}

async function testApiKey(apiKey) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("请先输入 API Key");
  }
  const t0 = Date.now();
  const res = await fetchWithRetry(
    DECISIONS_ENDPOINT,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey.trim(),
      },
      body: JSON.stringify({
        model: MODEL_ID,
        input: "这是一条测试 Gemini Decision 1 连通性的简短消息。",
        questions: {
          ping_ok: {
            type: "noul",
            instructions: "这是中文句子吗？",
          },
        },
      }),
    },
    0
  );
  const data = await res.json();
  const ms = Date.now() - t0;
  return {
    ok: true,
    ms,
    noul: data?.answers?.ping_ok?.noul ?? null,
    tokens: data?.usage?.total_input_tokens ?? 0,
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg?.type === "EVALUATE_VIDEO") {
        const result = await evaluateVideo(msg.payload || {});
        sendResponse({ ok: true, ...result });
        return;
      }
      if (msg?.type === "GET_STATE") {
        const [settings, cache] = await Promise.all([getSettings(), getCache()]);
        sendResponse({
          ok: true,
          settings: { ...settings, hasApiKey: Boolean(settings.apiKey && settings.apiKey.trim()), apiKey: undefined },
          cache,
        });
        return;
      }
      if (msg?.type === "TEST_API_KEY") {
        const result = await testApiKey(msg.apiKey);
        sendResponse({ ok: true, ...result });
        return;
      }
      if (msg?.type === "CLEAR_CACHE") {
        await chrome.storage.local.set({ [CACHE_KEY]: {} });
        sendResponse({ ok: true });
        return;
      }
      if (msg?.type === "OPEN_POPUP_HINT") {
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, error: "Unknown message type" });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true; // keep message channel open for async response
});
