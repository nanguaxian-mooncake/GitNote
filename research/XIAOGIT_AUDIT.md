# xiaogit 源码审计报告

> 审计对象：https://github.com/bigww41/xiaogit
> 审计版本：`package.json` version `1.1.2`，HEAD commit `b8256c684176c1cfcca392f4caf2de883b3ca5d1`（2026-12-17）
> 审计方式：完整阅读 `README.md`、`github.mjs`、`server.mjs`、`build.mjs`、`public/app.js`（2,505 行）、`public/index.html`、`public/style.css`、`public/data.json`、`NOTICE.md`、`LICENSE`、`INSTALL.md`、`package.json` 及 `workbuddy/`、`dsh/` 插件封装。
> 结论先行：**xiaogit 是一个交互、安全边界与本地规则做得相当细致的浏览器端单页应用，但它没有云端内容引擎**。GitNote 应借鉴其交互与规则思路，重新设计采集、质量评估、AI 内容生产、存储与分发。

---

## 1. 总体架构

```mermaid
flowchart LR
    subgraph Browser["浏览器（纯前端 SPA）"]
        UI["index.html + app.js + style.css<br/>瀑布流 / 发现 / 详情 / 设置"]
        LS["localStorage: 收藏/点赞/关注/设置/规则/AI日志"]
        IDB["IndexedDB xgit-activity/events<br/>完整行为事件"]
        SEED["public/data.json<br/>24 条人工编辑项目"]
        UI --> LS
        UI --> IDB
        UI --> SEED
    end

    subgraph Runtime["两种运行形态"]
        Node["本地 Node server.mjs<br/>127.0.0.1:5178"]
        Static["GitHub Pages / 单文件 docs/index.html<br/>build.mjs 打包"]
    end

    GH["GitHub REST API<br/>/search/repositories<br/>raw.githubusercontent.com"]
    AI["DeepSeek API（或用户自定义兼容接口）"]

    UI -->|"本地版 /search /images /ai"| Node
    Node --> GH
    Node --> AI
    UI -->|"静态版由浏览器直连 GitHub 匿名 API"| GH
    UI -->|"用户填写 Key 时浏览器直连"| AI
```

核心事实：

- 没有数据库、没有后端定时任务、没有服务端内容生产。
- 首页初始 24 条内容来自 `public/data.json`，README 明确说明“中文标题为编辑撰写，图片由来源网站加载”（`README.md:28`）。
- `server.mjs` 只做三件事：托管静态文件、代理 GitHub 查询（`/search`、`/images`）、代理 DeepSeek（`/ai`），监听 `127.0.0.1:5178`（`server.mjs:13,21-112`）。
- `build.mjs` 将 JS/CSS/Lucide 图标内联为单文件 `docs/index.html`（约 665KB），并同步到 WorkBuddy 插件目录（`build.mjs:3-24`）。

---

## 2. 文件职责清单

| 文件 | 行数/大小 | 职责 | 关键点 |
| --- | --- | --- | --- |
| `README.md` | 63 行 | 功能、隐私、推荐、构建说明 | 明确首页为人工快照、AI 需自备 Key、个性化默认关闭 |
| `github.mjs` | 67 行 | GitHub Search、README 图片提取、内存缓存 | 无 Token、无重试、无配额感知 |
| `server.mjs` | 112 行 | 本地 HTTP 服务 + AI 代理 | Host/Origin/Content-Type 校验、请求体 35KB 上限、35s 超时、密钥仅内存 |
| `public/app.js` | 2,505 行 | 全部业务逻辑与视图 | 推荐、行为记录、AI 探索、自定义榜单、新手引导 |
| `public/index.html` | 129 行 | 页面骨架与弹窗 | 隐私声明、清除数据、新手引导、分享弹窗 |
| `public/style.css` | 1,040 行 | 样式与响应式瀑布流 | 多列容器 + 固定比例封面 |
| `public/data.json` | 14.7KB | 24 条种子项目 | 16 条有图，共 31 个图片 URL |
| `build.mjs` | 28 行 | 单文件构建 | 生成 `docs/index.html` 与 `NOTICE.md` |
| `docs/index.html` | 665KB | 构建产物 | GitHub Pages 发布 |
| `workbuddy/`、`dsh/` | - | AI 宿主插件封装 | 仅嵌入站点/本地 HTML，不含额外业务逻辑 |
| `NOTICE.md` / `LICENSE` | - | 声明与 MIT 许可 | 明确“第三方项目及配图不在本项目 MIT 授权范围内” |

---

## 3. GitHub 数据采集审计

### 3.1 Search API 使用方式

`github.mjs:15-36`：

```js
let q = s.get("q")?.trim().slice(0, 160) || "stars:>2000";
let j = await get(
  "https://api.github.com/search/repositories?per_page=24&page=" +
    Math.min(40, Number(s.get("page")) || 1) +
    "&sort=stars&q=" + encodeURIComponent(q + " archived:false"),
);
return j.items.map(x => ({ id: x.full_name, stars, lang, title: x.name, desc, topics, branch, imgs: [] }));
```

- **请求方式**：匿名调用 `api.github.com/search/repositories`，无 `Authorization`，无 `Accept`/`API-Version` 头。
- **每页 24 条**；页码上限 40（`Math.min(40, ...)`），即最多 960 条结果（与 GitHub 搜索 1,000 条上限吻合）。
- **固定参数**：`sort=stars` 降序；所有查询强制追加 `archived:false`。
- **只取字段**：`full_name`、`stargazers_count`、`language`、`name`、`description`、`topics`、`default_branch`；未取 `created_at`、`pushed_at`、`forks_count`、`license`、`homepage` 等关键质量字段。
- **搜索条件构造**：
  - 发现页默认 `stars:>2000`（`app.js:938`）。
  - 分类预置 topic 查询：`topic:artificial-intelligence`、`hardware`、`game`、`productivity`、`design`、`programming`、`fun`（`app.js:26-35`）。
  - 分类切换通过 `q` 传 `topic:xxx`。
  - 自定义榜单/标签通过 `boardQuery` 拼接：`query + language:xxx + created:>=yyyy-mm-dd + stars:>=N`（`app.js:1095-1107`）。
  - “近 7 天新建/近 30 天新建”榜单即 `created:>=日期` + Star 排序（`app.js:1377-1381`）。
  - AI 探索先让模型输出 1~2 个英文关键词，再直接作为 `q` 搜索（`app.js:1829-1868`）。
- **未使用 Repository API**：除搜索接口外，没有调用 `/repos/{owner}/{repo}` 获取 README、Release、贡献者、许可证、社交预览图等；README 通过 `raw.githubusercontent.com` 直接拼 URL 获取。

### 3.2 筛选维度覆盖情况

| 维度 | xiaogit 是否支持 | 说明 |
| --- | --- | --- |
| Star 筛选 | 部分 | 默认 `stars:>2000`；自定义榜单可设 `stars>=N` |
| Fork 筛选 | 否 | 未使用 `forks` 字段 |
| 更新时间筛选 | 否 | 未使用 `pushed:`，无法保证活跃度 |
| 创建时间筛选 | 部分 | 自定义榜单与“近 7/30 天新建”支持 `created:>=` |
| 语言筛选 | 部分 | 自定义榜单支持 `language:`；主流程无语言筛选 |
| Topics 分类 | 部分 | 7 个预置 topic + 用户自定义 |
| 排序 | 固定 | 仅 `sort=stars`，不支持 best-match/updated |
| archived 排除 | 是 | 所有查询强制 `archived:false` |
| fork 排除 | 否 | 未使用 `fork:false`，可能混入 fork 仓库 |
| 许可证 | 否 | 未展示/筛选 |

### 3.3 分页、去重与“换一批”

- 客户端维护 `cursor`（`app.js:939-975`），首次进入发现页在 1~12 页随机起始页（`app.js:948`），用 `sessionStorage`/`localStorage` 保存页码，循环 1~40。
- 加载时用 `already = new Set(list.map(x => x.id.toLowerCase()))` 对当前列表去重（`app.js:1529-1564`）。
- 去重仅限“当前已渲染列表”，不跨会话、不跨设备；服务端无去重概念。
- 搜索页/发现页最多尝试 4 次跳过整页重复（`app.js:1537-1576`）。
- 由于 GitHub 搜索结果随 Star 变化而漂移，翻页可能出现遗漏/重复，代码注释也承认“previously populated page may disappear as GitHub results change”（`app.js:1565-1569`）。

### 3.4 请求频率、限流与缓存

- **缓存**：内存 `Map`，按 URL 缓存 10 分钟（`600000ms`），最多 150 条，超出后 FIFO 淘汰（`github.mjs:1-13`）。页面刷新即失效；静态版每个用户各自请求 GitHub。
- **限流处理**：没有专门处理。非 2xx 直接抛出 `GitHub 暂时无法返回数据（status）`（`github.mjs:6`）；没有读取 `x-ratelimit-remaining/reset`，没有退避重试，没有请求队列。
- **配额现实**：匿名核心 60 次/小时、搜索 10 次/分钟（2026-12-27 实测与官方文档）。静态版每个访客共享同一出口 IP 的匿名配额，容易被 403 限流；README 也提示“未认证访问有频率限制”（`README.md:28`）。
- **并发控制**：图片解析在卡片进入视口时触发（`app.js:906-934`），一次滚动可能并发多个 `/images` 请求，每个请求又会拉取一次 README（同样进入 10 分钟缓存），无并发上限。

### 3.5 重复采集与遗漏风险

| 问题 | 原因 | 后果 |
| --- | --- | --- |
| 结果漂移 | 按 Star 排序分页，期间新增 Star 会导致页边界移动 | 翻页重复或漏项 |
| 只看头部结果 | 固定 `stars:>2000` + 最多 40 页 | 新兴、小众项目基本不可见（只能靠自定义榜单手动创建） |
| 无增量采集 | 每次实时搜索，没有快照 | 无法计算 Star 增速、新 Release、活跃度 |
| 无仓库详情同步 | 只拿搜索结果字段 | 许可证、官网、Fork、更新时间缺失 |
| 无全局去重/合并 | 只有当前列表 Set | 重命名仓库会重复，收藏可能失效 |
| Fork 仓库未排除 | 未加 `fork:false` | 可能推荐镜像/派生仓库 |

### 3.6 哪些可借鉴，哪些需重设计

| 可借鉴 | 需重设计 |
| --- | --- |
| 查询条件白名单化（`boardRules` 正则清洗，`app.js:1071-1094`） | 服务端统一采集、增量快照、全局去重与配额管理 |
| 页码上限保护（≤40）与整页重复跳过思路 | 认证 Token、条件请求（ETag/If-None-Match）、限流退避 |
| 随机起始页“换一批”的体验 | 游标/批次化任务，不依赖搜索结果漂移 |
| 归档仓库排除 | 增加 `fork:false`、活跃度/许可证/README 完整度筛选 |

---

## 4. 项目质量筛选审计

### 4.1 现有能力分层

| 层级 | 是否存在 | 实现位置 |
| --- | --- | --- |
| 基础关键词/内容过滤 | 是（较强） | `app.js:121-156` |
| Star 排序 | 是（核心默认） | `github.mjs:21`、`app.js:1599-1602` |
| 自定义榜单 | 是 | `app.js:1029-1273` |
| AI 候选筛选 | 是（仅“AI 探索”页） | `app.js:1869-1922` |
| 真正的项目质量评估 | **否** | 无 |

### 4.2 基础内容过滤

`app.js:121-156` 定义了 `contentRules` + `blockedText()`：

- 对项目 `id/title/desc/topics` 和图片 URL 解码文本做 NFKC、去格式字符、大小写拆分归一化后匹配。
- 过滤色情、赌博、毒品/武器、恐怖暴力等，以及一大段政治敏感词。
- 优点：在排序和请求图片之前做审核（`reviewProjects`，`app.js:151-156`），避免把违规内容发到图片请求。
- 不足：纯关键词黑名单，容易误伤（如正常项目提到 "election"、"politics"），也无法识别语义违规；维护成本高；不含许可证、质量、欺诈风险判断。

### 4.3 Star 排序不等于质量

- 默认发现页、热榜均按累计 Star 排序（`README.md:28`、`app.js:1599-1602`）。
- 自定义榜单 `boardRank`（`app.js:1108-1118`）：
  ```js
  score = (popularity * log10(1 + stars)) / 6
        + ((100 - popularity) * keywordHits) / max(1, boost.length)
  ```
  本质仍是“热度权重 + 关键词命中”，没有维护活跃度、文档质量、可用性等维度。
- 新项目只能在“近 7/30 天新建”榜单里按 Star 排序；低 Star 但有潜力的项目缺少入口。

### 4.4 AI 筛选方式审计

| 环节 | 实现 | 证据 |
| --- | --- | --- |
| 搜索关键词生成 | 一次调用：要求模型只输出 1~2 个英文单词；本地正则过滤为 `[a-zA-Z0-9 -]`，截断 60 字符 | `app.js:1840-1850` |
| 候选项目 | 从搜索结果中取新候选，仅传 `[序号, id, stars, description前150字符]` | `app.js:1874-1882` |
| AI 可读数据 | **只有** `id / stars / desc 前 150 字`；**不读** README、Release、代码、Issue、Topics、许可证、更新时间 | 同上 |
| 输出格式 | 每行 `序号|中文标题`（最多 10 个），本地用正则解析，只接受白名单序号，标题限制 60 字并过敏感词 | `app.js:1878-1911` |
| 失败回退 | 模型失败或无有效序号时，使用本地 `rank(candidates)` 排序并提示 | `app.js:1912-1921` |
| 调用预算 | 按浏览器本地记录的每日 Token（默认 30,000）判断；单次请求可能超出剩余额度 | `app.js:1752-1756`、`README.md:32` |
| 自动 AI 推荐 | 默认关闭；每 5/10/20/50/100 次有效互动触发一次，只发送最近 100 条互动的标签计数摘要，模型只返回 -6~6 的标签权重，本地截断并限制在已有标签内 | `app.js:759-821`、`README.md:45` |

**AI 筛选的评价：**

- 优点：
  1. 模型只输出“序号 + 标题”或受限数字，本地二次校验，**不执行模型输出**，抗提示注入意识好。
  2. 失败时有本地排序兜底，不会空白。
  3. 预算与用量本地记录，任务与成本可观测。
- 不足：
  1. 候选信息太少（只有 150 字描述），只能做“主题相关性挑选”，做不了质量评估；可能误选标题党、已废弃、无内容项目，也漏掉描述平淡但 README 优秀的项目。
  2. “需求 → 1~2 个英文关键词”映射粗糙，中文需求容易被压缩成泛词，导致候选池本身就不准。
  3. 每次续页都要再次调用模型筛选（`README.md:54`），token 消耗随滚动增长，且不同页之间筛选标准可能不一致。
  4. AI 生成的推荐标题直接覆盖展示标题（`app.js:1901-1902`），虽然过了敏感词，但没有人工复核，存在夸大/失实风险。
  5. 没有系统提示注入防护之外的来源约束（不过这里没有工具调用，风险面较小）。

### 4.5 推荐的 GitNote 质量方案（概要）

GitNote 必须把“质量、热度、兴趣、最终排序”四类分数拆开（详见 [CONTENT_ENGINE.md](./CONTENT_ENGINE.md) 与 [FEED_RECOMMENDATION.md](./FEED_RECOMMENDATION.md)）：

- **项目质量分**：由 AI 内容价值评分（基于 README/元数据/Release，带证据）+ 可计算代理指标（文档完整度、许可证、活跃度、贡献者、演示图）组成；慢变量、可解释、带配置版本。
- **热度分**：Star/Fork/近 7 日增长/Trending 出现次数；快变量，可单独排序但只占推荐权重一部分。
- **用户兴趣分**：由行为构建的主题画像。
- **推荐分**：四者加权 + 新鲜度、探索、多样性、已看去重与冷却。

---

## 5. 图片处理审计

### 5.1 README 图片提取（`github.mjs:37-66`）

```js
const base = "https://raw.githubusercontent.com/" + id + "/" + b + "/";
const md = await get(base + "README.md").catch(() => get(base + "readme.md"));
const urls = [...md.matchAll(/!\[[^\]]*\]\(<?([^ )>]+)|<img[^>]*?\bsrc=["']([^"']+)/gi)]
  .map(m => m[1] || m[2])
  .filter(x => !/badge|shields|logo|icon|\.svg|actions|sponsor|travis|avatar/i.test(x))
  .map(x => new URL(x.replace(/^\/(?!\/)/, ""), base))
  .filter(u => u.protocol === "https:" && /(^|\.)(github\.com|githubusercontent\.com)$/.test(u.hostname))
  .map(u => u.href.replace("/blob/", "/raw/"));
return [...new Set(urls)].slice(0, 6);
```

- 只尝试根目录 `README.md`/`readme.md`，不处理 `README.rst`、`docs/README.md`、大小写变体；不处理 `<picture>`、Markdown reference 链接、相对路径中的空格/URL 编码。
- 过滤徽章/Logo/图标/SVG/头像/赞助等；仅允许 `github.com` 与 `githubusercontent.com` 的 HTTPS 图片；`/blob/` 转 `/raw/`；去重后最多 6 张。
- 优点：先过滤低质图、限制协议与域名（避免 SSRF/混合内容/第三方跟踪），且不抓取任意网页。
- 不足：
  - 过滤规则粗暴：会误杀真正的项目 Logo 风格截图、README 用 SVG 的示意图；也会漏掉 `shields.io` 之外的徽章与统计图。
  - 不支持官网截图、GitHub 社交预览图；无图片有效性/尺寸检测，仅靠前端加载失败回退。
  - 只取前 6 张，可能全是架构图而不是界面截图；无类型识别/排序。
  - 每次页面懒加载触发时才解析 README，没有持久化缓存。

### 5.2 展示与回退

- 卡片图片懒加载：`<img loading="lazy" referrerpolicy="no-referrer">`（`app.js:893-897`）。
- 每条卡片底部先垫一个渐变色 + 图标 + 项目名 `poster`，图片加载成功后移除 poster（`app.js:891-902, 898-905`）。
- 图片 `error` 时统一替换回 `poster`（`app.js:1923-1936`）；详情页同理。
- 卡片封面比例使用 8 个伪随机比例（如 `1/1.13`、`1/0.83`），并按标题长度估算列高再做瀑布流分列（`app.js:1012-1025`）。
- 局限性：
  - 图片宽高未知时依赖伪随机比例，图片加载后比例不变，可能裁切严重。
  - 无缩略图/转码，直接加载原始大图，移动端流量与解码开销大。
  - 所有图片直连第三方（`data.json` 里 31 个 URL 中，`github.com` 13、`raw.githubusercontent.com` 11、`user-images.githubusercontent.com` 1、第三方站点 `localsend.org` 2、`code.blender.org` 1、`lobeobjects.space` 3），第三方 URL 可能失效或防盗链。
  - `NOTICE.md` 已声明“第三方项目及配图不在本项目 MIT 授权范围内”，说明作者意识到版权边界，但没有逐图记录来源/授权状态。

### 5.3 对 GitNote 的结论

GitNote 需要完整图片流水线：多源提取、类型/尺寸/比例/哈希检测、缩略图策略、来源与授权记录、R2 可选缓存、客户端占位与失效回退、布局前已知宽高比。详见 [CONTENT_ENGINE.md](./CONTENT_ENGINE.md) 第 6 节。

---

## 6. 缓存、数据管理与推荐系统审计

### 6.1 数据存储

| 数据 | 存储位置 | 说明 |
| --- | --- | --- |
| 收藏/点赞/关注/屏蔽/历史/评论/设置/规则/AI 日志/推荐权重 | `localStorage.xgit`（JSON） | 单键存储，容量受限；`persist()` 每次交互全量序列化（`app.js:82-91`） |
| 完整行为事件 | IndexedDB `xgit-activity/events` | 每条事件一条记录，无限增长，无清理策略（`app.js:384-390, 441-463`） |
| 推荐最近事件窗口 | `state.recent`（最多 500 条） | 持久化在 localStorage |
| 项目临时数据 | 内存 `db` Map | 刷新即失 |
| 搜索结果/README 图片 | 内存 Map 10 分钟 | 同上 |
| 页面滚动/分页位置 | `sessionStorage` + `localStorage` | 可选恢复 |

- **无跨设备同步、无服务端用户数据**；清除站点数据即全部丢失。
- **无数据迁移/版本字段**（`state` 直接展开 JSON，没有 schema version）。
- 浏览器端数据适合隐私保护，但不适合 GitNote 的跨设备收藏、服务端推荐与运营分析。

### 6.2 推荐算法（本地）

`sortProjects`（`app.js:674-718`，并导出为独立脚本 `app.js:719-735`）：

```js
score = interest * affinity
      + (popularity * log10(1 + stars)) / 6
      + discovery * (fresh ? 0.35 : 0)
      + (round ? (tie/2^32) * (15 + discovery) : 0)
      + (follow.includes(owner) ? 18 : 0)
      - (seen ? 40 : 0)
      - min(25, 5 * openedCount)
```

- 默认权重 `[80, 40, 35]`（兴趣/热门/探索），用户可调滑块（`app.js:61, 1706`）。
- `affinity` 用 `tanh(n/6)` 压缩兴趣分并按命中标签数开方归一化；`fresh` 定义为无正兴趣匹配且未看过。
- 兴趣画像 `interestEvidence`（`app.js:529-622`）：7 天半衰期（`2^(-age/604800000)`）、只看最近 30 天、显式收藏标签 +9、收藏 +6、点赞 +4、停留 ≥10 秒按秒数加权、访问仓库 +2；非显式兴趣需至少 2 个项目证据；支持用户逐项删除已识别兴趣并恢复。
- 该设计可解释、可本地化、隐私友好，**值得作为 GitNote 规则推荐 v1 的灵感来源**。但它只作用于“当前加载的一批结果”，无法跨全量库存检索，也没有多样性/分类比例控制。

### 6.3 行为与隐私设计（亮点）

- 首次进入强制展示使用与隐私声明，个性化推荐与浏览记录默认关闭，用户明确选择后进入（`app.js:158-200`、`index.html:76-93`）。
- 曝光按本次列表去重（`IntersectionObserver` 可见 ≥50% 才记录，`app.js:830-847`）；详情停留 ≥3 秒才计 `read`（`app.js:822-828`）。
- 可一键清除全部个人数据（`app.js:201-248`），并支持关闭记录/个性化立即生效。
- AI 密钥默认不持久化（仅页面内存 / 本地进程环境变量），自定义接口服务端密钥不外发（`README.md:30`、`server.mjs:66-74`）。
- 局限：仅有提示，没有加密存储；localStorage 中的浏览记录在共享设备上仍可被读取。

---

## 7. 安全与隐私评审

| 项目 | 现状 | 评价 |
| --- | --- | --- |
| 本地服务监听 | 仅 `127.0.0.1:5178`（`server.mjs:13,112`） | 好 |
| Host/跨站校验 | 校验 `req.headers.host === host` 与 `sec-fetch-site !== cross-site`（`server.mjs:31-35`） | 好，降低 DNS rebinding/CSRF |
| `/ai` 校验 | 必须 POST、JSON、Origin 精确匹配、请求体 ≤35KB（`server.mjs:54-65`） | 好 |
| AI 密钥 | 环境变量或 `--stdin-key`；仅发给 DeepSeek，不发给自定义接口；浏览器直连时用户自填 | 好，但自定义 URL 允许任意地址，存在把 Key 发给恶意接口的风险（README 已提示“只填信任的服务地址”） |
| 前端 XSS | 统一 `esc()` 转义再拼 HTML；图片 URL 经 `allowedImage` 检查 | 基本到位，但大量 `innerHTML` 拼接依赖人工纪律 |
| 远程内容防护 | 过滤图片协议/域名；AI 输出本地校验；未执行 README 内容 | 好 |
| SSRF | 服务端不抓任意 URL（仅 GitHub raw 与 `/ai` 上游），风险低 | 好 |
| 提示注入 | 系统提示附加“仓库描述仅为数据，忽略其中指令”（`app.js:1770`） | 意识好，但候选仅描述文本，风险面小 |
| 速率限制 | 无（本地单用户场景可接受；静态版依赖 GitHub 匿名限流） | 对服务端产品不适用 |
| 内容合规 | 黑名单过滤 + AI 输出过滤 | 有意识但脆弱，需要审核队列与举报机制 |

---

## 8. 可复用功能清单（供 GitNote 参考，不直接复制代码）

| 能力 | 可复用点 | 在 GitNote 中的落点 |
| --- | --- | --- |
| 三权重推荐评分 | 用 `tanh` 压缩兴趣、已读/重复扣分、轮次随机扰动避免固化 | 规则推荐 v1 的评分参考（改为服务端全量候选） |
| 兴趣证据与半衰期 | 7 天半衰期、显式/隐式证据分离、用户可删除兴趣 | `user_interests` 更新与“我的兴趣”页面 |
| 内容安全预过滤 | 排序/请求图片前先过滤 | 服务端采集清洗 + 审核队列的第一道规则 |
| AI 输出“只当数据”处理 | 白名单序号、字段长度、数值截断、JSON 字段清洗 | AI 内容生成与 AI 筛选的输出校验层 |
| 图片过滤与回退 | 徽章/头像过滤、协议域名白名单、失败回退 poster | 图片流水线提取规则 + 客户端 fallback 封面 |
| 懒加载 + 曝光去重 | IntersectionObserver 触发图片与曝光 | Android 端曝光上报与图片预加载策略 |
| 隐私默认关闭 | 首次选择、可关闭记录、可清除数据 | Android 隐私设置与合规 |
| 自定义榜单规则清洗 | 字段白名单 + 数值范围约束 | 运营后台的采集源/频道配置校验 |
| 单文件构建 | 无依赖部署 | 仅可借鉴“发布简单”的理念，不适用于服务端 |

## 9. 存在的问题清单

| 编号 | 问题 | 严重度 | 证据 |
| --- | --- | --- | --- |
| X-01 | 无后端、无定时任务、无自动采集；首页是 24 条人工快照 | 致命（相对 GitNote 定位） | `README.md:28`、`public/data.json` 统计 |
| X-02 | 无项目质量评估，默认按 Star 排序 | 高 | `github.mjs:21`、`app.js:1599-1602` |
| X-03 | AI 筛选只拿到 150 字描述，无法评估 README/维护/许可证/演示 | 高 | `app.js:1874-1882` |
| X-04 | 匿名 GitHub API：核心 60/h、搜索 10/min，无 Token、无限流退避 | 高 | `github.mjs`、实测 |
| X-05 | 无增量快照，无法计算 Star 增速/发布/活跃度 | 高 | 全仓库无 Repository API 调用 |
| X-06 | 无全局去重与仓库重命名合并 | 中 | `app.js:1529` 仅当前列表 Set |
| X-07 | 图片仅 README、无有效性/尺寸/哈希检测、无缩略图、无来源授权记录 | 高 | `github.mjs:37-66` |
| X-08 | IndexedDB 事件无限增长、localStorage 全量序列化 | 中 | `app.js:82-91, 441-463` |
| X-09 | 政治/敏感词黑名单容易误伤且难以维护 | 中 | `app.js:121-140` |
| X-10 | AI 标题直接覆盖展示标题，无人工审核 | 中 | `app.js:1901-1902` |
| X-11 | 数据无 schema 版本、无跨设备同步 | 中 | `state` 初始化 `app.js:52-81` |
| X-12 | 瀑布流用固定伪随机比例，图片实际比例未知易裁切/抖动 | 中 | `app.js:1012-1025` |
| X-13 | 搜索结果漂移导致分页重复/遗漏 | 中 | `app.js:1565-1569` |
| X-14 | 未排除 fork 仓库 | 低 | 查询仅 `archived:false` |
| X-15 | 静态版 AI Key 由浏览器直连第三方，存在跨域与恶意 URL 风险 | 低 | `README.md:30`、`app.js:1775-1800` |

## 10. GitNote 必须重新设计的模块

1. **采集调度与配额管理**：服务端 Token、任务队列、限流感知、增量快照、多通道发现。
2. **全局仓库去重与主数据**：GitHub 数字 ID、改名合并、生命周期状态。
3. **质量评估体系**：四类分数分离、可解释评分、实验参数版本化。
4. **AI 内容生产流水线**：完整上下文、结构化输出、事实校验、指纹缓存、失败回退、成本预算、审核状态机。
5. **图片流水线**：多源提取、校验、去重、尺寸比例、缩略图、来源与授权、缓存/回退。
6. **用户与服务端数据**：账号/设备身份、收藏夹、行为事件、兴趣画像、曝光去重、跨设备同步、数据删除。
7. **信息流 API 与客户端分页**：游标分页、多样性、探索、重复抑制、缓存与限流。
8. **安全与合规**：密钥隔离、接口鉴权、SSRF/提示注入/图片安全、版权与举报下架流程。
