/**
 * YT Decision Scout — Shared Rubric, Presets & Weighted Scoring Engine
 * Exposed on globalThis.YTScoutConfig for both content scripts and MV3 service worker/popup.
 */
(function (root) {
  const MODEL_ID = "gemini-decision-1";
  const DECISIONS_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";
  const PRICE_PER_MILLION_INPUT_USD = 0.10;
  const USD_TO_CNY = 7.2;

  /**
   * 16 atomic multimodal dimensions:
   * - 11 positive weighted dimensions (noul / score)
   * - 2 negative penalty dimensions (noul, weight < 0)
   * - 3 categorical context tag dimensions (choice, weight = 0)
   */
  const DEFAULT_DIMENSIONS = [
    // === 一、硬核含金量 ===
    {
      id: "has_real_hands_on",
      group: "content",
      groupLabel: "硬核含金量",
      label: "真实实操演示",
      shortLabel: "真实操",
      type: "noul",
      weight: 18,
      enabled: true,
      instructions: "视频里是否包含真实跑通的屏幕实操、运行代码、软件操作或一手实验结果？",
      criteria: {
        true_description: "画面能清楚看到真实软件操作、代码运行、端到端实测过程或真实对比数据。",
        false_description: "主要是口播念官方博客、纯放 PPT/概念宣传片、或只转述别人的帖子与新闻。",
      },
    },
    {
      id: "has_non_obvious_insights",
      group: "content",
      groupLabel: "硬核含金量",
      label: "独到避坑与反直觉",
      shortLabel: "独到干货",
      type: "noul",
      weight: 16,
      enabled: true,
      instructions: "主讲人是否讲出了官方文档或发布会通稿里没写的信息（例如真实踩坑报错、隐藏限制、实测反例、独门工作流或反直觉技巧）？",
    },
    {
      id: "info_density",
      group: "content",
      groupLabel: "硬核含金量",
      label: "信息密度与节奏",
      shortLabel: "高密度",
      type: "score",
      weight: 12,
      enabled: true,
      instructions: "评估整条视频的信息密度与画面推进效率。",
      criteria: [
        "大量寒暄废话、重复铺垫，或长时间人物大头照纯聊天。",
        "常规讲解节奏，有部分演示但推进偏慢或有注水段落。",
        "全程高密度，几乎每分钟都有具体演示、图表、代码或扎实结论。",
      ],
    },
    {
      id: "logic_clarity",
      group: "content",
      groupLabel: "硬核含金量",
      label: "结构与讲解清晰度",
      shortLabel: "逻辑清晰",
      type: "score",
      weight: 8,
      enabled: true,
      instructions: "评估视频的叙事结构、逻辑连贯性与新手理解门槛。",
      criteria: [
        "东拉西扯、跳跃混乱，不熟悉背景的人很难听懂重点。",
        "结构基本清楚，但偶有铺垫冗长或步骤跳脱。",
        "框架非常清晰，先给结论再循序拆解，普通观众也能顺畅跟上。",
      ],
    },
    {
      id: "evidence_rigor",
      group: "content",
      groupLabel: "硬核含金量",
      label: "数据与实测严谨度",
      shortLabel: "有硬证据",
      type: "noul",
      weight: 8,
      enabled: true,
      instructions: "视频里的核心结论是否给出了可验证的依据（如量化基准、真实费用账单、横向对比实验或完整报错日志），而不是空口夸大？",
    },

    // === 二、自媒体选题与复用价值 ===
    {
      id: "has_copyable_asset",
      group: "creator",
      groupLabel: "选题与复用",
      label: "可直接带走的资产",
      shortLabel: "有硬资产",
      type: "noul",
      weight: 12,
      enabled: true,
      instructions: "观众看完后，能不能直接拿走现成可用的硬资产（如开源仓库、具体安装命令、配置文件、完整提示词模板或清晰可照做的操作步骤）？",
    },
    {
      id: "topic_potential",
      group: "creator",
      groupLabel: "选题与复用",
      label: "选题爆款潜力",
      shortLabel: "高潜力",
      type: "score",
      weight: 12,
      enabled: true,
      instructions: "综合新奇度、实用痛点与传播要素，这条视频对应的题材有多值得做成内容选题？",
      criteria: [
        "题材平庸、过时或信息太浅，直接跳过。",
        "有一定参考价值，适合作为拼盘素材或短动态顺手带过。",
        "高潜力主力选题，实用痛点明确且极易引发高赞高收藏。",
      ],
    },
    {
      id: "has_hook_metric",
      group: "creator",
      groupLabel: "选题与复用",
      label: "强数字钩子与反差",
      shortLabel: "强钩子",
      type: "noul",
      weight: 8,
      enabled: true,
      instructions: "视频里有没有一眼就能当标题钩子的硬核数字或强反差对比（例如省钱几倍、提速多少、极低成本干完大批任务、或实测推翻常识）？",
    },
    {
      id: "self_reproducibility",
      group: "creator",
      groupLabel: "选题与复用",
      label: "个人低门槛复现",
      shortLabel: "易复现",
      type: "score",
      weight: 6,
      enabled: true,
      instructions: "作为一个普通个人用户或内容创作者，亲手复现并跑出类似效果的门槛有多低？",
      criteria: [
        "需要企业内测白名单、昂贵硬件集群或复杂私有环境，个人很难复现。",
        "需要一定技术配置或付费订阅/API，花半天时间能搭出来跑通。",
        "用公开工具、免费额度或简单步骤，1 小时内就能亲手跑出同款结果。",
      ],
    },
    {
      id: "domestic_fit",
      group: "creator",
      groupLabel: "选题与复用",
      label: "中文受众痛点贴合",
      shortLabel: "场景贴合",
      type: "noul",
      weight: 6,
      enabled: true,
      instructions: "忽略科学上网与海外支付门槛，单看痛点和应用场景本身：这套工具或方法对应的主题，是否高度贴合中文读者（内容创作、编程开发或日常办公）的真实需求？",
      criteria: {
        true_description: "解决的是通用 AI 编程、内容生产、办公提效或本地部署等中文读者同样高频遇到的痛点。",
        false_description: "强绑定海外小众法规或专属生态（如美国报税、欧美本地医疗/银行/特定房产系统），中文读者很难代入。",
      },
    },

    // === 三、视听与呈现质感 ===
    {
      id: "visual_audio_craft",
      group: "craft",
      groupLabel: "视听质感",
      label: "画面演示与音质体验",
      shortLabel: "视听舒适",
      type: "score",
      weight: 6,
      enabled: true,
      instructions: "评估视频的视觉演示清晰度与收音配音舒适度。",
      criteria: [
        "画面模糊杂乱、长时间固定大头照、或音质嘈杂机械生硬。",
        "画质与声音正常够用，但缺少重点高亮或可视化拆解。",
        "全屏演示清晰、图表或重点标注到位、人声流畅自然，观看很省力。",
      ],
    },

    // === 四、防踩雷扣分项（负权重）===
    {
      id: "is_promo_or_clickbait",
      group: "penalty",
      groupLabel: "防踩雷扣分",
      label: "软广 / 标题党扣分",
      shortLabel: "软广疑云",
      type: "noul",
      weight: -22,
      enabled: true,
      instructions: "这条视频整体上是不是更像恰饭软广、卖课引流、或情绪夸张但拿不出扎实对比证据的标题党？",
    },
    {
      id: "is_filler_or_anxiety",
      group: "penalty",
      groupLabel: "防踩雷扣分",
      label: "贩卖焦虑 / 水时长扣分",
      shortLabel: "水时长",
      type: "noul",
      weight: -10,
      enabled: true,
      instructions: "主讲人是否反复渲染淘汰焦虑、兜圈子拖延时长，或把三分钟能讲完的事硬拉成十几二十分钟？",
    },

    // === 五、辅助决策标签（choice，不计分只贴标签）===
    {
      id: "audience_ceiling",
      group: "tag",
      groupLabel: "辅助标签",
      label: "目标受众圈层",
      shortLabel: "受众",
      type: "choice",
      weight: 0,
      enabled: true,
      instructions: "视频解决的问题最适合哪一层观众？",
      criteria: {
        creator_or_office: "内容创作（写文章/做视频/做图）或普通白领日常办公效率。",
        vibe_coder_or_dev: "AI 编程、Agent 搭建、开发工作流或技术极客。",
        general_public: "面向大众的通用科技认知、生活效率或泛科普。",
        niche_enterprise: "偏垂直企业架构、小众行业系统或特定运维场景。",
        pure_toy_demo: "偏炫技玩具或娱乐整活，缺少日常实用价值。",
        other: "不属于以上任何类型。",
      },
      choiceLabels: {
        creator_or_office: "创作者/办公",
        vibe_coder_or_dev: "开发/极客",
        general_public: "大众通用",
        niche_enterprise: "垂直企业",
        pure_toy_demo: "炫技整活",
        other: "其他受众",
      },
    },
    {
      id: "competitor_gap",
      group: "tag",
      groupLabel: "辅助标签",
      label: "差异化超车切入点",
      shortLabel: "超车位",
      type: "choice",
      weight: 0,
      enabled: true,
      instructions: "如果要基于这个主题做更好的中文内容，原视频最明显的留白或最值得补强的短板是哪一项？",
      criteria: {
        missing_pitfalls: "只演示了顺利情况，没讲真实踩坑、边界限制、配额或报错解法。",
        too_surface: "停留在概念介绍或入门演示，缺少贴近实战的完整端到端案例或可直接复制的配置。",
        no_chinese_or_local_case: "完全是英文语境或海外案例，缺少中文实测与本土场景适配。",
        no_cost_or_benchmark: "没算清楚真实成本账，或没和主流替代方案做横向实测对比。",
        already_solid: "极少数情况：已经是中文语境且同时具备完整代码、成本账本和深度避坑。",
        other: "其他情况。",
      },
      choiceLabels: {
        missing_pitfalls: "缺踩坑避雷",
        too_surface: "偏浅可做深",
        no_chinese_or_local_case: "缺中文实测",
        no_cost_or_benchmark: "缺成本横评",
        already_solid: "已很完整",
        other: "其他",
      },
    },
    {
      id: "topic_shelf_life",
      group: "tag",
      groupLabel: "辅助标签",
      label: "内容时效窗口",
      shortLabel: "时效",
      type: "choice",
      weight: 0,
      enabled: true,
      instructions: "这个题材的生命周期属于哪一类？",
      criteria: {
        breaking_48h: "抢 48 小时首发窗口的新发布快讯，过两天就冷了。",
        hot_trend_2w: "未来 1 到 2 周会持续发酵的新工具或热门玩法。",
        evergreen_workflow: "过两个月依然有人搜索、有人收藏的常青工作流或方法论。",
        other: "其他或难以判断。",
      },
      choiceLabels: {
        breaking_48h: "48h快讯",
        hot_trend_2w: "热点追踪",
        evergreen_workflow: "常青工作流",
        other: "常规",
      },
    },
  ];

  const PRESETS = {
    creator_radar: {
      name: "自媒体选题",
      desc: "重实操、避坑洞察与可带走资产，严控软广",
      weights: {
        has_real_hands_on: 18,
        has_non_obvious_insights: 16,
        info_density: 12,
        logic_clarity: 8,
        evidence_rigor: 8,
        has_copyable_asset: 12,
        topic_potential: 12,
        has_hook_metric: 8,
        self_reproducibility: 6,
        domestic_fit: 6,
        visual_audio_craft: 6,
        is_promo_or_clickbait: -22,
        is_filler_or_anxiety: -10,
      },
    },
    deep_learning: {
      name: "硬核学习",
      desc: "聚焦实操深度、信息密度、逻辑清晰与硬证据",
      weights: {
        has_real_hands_on: 22,
        has_non_obvious_insights: 18,
        info_density: 16,
        logic_clarity: 16,
        evidence_rigor: 14,
        has_copyable_asset: 10,
        topic_potential: 0,
        has_hook_metric: 0,
        self_reproducibility: 8,
        domestic_fit: 0,
        visual_audio_craft: 10,
        is_promo_or_clickbait: -25,
        is_filler_or_anxiety: -16,
      },
    },
    general_viewer: {
      name: "日常防踩雷",
      desc: "适合播客、评测与科普，重节奏清晰与观感",
      weights: {
        has_real_hands_on: 8,
        has_non_obvious_insights: 16,
        info_density: 16,
        logic_clarity: 18,
        evidence_rigor: 12,
        has_copyable_asset: 4,
        topic_potential: 10,
        has_hook_metric: 8,
        self_reproducibility: 4,
        domestic_fit: 6,
        visual_audio_craft: 16,
        is_promo_or_clickbait: -24,
        is_filler_or_anxiety: -18,
      },
    },
  };

  const DEFAULT_SETTINGS = {
    apiKey: "",
    presetId: "creator_radar",
    resolution: "low",
    maxMinutes: 38,
    concurrency: 3,
    autoScanVisible: false,
    filterMode: "all", // "all" | "high" | "hide_low"
    dimensions: DEFAULT_DIMENSIONS,
  };

  /**
   * Calibrate long-video noul probability (empirically ~0.09..0.91 on 100K-token videos)
   * into an intuitive [0, 1] normalized score.
   */
  function normalizeNoul(p) {
    if (typeof p !== "number" || Number.isNaN(p)) return 0.5;
    return Math.max(0, Math.min(1, (p - 0.08) / 0.84));
  }

  function buildQuestionsPayload(dimensions) {
    const questions = {};
    for (const dim of dimensions) {
      if (!dim.enabled) continue;
      const q = {
        type: dim.type,
        instructions: dim.instructions,
      };
      if (dim.criteria) {
        q.criteria = dim.criteria;
      }
      questions[dim.id] = q;
    }
    return questions;
  }

  /**
   * Compute weighted 0-100 score, S/A/B/C/D grade, top highlight tags, and per-dimension breakdown.
   * Works instantaneously on cached raw answers whenever user tweaks weights!
   */
  function computeWeightedEvaluation(answers, dimensions) {
    if (!answers || typeof answers !== "object") {
      return null;
    }

    let posWeightSum = 0;
    let posWeightedScore = 0;
    let penaltyDeduction = 0;
    const breakdown = [];
    const choiceTags = [];

    for (const dim of dimensions) {
      if (!dim.enabled) continue;
      const ans = answers[dim.id];
      if (!ans) continue;

      if (dim.type === "choice") {
        const choiceVal = ans.choice || "other";
        const display = (dim.choiceLabels && dim.choiceLabels[choiceVal]) || choiceVal;
        choiceTags.push({
          id: dim.id,
          label: dim.shortLabel || dim.label,
          value: choiceVal,
          display,
          confidence: typeof ans.confidence === "number" ? ans.confidence : 0,
        });
        continue;
      }

      const w = Number(dim.weight) || 0;
      let rawVal = 0;
      let norm = 0;
      let rawDisplay = "";

      if (dim.type === "noul") {
        rawVal = typeof ans.noul === "number" ? ans.noul : 0.5;
        norm = normalizeNoul(rawVal);
        rawDisplay = `${Math.round(rawVal * 100)}%`;
      } else if (dim.type === "score") {
        const maxLvl = Array.isArray(dim.criteria) && dim.criteria.length > 1 ? dim.criteria.length - 1 : 2;
        rawVal = typeof ans.score === "number" ? ans.score : maxLvl / 2;
        norm = Math.max(0, Math.min(1, rawVal / maxLvl));
        rawDisplay = `${rawVal.toFixed(2)}/${maxLvl}`;
      }

      if (w > 0) {
        posWeightSum += w;
        posWeightedScore += w * norm;
      } else if (w < 0) {
        // Deduct up to |w| points (scaled by calibrated probability)
        penaltyDeduction += Math.abs(w) * norm;
      }

      breakdown.push({
        id: dim.id,
        group: dim.group,
        groupLabel: dim.groupLabel,
        label: dim.label,
        shortLabel: dim.shortLabel || dim.label,
        type: dim.type,
        weight: w,
        rawVal,
        norm,
        rawDisplay,
        confidence: typeof ans.confidence === "number" ? ans.confidence : null,
      });
    }

    const base100 = posWeightSum > 0 ? (posWeightedScore / posWeightSum) * 100 : 50;
    const totalScore = Math.max(0, Math.min(100, Math.round(base100 - penaltyDeduction)));

    // Compute per-item point impact for UI transparency
    for (const item of breakdown) {
      if (item.weight > 0 && posWeightSum > 0) {
        item.pointImpact = (item.weight * item.norm / posWeightSum) * 100;
        item.maxImpact = (item.weight / posWeightSum) * 100;
      } else if (item.weight < 0) {
        item.pointImpact = -(Math.abs(item.weight) * item.norm);
        item.maxImpact = -Math.abs(item.weight);
      } else {
        item.pointImpact = 0;
        item.maxImpact = 0;
      }
    }

    let grade = "C";
    let verdict = "一般，偏常规聊天";
    let tierClass = "tier-c";
    if (totalScore >= 83) {
      grade = "S";
      verdict = "强烈推荐 · 必看或主力选题";
      tierClass = "tier-s";
    } else if (totalScore >= 70) {
      grade = "A";
      verdict = "高含金量 · 值得点开";
      tierClass = "tier-a";
    } else if (totalScore >= 56) {
      grade = "B";
      verdict = "备选参考 · 可跳看重点";
      tierClass = "tier-b";
    } else if (totalScore >= 42) {
      grade = "C";
      verdict = "信息偏浅 · 按需快进";
      tierClass = "tier-c";
    } else {
      grade = "D";
      verdict = "建议跳过 · 省下时间";
      tierClass = "tier-d";
    }

    // Pick 2 ultra-concise micro-tags for the thumbnail overlay badge
    const microTags = [];
    const handsOn = answers.has_real_hands_on?.noul;
    const insights = answers.has_non_obvious_insights?.noul;
    const promo = answers.is_promo_or_clickbait?.noul;
    const filler = answers.is_filler_or_anxiety?.noul;
    const gap = choiceTags.find((t) => t.id === "competitor_gap");

    if (typeof promo === "number" && promo >= 0.62) {
      microTags.push({ text: `软广 ${Math.round(promo * 100)}%`, tone: "warn" });
    } else if (typeof filler === "number" && filler >= 0.65) {
      microTags.push({ text: "偏水时长", tone: "warn" });
    } else if (typeof handsOn === "number" && handsOn >= 0.72) {
      microTags.push({ text: `实操 ${Math.round(handsOn * 100)}%`, tone: "good" });
    } else if (typeof handsOn === "number" && handsOn <= 0.30) {
      microTags.push({ text: "纯聊无实操", tone: "muted" });
    }

    if (gap && gap.value !== "other" && gap.value !== "already_solid" && totalScore >= 58) {
      microTags.push({ text: gap.display, tone: "accent" });
    } else if (typeof insights === "number" && insights >= 0.75) {
      microTags.push({ text: `独到 ${Math.round(insights * 100)}%`, tone: "good" });
    } else if (typeof promo === "number" && promo <= 0.20) {
      microTags.push({ text: "无广", tone: "good" });
    }

    return {
      totalScore,
      baseScore: Math.round(base100),
      penaltyDeduction: Math.round(penaltyDeduction),
      grade,
      verdict,
      tierClass,
      microTags: microTags.slice(0, 2),
      choiceTags,
      breakdown,
    };
  }

  function estimateCost(usage) {
    const inputTokens = Number(usage?.total_input_tokens || usage?.total_tokens || 0);
    const costUsd = (inputTokens / 1_000_000) * PRICE_PER_MILLION_INPUT_USD;
    const costCny = costUsd * USD_TO_CNY;
    return { inputTokens, costUsd, costCny };
  }

  function parseDurationSeconds(text) {
    if (!text) return null;
    const cleaned = String(text).trim().toUpperCase();
    if (!cleaned || cleaned.includes("LIVE") || cleaned.includes("直播") || cleaned.includes("首播") || cleaned.includes("PREMIERE")) {
      return -1; // live/premiere
    }
    const match = cleaned.match(/^(\d+:)?(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const parts = cleaned.split(":").map((n) => parseInt(n, 10));
    if (parts.some((n) => Number.isNaN(n))) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return null;
  }

  function mergeSettings(stored) {
    const base = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    if (!stored || typeof stored !== "object") return base;
    const merged = { ...base, ...stored };
    // Ensure new default dimensions are present while preserving user's custom tweaks and custom dimensions
    if (Array.isArray(stored.dimensions) && stored.dimensions.length > 0) {
      const byId = new Map(stored.dimensions.map((d) => [d.id, d]));
      const out = DEFAULT_DIMENSIONS.map((def) => {
        const userDim = byId.get(def.id);
        return userDim ? { ...def, ...userDim } : { ...def };
      });
      for (const userDim of stored.dimensions) {
        if (!DEFAULT_DIMENSIONS.some((d) => d.id === userDim.id)) {
          out.push(userDim);
        }
      }
      merged.dimensions = out;
    }
    return merged;
  }

  root.YTScoutConfig = {
    MODEL_ID,
    DECISIONS_ENDPOINT,
    PRICE_PER_MILLION_INPUT_USD,
    USD_TO_CNY,
    DEFAULT_DIMENSIONS,
    PRESETS,
    DEFAULT_SETTINGS,
    normalizeNoul,
    buildQuestionsPayload,
    computeWeightedEvaluation,
    estimateCost,
    parseDurationSeconds,
    mergeSettings,
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
