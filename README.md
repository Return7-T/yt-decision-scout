# YT Decision Scout — YouTube AI 选片评分雷达

基于 **Google Gemini Decision 1（`gemini-decision-1`）** 的纯前端 Chrome Manifest V3 浏览器插件。**无需下载视频、无需部署后端**，直接在 YouTube 首页瀑布流、订阅流、搜索页和频道页的视频封面左上角叠加 **0–100 加权综合评分**、**S/A/B/C/D 等级** 与 **悬浮多维度拆解卡片**。

平均 10 秒左右完整「看完 + 听完」一条十几分钟的视频，单条成本约人民币 **3–8 分钱**（Google AI Studio 自带免费试跑额度）。

---

## 界面预览

### 1. 瀑布流封面批量打分 + 悬停拆解卡片（自动抑制 YouTube 小窗播放）

![YouTube 瀑布流悬停拆解卡](docs/preview-popover.png)

### 2. 瀑布流多视频横向评分 + 底部控制条

![YouTube 瀑布流多视频评分](docs/preview-waterfall.png)

### 3. 搜索结果页 + 展开全部 13 项加权维度拆解

![YouTube 搜索页 13 维度全展开拆解](docs/preview-search-expanded.png)

### 4. 权重与预设配置弹窗（支持浅色 / 深色自动适配）

<img src="docs/preview-popup.png" alt="配置与权重弹窗" width="380" />

---

## 核心特性

- **零下载、10 秒读完长视频**：通过 MV3 Service Worker 直连 Google `v1beta/decisions` 接口传入公开 YouTube 链接，跳过本地下载与转码，输出端收费 `$0`。
- **16 维度多元评判 + 正负权重自由定制**：
  - **硬核含金量（正向）**：真实实操演示（+18）、独到避坑与反直觉（+16）、信息密度与节奏（+12）、结构与讲解清晰度（+8）、数据与实测严谨度（+8）
  - **选题与复用（正向）**：可直接带走的资产（+12）、选题爆款潜力（+12）、强数字钩子与反差（+8）、个人低门槛复现（+6）、中文受众痛点贴合（+6）
  - **视听质感（正向）**：画面演示与音质体验（+6）
  - **防踩雷扣分（负向）**：软广 / 标题党扣分（-22）、贩卖焦虑 / 水时长扣分（-10）
  - **3 枚辅助决策标签**：目标受众圈层、差异化超车切入点（如 `偏浅可做深` / `缺中文实测` / `缺踩坑避雷`）、内容时效窗口
- **调权重零费用实时重算**：已评视频的 16 题原始概率会缓存在本地浏览器。拖动任意权重滑块，或一键切换 **「自媒体选题 / 硬核学习 / 日常防踩雷」** 三套预设，首页所有分数立刻实时重算，不重复调用 API。
- **支持自定义评判维度**：可在弹窗底部随时新增自定义是非题与正负权重（如「是否含中文字幕」「是否有开源代码」）。
- **不干扰 YouTube 正常浏览**：
  - 角标挂载在缩略图 `<a>` 之外，并带有捕获级悬停守卫，鼠标移到评分上查看拆解详情时 **不会触发 YouTube 小窗预览播放**，点击也不会误跳播放页；
  - 自动适配 YouTube 浅色与深色模式，自动跳过 Shorts、广告、直播流以及超过时长上限（默认 38 分钟）的视频；
  - 默认关闭滚动自动扫描，点击单个封面 **AI 评分** 或右下角 **扫本屏** 按需触发，避免意外消耗额度。

---

## 1 分钟安装使用（Chrome / Edge / Arc / Chromium）

1. **获取代码**
   ```bash
   git clone https://github.com/Return7-T/yt-decision-scout.git
   ```
   或者直接点击本页右上角 **Code → Download ZIP** 并解压到本地文件夹。
2. **加载扩展**
   - 在浏览器地址栏打开 `chrome://extensions/`
   - 开启右上角 **开发者模式（Developer mode）**
   - 点击左上角 **加载已解压的扩展程序（Load unpacked）**，选择解压后的 `yt-decision-scout` 文件夹
3. **配置 API Key**
   - 前往 [Google AI Studio](https://aistudio.google.com/apikey) 免费创建一个 Gemini API Key
   - 点击浏览器右上角 **YT Decision Scout** 插件图标，切到 **接口与扫描**，粘贴 Key 并点 **测试连通性**
4. **开始选片**
   - 打开 [YouTube 首页](https://www.youtube.com/)，点击单个封面左上角 **AI 评分**，或点击右下角浮动控制条 **扫本屏** 即可并发扫描。

---

## 隐私、费用与使用说明

- **本地直连**：你的 API Key 与评分缓存仅保存在本机浏览器的 `chrome.storage.local` 中，所有请求由扩展后台直连 `https://generativelanguage.googleapis.com/v1beta/decisions`，不经过任何第三方中转服务器。
- **费用参考**：Google AI Studio 提供免费试跑额度；付费层级按输入计费 `$0.10 / 1M tokens`、输出 `$0`。使用默认的 `low` 分辨率抽帧时，一条 16 分钟视频约消耗 10 万 tokens，折合人民币约 **7 分钱**。
- **关于 YouTube 链接直传的说明**：截至 2026 年 12 月，Google Decisions API 官方文档 Limitations 中仍标注不支持 YouTube URL，但实测 `v1beta/decisions` 已可直接读取公开 YouTube 视频并正常计费音画 tokens。该能力属于未官宣特性，后续如遇 Google 接口策略调整（如限流或收紧），建议关注后续更新。
- **兼容性**：已适配 YouTube 2026 年新版 `yt-lockup-view-model` / `yt-thumbnail-view-model` 瀑布流 DOM 与严格 Trusted Types CSP（全量纯 DOM API 构造，零 `innerHTML`）。

---

## 项目结构

```text
yt-decision-scout/
├── manifest.json          # Chrome Extension Manifest V3 清单
├── background.js          # MV3 Service Worker：并发队列、重试、缓存与 API 请求
├── content.js             # YouTube 瀑布流卡片挂载、小窗抑制守卫与拆解弹窗
├── content.css            # 自动跟随 YouTube 浅/深色主题的极简界面样式
├── popup.html / .css / .js # 预设切换、权重滑块、自定义维度与 API 配置弹窗
├── shared/config.js       # 16 维度考卷定义、长视频校准与加权评分引擎
├── icons/                 # 扩展图标（16 / 48 / 128px）
└── docs/                  # README 预览截图
```

## License

[MIT License](LICENSE)
