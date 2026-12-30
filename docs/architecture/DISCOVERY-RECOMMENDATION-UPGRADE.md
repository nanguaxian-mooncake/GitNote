# 动态发现与首页推荐升级（2026-12-29）

> **架构调整提示（2026-12-29）**：文中涉及官方 AI（Workers AI / SiliconFlow / DeepSeek / 用户服务端 Key / AI Gateway / AI 翻译路由）的描述均为历史记录，已被规则提取 + 客户端 BYOK 架构替代。当前后端不再绑定任何官方 AI 服务；README 只返回原生中文或原文；Android AI 配置仅保存在本机；内容生成使用 `rules-v1` 规则引擎。

本文记录 GitNote 动态项目发现系统、候选池生命周期、分层质量评估、多路召回推荐与首页动态模块升级的架构、接口、运维与已知边界。

## 1. 数据流

```text
GitHub 多源发现（Search / Topics / Trending / Public Events / Similar）
  → 元数据规则过滤 + repositories 去重（GitHub ID / full_name_lower）
  → repository_discovery_sources 记录来源与首次/最近发现
  → discovery_runs + discovery_sources / github_topics 记录调度、产出、失败与游标
  → FETCH_REPO 详情/README/发布/贡献者/图片 + 分层质量评估
  → candidate_status 生命周期（pending_eval → qualified / not_recommended / recommended / recheck / archived）
  → AI_GENERATE（AI 不可用时模板回退，不作为进入候选池前置条件）
  → feed_pool + feed_exposures + 用户行为信号
  → /v1/feed/home：多路召回 + 个性化排序 + 曝光/已消费/隐藏控制 + 领域多样性 + 动态专题
```

首页请求只读取 D1 中已发布内容与行为信号，**不会**触发 GitHub 扫描或批量 AI；扫描和内容处理全部由 Engine Cron / 后台任务异步完成。

## 2. 发现通道与模块化架构

`backend/packages/adapters/src/discovery/` 下每个来源是独立 handler，通过 `registry.ts` 按 `source_type` 注册：

| 类型 | Handler | 说明 |
| --- | --- | --- |
| `SEARCH_TOPIC_NEW` / `SEARCH_TOPIC_TOP` / `SEARCH_LANGUAGE_ACTIVE` / `SEARCH_KEYWORD` / `SEARCH_GROWTH` | `search.ts` | GitHub Search API，多语言、多 topic、创建/更新时间窗口、star 下限与排序；包含增长窗口 `created:>=90d pushed:>=7d stars:>=30` |
| `TOPIC_SCAN` | `topics.ts` | `github_topics` 表中的 topic 扫描队列，分页游标、动态发现新 topic（每轮最多 2 个）、动态间隔与失败退避 |
| `TRENDING_PAGE` | `trending.ts` | 仅作为辅助发现通道，解析 Trending HTML 后进入 FETCH_REPO，不等同于质量榜 |
| `PUBLIC_EVENTS` | `events.ts` | GitHub `/events` 辅助通道，按页轮转、跳过保留 owner、按天幂等入队；覆盖范围与延迟受 GitHub 限制，不作为全站实时流 |
| `SIMILAR_REPO` | `similar.ts` | 基于同 topic / 语言搜索 + 同作者仓库扩展；14 天冷却、每日最多 12 次扩展、每轮最多入队 10 个 |

`backend/packages/domain/src/config.ts` 中 `buildDiscoverySourceSeeds()` 生成 77 个发现源，`buildTopicScanSeeds()` 生成 60+ 待扫描 topic。生产环境 2 分钟 tick 负责在预算内调度到期源与 topic（`DISCOVERY_SOURCES_PER_TICK=2`、`DISCOVERY_TOPICS_PER_TICK=2`），6 小时 Cron 汇总调度并处理队列；首次部署后若发现新种子源缺失会自动 `ensureEngineSeed`。

每个来源独立记录：`enabled`、`interval_minutes`、`priority`、`hourly_budget`、`last_run_at`、`next_run_at`、`consecutive_failures`、`total_runs`、`total_discovered`、`total_new_repos`、`avg_yield`、`last_error`；topic 另记 `cursor_page`、`max_pages`、`last_scanned_at`、`next_scan_at`、`scanned_count`、`discovered_count`、`new_repo_count`。

调度保护：
- 单源每小时任务数不超过 `hourly_budget`；
- 每次调度固定 `next_run_at` 并基于 `DISCOVER` 幂等键防重；
- 队列背压：全局 pending/running 任务 ≥60 时自动发现调度暂停（手动触发不受限）；`FETCH_REPO`/`AI_GENERATE` 排队 ≥80 时单次扫描最多入队 4 个评估、≥40 时最多 8 个，其余候选仍写入候选池与来源记录，由 `schedulePendingEvaluations`（6 小时/每日维护，每批 10 个）分批回收评估，避免一次扫描打爆 GitHub Core 与 AI 配额；
- 页面游标按 `total_runs % max_pages` 轮转，避免重复扫描同一页；
- 成功高产（新仓库率 ≥25%）间隔 ×0.75，零产出 ×1.5；失败时按 `1 + failures*0.75` 最多 ×6 增长间隔；
- Search 配额不足或 GitHub 429/403 限流时只重试有界次数（`max_attempts`），401/403 非重试错误进入 dead letter，不做无限重试。

## 3. 候选池与生命周期

`repositories` 新增：`candidate_status`、`evaluated_at`、`eval_version`、`eval_score`、`eval_verdict`、`eval_json`、`next_eval_at`、`discovery_count`、`last_discovered_at`、`last_expanded_at`。

状态流转（`storage.setCandidateEvaluation`）：
- `discovered` / `pending_eval`：搜索或事件发现、尚未完成详情评估；
- `qualified`：质量评估通过、内容处理中；
- `recommended`：已进入推荐池 `feed_pool`；
- `not_recommended`：评估未通过，记录 `next_eval_at`（默认 14 天后再评估；人工驳回 7 天）；
- `recheck`：到期被重新评估调度器选中；
- `archived`：上游归档/删除/下架。

项目变化（`repo_pushed_at > evaluated_at`）会重新入队评估；旧驳回项目可由 `scheduleCandidateReevaluations` 在到期后重新评估进入推荐池。候选池无固定数量截断，依靠生命周期、`next_eval_at`、清理任务与分页查询控制规模。

## 4. 分层质量评估

- **Layer 1 元数据规则**（`engine-core/src/quality.ts#assessCandidateMetadata`）：基础过滤（归档/复刻/模板/blocklist/非项目）、描述/topic/license/homepage/更新活跃/低 star 信号。禁止仅凭低 star 淘汰新项目；只有无描述无 topic 且 star<30 的极低信号才拒绝。
- **Layer 2 详情评估**（`quality.ts#assessRepoQuality`，`rules-v2`）：8 个维度加权：
  - usefulness 0.20（AI 价值分可用时采用，否则 README/描述/topic 启发式）
  - docs 0.18（README 完整性）
  - activity 0.16
  - maintenance 0.12（更新时间/近 1 年发布/贡献者，人工维护分）
  - community 0.10
  - growth 0.12（近期 Star 增长；无 7 日快照的新项目按年龄归一化速度）
  - freshness 0.05
  - presentation 0.07（图片/演示/主页 + AI 展示分）
  - 标记：`archived/fork/template/low_stars/new_project/no_description/thin_docs/has_media/has_run_instructions/has_license/has_demo_or_site/indie_project/dormant`；输出 `lowQuality`、`hiddenGem`、`dormant`、`verdict`、`eligibility`。
  - `recommend/publish` 需综合分 ≥55 且文档、实用性、活跃度和描述/README 达标；新项目满足探索门槛可为 `explore/emerging`；低质/归档/休眠拒绝。
- **Layer 3 AI**（可选）：中文标题/简介/功能/场景/技术亮点/适合人群/标签。AI 不可用、熔断或配额耗尽时使用确定性 `template-v1` 回退或草稿，不阻塞候选池评估；AI 输出不编造功能，校验失败进入模板回退/人工审核。

## 5. 推荐与首页

`backend/packages/adapters/src/recommendation.ts`：
- 信号：`user_preferences`（onboarding 兴趣、权重、personalized 开关）、`user_interests`（用户行为累计，[-2,2]）、`user_interactions`（最近 120 天 open/read/bookmark/like/follow/hide 等，45 天衰减）、`user_likes/bookmarks/follows`、`feed_exposures`（14 天曝光次数与最近时间）。
- 召回：候选池 ≤800 时一次取回；>800 时按质量、增长、最新、热度、新兴、低 star 宝藏、兴趣分类多路召回后合并。
- 排序：`rules_v2`，基于归一化权重（兴趣/热度/发现）的模式打分；`for_you/trending/emerging/hidden_gem/explore/continuation`；曝光惩罚（次数×7 上限 24 + 24h/72h/168h 最近惩罚），已消费（收藏/点赞/关注）降权/排除，隐藏排除；6 小时时间桶确定性抖动，避免每次刷新全量乱序。
- 多样性：单分类/单作者上限、相邻分类不重复、探索模式给兴趣外分类加分。
- 首页模块（`/v1/feed/home`）：
  - `for_you`（grid，至少 3 条）
  - `trending`（compact，至少 3 条，过滤增长≥20 或 7 日星增>0）
  - `just_discovered`（featured，至少 2 条，新兴生命周期/创建≤90 天/首次发布≤21 天）
  - `hidden_gems`（grid，至少 2 条，stars≤1000 且质量≥52）
  - `explore`（grid，至少 2 条）
  - 动态专题 `collections`（最多 3 个，每个至少 4 条）：`weekly_picks`、`rising_tools`、`indie_projects`、`selfhosted_picks`、`productivity_picks`
  - 不满足条数的模块/专题直接隐藏；模块与专题全局去重；剩余候选通过游标分页继续返回，游标携带 6 小时桶与已展示 ID 排除集合。
- 曝光与隐藏：`feed_exposures` 14 天内按次数与最近时间惩罚，不做永久隐藏；隐藏项目持续排除，收藏/点赞/关注进入已消费集合不在新模块重复出现；隐藏某个项目不会封禁整个分类。
- 冷启动（无兴趣/行为）按目录质量/热度排序；`/v1/feed` 在有用户信号时复用个性化排序，但保持冷启动原排序兼容既有测试。

## 6. GitHub 配额与控制

- `github_api_usage_daily(day_key, resource, bucket)` 记录请求与错误（bucket 区分 `engine` 等调用方）；`discovery_runs.api_calls` 记录单次来源消耗；`api_quota_state` 保存剩余额度/重置时间/限流截止。
- `GitHubClient` 新增条件请求：`/repos/{owner}/{repo}` 详情支持 ETag 缓存（`github_etag_cache`，默认 TTL 5 分钟）与 `If-None-Match`，304 复用缓存 body，仍计入 `requestCount` 与 usage。
- Search 与 Core 配额分开检查，配额不足直接抛出可重试的配额保护错误且不发起请求；`errors.ts` 统一 `PipelineError`；GitHub 错误映射保留 `retryAfter` 供任务退避。
- 生产 token 仅作为 Worker Secret 存在；免费额度可能变化，相关阈值/保留量在 `quota.ts` 中集中维护。

## 7. 接口

- `GET /v1/feed/home?category=&language=&cursor=&limit=`：需用户鉴权；返回 `{ data: { modules, collections, items, cursor, has_more, personalization, generated_at, algorithms }, meta: { cursor, has_more } }`；`Cache-Control: private, no-store`。
- `GET /v1/feed`：仍兼容，带用户 ID 时个性化排序。
- `POST /v1/interactions`：落库行为并同步 `user_interests`。
- `POST /v1/feed/impressions`：落库曝光并写入 `feed_exposures`（用于频控与指标）。
- 内部接口（仅 `ENGINE_SECRET` Bearer）：
  - `GET /internal/discovery/status`：各来源/topic 状态、最近运行、候选状态计数、待评估数、推荐池数量、今日 API 用量、配额；
  - `POST /internal/discovery/run`：body `{ "source_id": "..." }` 或 `{ "topic": "..." }` 手动启用/重置并触发单个来源或 topic；
  - `GET /internal/recommendation/metrics?day=YYYY-MM-DD`：发现运行/新项目/评估通过率/来源排行；推荐曝光/独立曝光/重复曝光率/CTR/收藏率/点赞率/隐藏率/新项目曝光占比/分类占比。

## 8. 数据库迁移（0007）

- 非破坏性：`ALTER TABLE` 增加候选池字段与 feed_pool 增长字段；新建 `repository_discovery_sources`、`discovery_runs`、`github_topics`、`feed_exposures`、`github_api_usage_daily`、`github_etag_cache`；重建 `discovery_sources` 扩展 `source_type` CHECK 约束并复制旧行；按现有归档/推荐池/审核状态回填 `candidate_status`。不清空、不删除既有业务数据。
- 回滚：迁移前 `wrangler d1 export` 备份；如需回滚代码，旧代码不读取新表/新列，D1 新列可保留；恢复备份脚本见 `API-ENTRY-ARCHITECTURE.md`。

## 9. Android 首页

`FeedViewModel` 在「推荐」渠道调用 `GET /v1/feed/home`，按模块渲染：
- 模块标题/副标题；
- `compact` 使用 `RepoRow` 紧凑列表；
- `featured` 前两条使用整行宽卡片，其余双列瀑布流；
- `grid` 双列瀑布流；
- `collections` 使用横向 `LazyRow` 卡片；
- 剩余 `items` 作为「继续发现」双列卡片，游标触底加载，追加时按 repoId 去重；
- 支持隐藏卡片、曝光上报（900ms 去抖）、弱网缓存回退与离线提示；「热门/新兴」保持原接口与排序。

## 10. 已知限制

- Public Events 只覆盖 GitHub 公共事件流的有界窗口，有延迟且非全站实时；Trending HTML 解析依赖页面结构。
- GitHub 免费配额会变化；当前生产 token 配额下调度按每 tick 有限来源/主题执行，新仓库进入首页需要经过 FETCH_REPO、质量评估与内容处理，存在数分钟到数小时延迟。
- AI 内容生成在免费额度耗尽/熔断时回退模板；模板内容可发布但质量分与 AI 生成内容不同。
- 首页模块条数门槛会导致小库存时模块减少（按设计隐藏空模块），此时通过游标继续返回候选。
- Android 首页仅完成编译与现有单元测试；本机未连接真机/模拟器做新首页 UI 交互回归，需安装到真机验证。
