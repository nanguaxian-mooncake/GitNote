# 数据库设计与 API 设计

> 日期：2026-12-27
> 目标数据库：Cloudflare D1（SQLite 兼容）；约束：单库 500MB（免费）、单行 ≤2MB、单 SQL ≤100KB、单查询绑定参数 ≤100、单库单线程、免费每日 5,000,000 行读 / 100,000 行写（2026-12-27 官方文档）。
> 迁移文件：`migrations/0001_init.sql` 起按编号递增，禁止修改已应用迁移；所有时间字段统一为 `INTEGER`（Unix epoch 毫秒，UTC）。
> 说明：D1 是否默认强制外键**待验证 V-05**；本文外键为逻辑约束，关键写入在应用层用事务/批量校验保证一致性。

---

## 1. 数据库表设计

### 1.1 数据域总览

```mermaid
erDiagram
    repositories ||--o{ repository_snapshots : has
    repositories ||--o{ repository_topics : tagged
    topics ||--o{ repository_topics : uses
    repositories ||--o{ project_contents : has
    repositories ||--o{ project_images : has
    repositories ||--o{ quality_scores : scored
    scoring_configs ||--o{ quality_scores : produces
    repositories ||--o{ collection_tasks : targets
    repositories ||--o{ content_generation_tasks : targets
    users ||--o{ auth_sessions : owns
    users ||--o{ user_likes : likes
    users ||--o{ bookmark_collections : creates
    users ||--o{ user_bookmarks : bookmarks
    users ||--o{ user_follows : follows
    users ||--o{ user_interactions : generates
    users ||--o{ user_interests : has
    users ||--o{ feed_impressions : receives
    repositories ||--o{ user_likes : receives
    repositories ||--o{ user_bookmarks : receives
    repositories ||--o{ user_follows : receives
    repositories ||--o{ user_interactions : receives
```

### 1.2 内容域

#### `repositories`（仓库主数据）

- 用途：GitHub 仓库唯一主档；所有内容、图片、评分、交互的外键中心。
- 主键：`id TEXT PRIMARY KEY`（应用生成 ULID）；唯一键 `github_id INTEGER NOT NULL UNIQUE`；`full_name_lower TEXT NOT NULL UNIQUE`。
- 核心字段：`github_id`、`owner_login`、`name`、`full_name`、`html_url`、`description`、`homepage`、`language`、`license_spdx`、`topics_json TEXT`（缓存原始 topics）、`default_branch`、`stars`、`forks`、`watchers`、`open_issues`、`subscribers`、`archived INTEGER`、`is_fork INTEGER`、`is_template INTEGER`、`lifecycle TEXT`（`emerging/active/maintenance/stable/archived/dormant`）、`first_seen_at`、`repo_created_at`、`repo_pushed_at`、`last_synced_at`、`deleted_at`（仓库 404/私有后标记，不物理删除）。
- 索引：`UNIQUE(github_id)`、`UNIQUE(full_name_lower)`、`INDEX(lifecycle, last_synced_at)`、`INDEX(language)`、`INDEX(last_synced_at)`。
- 保留策略：长期保留；`deleted_at` 非空后从推荐移除，仅保留详情快照 180 天。

#### `repository_snapshots`（仓库指标快照）

- 用途：计算增长分、Star 趋势、活跃度。
- 主键：`id INTEGER PRIMARY KEY AUTOINCREMENT`；唯一键 `(repo_id, captured_at)`。
- 核心字段：`repo_id`、`captured_at`、`stars`、`forks`、`watchers`、`open_issues`、`releases_count`、`contributors_count`、`pushed_at`、`latest_release_tag`。
- 索引：`INDEX(repo_id, captured_at DESC)`、`INDEX(captured_at)`。
- 保留策略：日快照保留 30 天；每项目每周快照（周一）保留 12 周；更早数据丢弃（增长分只需 7/30 日与长期趋势）。

#### `project_contents`（AI 中文内容，版本化）

- 用途：存储通过审核的项目图文内容；不保存完整 README 原文（原文只在引擎生成时临时读取或存 R2 对象）。
- 主键：`id TEXT PRIMARY KEY`（ULID）；唯一键 `(repo_id, source_fingerprint)`。
- 核心字段：`repo_id`、`content_version INTEGER`、`source_fingerprint TEXT`、`model_id`、`prompt_version`、`schema_version`、`status TEXT`（`draft/approved/rejected/superseded/failed`）、`title_zh`、`tagline_zh`、`summary_zh`、`features_json`、`highlights_json`、`use_cases_json`、`audience_json`、`tech_stack_json`、`category TEXT`、`topics_json`、`reason_zh`、`value_score INTEGER`、`presentation_score INTEGER`、`confidence REAL`、`evidence_json`、`tokens_in`、`tokens_out`、`cost_micros`、`generated_at`、`reviewed_at`、`review_note`。
- 索引：`UNIQUE(repo_id, source_fingerprint)`、`INDEX(repo_id, status)`、`INDEX(status, generated_at)`、`INDEX(category, status)`。
- 保留策略：每个项目保留最近 3 个版本；`superseded` 超过 90 天删除；`rejected` 保留 180 天。

#### `project_images`（项目图片元数据）

- 用途：图片候选、校验结果、来源与授权记录、封面选择。
- 主键：`id TEXT PRIMARY KEY`；唯一键 `(repo_id, sha256)`（校验后）。
- 核心字段：`repo_id`、`source_url`、`source_page`（readme/homepage/github_og/generated）、`storage_mode TEXT`（`external/r2/generated`）、`storage_key`、`mime`、`bytes`、`width`、`height`、`aspect_ratio REAL`、`sha256`、`phash`、`priority INTEGER`、`is_cover INTEGER`、`status TEXT`（`pending/valid/invalid/rejected`）、`license_snapshot`、`attribution_text`、`last_checked_at`、`consecutive_failures INTEGER`、`created_at`。
- 索引：`INDEX(repo_id, status, priority)`、`INDEX(sha256)`、`INDEX(status, last_checked_at)`、`INDEX(is_cover)`。
- 保留策略：长期保留有效图；`invalid` 保留 90 天；R2 对象随记录删除同步清理（存储成本见后端文档）。

#### `topics`（分类与标签字典）

- 用途：统一分类枚举（17+ 分类）、GitHub Topics、别名、展示名；避免用户/AI 自由文本造成脏分类。
- 主键：`id INTEGER PRIMARY KEY AUTOINCREMENT`；唯一键 `slug TEXT UNIQUE`。
- 核心字段：`slug`、`name_zh`、`kind TEXT`（`category/topic/language`）、`category_id INTEGER NULL`（topic 归属分类）、`aliases_json`、`enabled INTEGER`、`sort_order INTEGER`、`created_at`。
- 索引：`UNIQUE(slug)`、`INDEX(kind, enabled, sort_order)`。
- 保留策略：长期保留；不物理删除（禁用即可）。

#### `repository_topics`（仓库-标签关联）

- 用途：支持按分类/Topics 检索与推荐。
- 主键：复合主键 `(repo_id, topic_id)`。
- 核心字段：`repo_id`、`topic_id`、`source TEXT`（`github/rule/ai/manual`）、`confidence REAL`、`created_at`。
- 索引：`PRIMARY KEY(repo_id, topic_id)`、`INDEX(topic_id, repo_id)`。
- 保留策略：随仓库长期保留；仓库删除/下架时清理。

#### `quality_scores`（质量/热度评分）

- 用途：保存每次评分明细，支持解释、回滚与调参。
- 主键：`id INTEGER PRIMARY KEY AUTOINCREMENT`；查询索引 `(repo_id, computed_at DESC)`；可选唯一 `(repo_id, config_version)` 保留最新（历史另存）。
- 核心字段：`repo_id`、`config_version`、`quality_score REAL`、`popularity_score REAL`、`value_score`、`activity_score`、`community_score`、`completeness_score`、`growth_score`、`presentation_score`（均 REAL）、`inputs_json`、`breakdown_json`、`computed_at`。
- 索引：`INDEX(repo_id, computed_at DESC)`、`INDEX(config_version, quality_score DESC)`、`INDEX(computed_at)`。
- 保留策略：每项目保留最近 10 次评分或 90 天；聚合值写入 `feed_pool`。

#### `scoring_configs`（评分配置版本）

- 用途：权重、阈值、枚举版本。
- 主键：`version INTEGER PRIMARY KEY`（或 `id TEXT` + `version` 唯一）。
- 核心字段：`weights_json`、`thresholds_json`、`formula_notes`、`created_by`、`created_at`、`active INTEGER`。
- 保留策略：永久保留。

#### `discovery_sources`（采集源配置）

- 用途：配置采集通道（类型、查询模板、频率、优先级、启用状态）。
- 主键：`id TEXT PRIMARY KEY`（如 `topic_new_ai`）。
- 核心字段：`source_type`（`TRENDING_PAGE/SEARCH_TOPIC_NEW/SEARCH_TOPIC_TOP/SEARCH_LANGUAGE_ACTIVE/SEARCH_KEYWORD/MANUAL`）、`category_slug`、`query_template`、`params_json`、`interval_minutes`、`priority INTEGER`、`hourly_budget INTEGER`、`enabled INTEGER`、`last_run_at`、`next_run_at`、`consecutive_failures`、`created_at`、`updated_at`。
- 索引：`INDEX(enabled, next_run_at, priority)`。
- 保留策略：长期。

#### `collection_tasks`（采集/处理任务队列）

- 用途：所有内容流水线任务的持久化状态机（详见 [CONTENT_ENGINE.md](./CONTENT_ENGINE.md) 第 6 节）。
- 主键：`id TEXT PRIMARY KEY`（ULID）；唯一键 `idempotency_key TEXT UNIQUE`。
- 核心字段：`task_type`、`target_type`、`target_key`（如 `github_id` 或 `owner/repo`）、`payload_json`、`priority INTEGER`、`status TEXT`（`pending/running/succeeded/failed/dead`）、`attempts INTEGER DEFAULT 0`、`max_attempts INTEGER DEFAULT 5`、`run_after INTEGER`、`lease_until INTEGER`、`last_error TEXT`、`result_json`、`created_at`、`started_at`、`finished_at`、`duration_ms`。
- 索引：`UNIQUE(idempotency_key)`、`INDEX(status, run_after, priority DESC)`、`INDEX(status, lease_until)`、`INDEX(target_key, task_type)`、`INDEX(created_at)`。
- 保留策略：`succeeded` 保留 14 天；`dead` 保留 90 天；`failed` 保留 30 天（每日清理）。

#### `content_generation_tasks`（AI 内容生成任务）

- 用途：AI 生成专用任务与成本/失败审计；与 `collection_tasks` 分离便于独立排队与预算控制。
- 主键：`id TEXT PRIMARY KEY`；唯一键 `(repo_id, source_fingerprint, stage)`。
- 核心字段：`repo_id`、`stage`（`score/content`）、`source_fingerprint`、`status`（`pending/running/succeeded/failed/dead/skipped`）、`priority`、`attempts`、`model_id`、`prompt_version`、`lease_until`、`run_after`、`tokens_in`、`tokens_out`、`cost_micros`、`error_code`、`error_message`、`created_at`、`finished_at`。
- 索引：`UNIQUE(repo_id, source_fingerprint, stage)`、`INDEX(status, run_after, priority DESC)`、`INDEX(repo_id)`。
- 保留策略：保留 180 天；成功任务可按指纹去重。

#### `api_quota_state`（上游 API 配额状态）

- 用途：记录 GitHub 核心/搜索配额。
- 主键：`resource TEXT PRIMARY KEY`（`github_core/github_search/ai_deepseek/github_trending`）。
- 核心字段：`remaining INTEGER`、`limit_value INTEGER`、`reset_at INTEGER`、`blocked_until INTEGER`、`used_today INTEGER`、`day_key TEXT`、`updated_at`。
- 保留策略：常驻（固定几行）。

#### `ai_usage_daily`（AI 用量与预算）

- 用途：按日统计 token、成本、调用次数，执行预算护栏。
- 主键：`(day_key TEXT, provider TEXT, model_id TEXT)` 复合主键。
- 核心字段：`requests`、`tokens_in`、`tokens_out`、`cost_micros`、`failures`、`updated_at`。
- 保留策略：保留 90 天。

#### `feed_pool`（信息流候选池，可选优化表）

- 用途：每日维护预计算“可推荐项目 + 排序基础分 + 分类”，让信息流单次查询只读 ~150 行，降低 D1 行读（免费额度优化）。
- 主键：`repo_id TEXT PRIMARY KEY`（每项目一行最新）。
- 核心字段：`repo_id`、`category_slug`、`quality_score`、`popularity_score`、`lifecycle`、`published_at`、`cover_image_id`、`title_zh`、`tagline_zh`、`lang`、`stars`、`topics_json`、`freshness_bucket INTEGER`、`updated_at`。
- 索引：`INDEX(category_slug, quality_score DESC)`、`INDEX(freshness_bucket, quality_score DESC)`、`INDEX(quality_score DESC)`。
- 保留策略：与 `project_contents` 同步更新；下架项目立即删除。

### 1.3 用户域

#### `users`

- 用途：用户/设备身份主体（第一版匿名设备账号，后续可绑定 GitHub/邮箱）。
- 主键：`id TEXT PRIMARY KEY`（ULID）。
- 核心字段：`auth_provider TEXT`（`anonymous/github/email`）、`provider_subject TEXT NULL`、`display_name`、`avatar_url`、`created_at`、`last_seen_at`、`deletion_requested_at`、`deleted_at`。
- 索引：`UNIQUE(auth_provider, provider_subject)`（匿名时 `provider_subject` 为设备哈希）、`INDEX(deleted_at)`、`INDEX(last_seen_at)`。
- 保留策略：用户可请求删除；软删后 30 天内物理删除所有关联行（合规要求）。

#### `auth_sessions`（登录会话/令牌）

- 用途：Bearer Token 管理、撤销、设备管理。
- 主键：`id TEXT PRIMARY KEY`；唯一索引 `token_hash TEXT UNIQUE`。
- 核心字段：`user_id`、`token_hash`（SHA-256，不存明文）、`device_name`、`app_version`、`created_at`、`last_used_at`、`expires_at`、`revoked_at`。
- 索引：`UNIQUE(token_hash)`、`INDEX(user_id, revoked_at)`、`INDEX(expires_at)`。
- 保留策略：过期/撤销 30 天后删除。

#### `user_likes`

- 主键：复合 `(user_id, repo_id)`；字段 `created_at`。
- 索引：`PRIMARY KEY(user_id, repo_id)`、`INDEX(repo_id, created_at)`、`INDEX(user_id, created_at DESC)`。
- 保留策略：随用户删除；用于兴趣画像与热度信号（不计入公共 Star 排序）。

#### `bookmark_collections`（收藏夹）

- 主键：`id TEXT PRIMARY KEY`；唯一 `(user_id, name)`。
- 核心字段：`user_id`、`name`、`icon`、`sort_order`、`is_default INTEGER`、`created_at`、`updated_at`。
- 索引：`UNIQUE(user_id, name)`、`INDEX(user_id, sort_order)`。
- 保留策略：用户删除时级联清理；默认收藏夹每个用户建立时创建。

#### `user_bookmarks`

- 主键：复合 `(user_id, repo_id, collection_id)`。
- 核心字段：`user_id`、`repo_id`、`collection_id`、`note`、`created_at`。
- 索引：`PRIMARY KEY(user_id, repo_id, collection_id)`、`INDEX(user_id, created_at DESC)`、`INDEX(collection_id, created_at DESC)`、`INDEX(repo_id)`。
- 保留策略：取消收藏物理删除；删除收藏夹时删除其下记录。

#### `user_follows`（关注项目更新）

- 主键：复合 `(user_id, repo_id)`；字段 `created_at`、`notify INTEGER`。
- 索引：`PRIMARY KEY(user_id, repo_id)`、`INDEX(repo_id, created_at)`、`INDEX(user_id, created_at DESC)`。
- 保留策略：随用户删除；关注上限（如 500）在业务层限制。

#### `user_interactions`（行为事件）

- 用途：推荐与统计分析；**免费层控制写入量**：客户端批量上报，服务端只记录高价值事件；单事件一行（便于查询与分析），schema 预留按日聚合表替代方案。
- 主键：`id TEXT PRIMARY KEY`（客户端生成 `client_event_id`，用于幂等；唯一索引）。
- 核心字段：`user_id`、`repo_id NULL`、`event_type TEXT`（`open/read/like/unlike/bookmark/unbookmark/hide/github_click/share/follow/unfollow`）、`dwell_ms INTEGER`、`source_page`、`session_id`、`tags_json`（事件发生时的主题快照，便于历史回放）、`created_at`。
- 索引：`UNIQUE(client_event_id)`、`INDEX(user_id, created_at DESC)`、`INDEX(repo_id, event_type, created_at)`、`INDEX(created_at)`。
- 保留策略：90 天（免费层）；超期聚合删除；删除用户时全部删除。

#### `user_interests`（兴趣画像）

- 主键：复合 `(user_id, topic_key)`；`topic_key` 为 slug 或 `lang:<language>`。
- 核心字段：`user_id`、`topic_key`、`score REAL`、`explicit INTEGER`、`evidence_json`、`ai_adjust REAL`、`removed INTEGER`（用户手动移除）、`updated_at`。
- 索引：`PRIMARY KEY(user_id, topic_key)`、`INDEX(user_id, score DESC)`。
- 保留策略：随用户；仅保留分数 > 0.05 或显式项；长期不活跃自动衰减。

#### `feed_impressions`（曝光去重，聚合存储）

- 用途：推荐去重与冷却；为避免免费 D1 写入爆炸，**按“用户 + 自然日”一行聚合**，`items_json` 最多保留当日最近 500 条曝光摘要（`repo_id/position/shown_at/clicked`）；解决 D1 行写瓶颈。
- 主键：复合 `(user_id, day_key)`。
- 核心字段：`user_id`、`day_key`（`YYYY-MM-DD`）、`items_json`、`updated_at`。
- 索引：`PRIMARY KEY(user_id, day_key)`、`INDEX(updated_at)`。
- 保留策略：14 天（推荐冷却窗口）；用户删除时清理。

#### `content_reports`（内容举报/版权下架请求）

- 主键：`id TEXT PRIMARY KEY`。
- 核心字段：`repo_id NULL`、`image_id NULL`、`reporter_user_id NULL`、`reason TEXT`（`inaccurate/copyright/illegal/other`）、`detail`、`status`（`open/resolved/rejected`）、`created_at`、`resolved_at`。
- 索引：`INDEX(status, created_at)`、`INDEX(repo_id)`。
- 保留策略：2 年（合规留痕）。

---

## 2. 典型查询与索引说明

| 场景 | 查询 | 使用索引 |
| --- | --- | --- |
| 信息流候选 | `SELECT ... FROM feed_pool WHERE category_slug IN (...) ORDER BY quality_score DESC LIMIT 150`（或按 freshness_bucket） | `feed_pool(category_slug, quality_score DESC)` |
| 项目详情 | `SELECT ... FROM repositories WHERE full_name_lower = ? AND deleted_at IS NULL` + 最新内容/图片/评分 | `UNIQUE(full_name_lower)`、`project_contents(repo_id,status)`、`project_images(repo_id,status,priority)` |
| 发布内容分页 | `SELECT ... FROM project_contents WHERE status='approved' AND generated_at < ? ORDER BY generated_at DESC, id DESC LIMIT 20` | 建议增加 `INDEX(status, generated_at DESC, id)` |
| 分类内容 | `... WHERE category = ? AND status='approved' ORDER BY popularity/quality` | 可在 `feed_pool` 上查询 |
| 任务认领 | `SELECT id FROM collection_tasks WHERE status='pending' AND run_after <= ? ORDER BY priority DESC, id LIMIT 1` | `INDEX(status, run_after, priority DESC)` |
| 租约回收 | `UPDATE collection_tasks SET status='pending' WHERE status='running' AND lease_until < ?` | `INDEX(status, lease_until)` |
| 搜索 | FTS5 + 预写中文二元组 token 列（Phase 0 已验证，V-04）；单字/超短查询回退 LIKE（pattern 严格 ≤50 字节）+ category/language 过滤 | FTS 虚表 `search_fts`（见下方 Phase 0 说明） |
| 用户收藏 | `SELECT ... FROM user_bookmarks WHERE user_id=? ORDER BY created_at DESC LIMIT 20` | `user_bookmarks(user_id, created_at DESC)` |
| 动态 | 查 `user_follows` 得到 repo_ids，再查各仓库最近变化（`repository_releases` 或 `repository_events` 表，可在 Phase 4 增加） | 建议后续加 `repository_events(repo_id, created_at)` |

> **搜索索引 Phase 0 实测说明（2026-12-27，V-04）**：本地 D1（workerd SQLite）确认 FTS5 + `bm25()` 可用，但 `unicode61` 对中文子串查询 0 命中、`trigram` 仅 ≥3 字命中且 2 字符 ASCII 不命中。因此搜索方案定为：
> - 应用写入时生成 `search_tokens`：中文按二元组切分（如“笔记应用”→“笔记 记应 应用”）、ASCII 按词切分（小写），空格连接；该列随标题/摘要/标签/仓库名/描述一起写入 FTS5 表（建议 `search_fts(content='', tokenize='unicode61')` 独立内容表，或在 `project_contents` 增加 `search_tokens` 列）。
> - 查询时把用户输入拆成中文二元组 + 英文词做 AND/短语 MATCH；单字（1 个汉字/1 个字母）或 FTS 无结果时，用参数化 LIKE 查 `title_zh/tagline_zh/full_name` 兜底；LIKE 中用户输入需转义 `%/_`，且整个 pattern UTF-8 长度必须 ≤50 字节（中文约 3 字节/字，`%关键词%` 安全上限约 14 个汉字），超出则截断/走 FTS。
> - 搜索索引在内容状态变为 `approved` 或仓库元数据更新时同步维护；删除/下架时同步删除，避免搜出下架项目。

> 建议补充的轻量表（Phase 4 需要时新增迁移，不提前建）：`repository_releases(repo_id, tag, name, published_at, body_excerpt, html_url)` 或 `repository_events(repo_id, event_type, payload_json, created_at)`，用于“动态”页与内容重新生成触发。

---

## 3. API 设计

### 3.1 通用约定

- Base：`https://<worker-domain>/v1`（开发环境 `https://gitnote-api.<sub>.workers.dev/v1`）；后续可绑定自定义域名。
- 编码：UTF-8 JSON；时间字段返回 ISO-8601 UTC 字符串（数据库内部为毫秒时间戳）。
- 响应包络：
  ```json
  // 成功
  { "data": { ... }, "meta": { "request_id": "req_...", "cursor": "...", "has_more": true } }
  // 失败
  { "error": { "code": "RATE_LIMITED", "message": "请求过于频繁，请稍后再试", "retry_after": 30, "request_id": "req_..." } }
  ```
- 版本控制：URL 主版本 `/v1`；向后兼容只做新增字段；破坏性变更升 `/v2`；废弃字段通过 `Sunset`/文档通知至少 2 个客户端版本。
- 认证：`Authorization: Bearer <token>`；除认证、配置、健康检查、公共热门/分类外均需认证。Token 由 `POST /v1/auth/anonymous` 发放（32 字节随机数，服务端只存 SHA-256）。
- 幂等：写操作接受 `Idempotency-Key` 头或 body 内 `client_event_id`；重复提交返回已有结果。
- 限流（建议初始值，服务端可调）：
  - 未认证：`/v1/auth/anonymous` 5 次/分钟/IP；
  - 认证用户：普通读 120 次/分钟；信息流 60 次/分钟；搜索 20 次/分钟；行为上报 30 次/分钟（每次可批量）；
  - 超限返回 `429` + `Retry-After` + `X-RateLimit-*`。
- 缓存头：
  - 公共只读（分类、热门榜、项目详情内容）：`Cache-Control: public, max-age=300` + `ETag`（可 304）；
  - 个性化（信息流、收藏、动态、我的）：`Cache-Control: private, no-store`；
  - 图片：外链由源站控制；R2 对象 `Cache-Control: public, max-age=604800, immutable`。
- 分页：统一 `cursor`（不透明 base64url 字符串）+ `limit`（默认 20，最大 50）；响应 `meta.cursor`、`meta.has_more`。信息流游标包含排序快照与已服务集合的版本号，避免翻页重复。
- 错误码：`INVALID_REQUEST`(400)、`UNAUTHENTICATED`(401)、`FORBIDDEN`(403)、`NOT_FOUND`(404)、`CONFLICT`(409)、`RATE_LIMITED`(429)、`UPSTREAM_LIMITED`(503，上游 GitHub/AI 受限)、`INTERNAL`(500)。
- 请求体上限：64KB（行为批量）；服务端校验 Content-Type 与字段白名单。

### 3.2 接口清单

#### A. 认证与用户

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v1/auth/anonymous` | 匿名注册/登录：body `{device_id, app_version, device_model}` → `{user_id, token, expires_at}`；`device_id` 为客户端生成 UUID，服务端不存明文设备 ID（存哈希） |
| GET | `/v1/me` | 当前用户资料与统计（收藏数、关注数、兴趣数） |
| PATCH | `/v1/me` | 修改显示名/头像（第一版仅显示名） |
| DELETE | `/v1/me` | 请求删除账号与全部数据（硬删除任务 + 立即撤销 Token） |
| GET | `/v1/me/preferences` | 推荐权重、探索比例、主题、隐私开关、已选兴趣标签 |
| PUT | `/v1/me/preferences` | 更新偏好（`weights: {interest,popularity,discovery}`, `onboarding_topics`, `theme`, `glass_enabled`, `personalized`, `analytics_enabled`） |
| GET | `/v1/me/interests` | 兴趣画像列表（含来源说明，参考 xiaogit 的可解释设计） |
| DELETE | `/v1/me/interests/{topic_key}` | 手动移除某兴趣（软移除 `removed=1`） |

#### B. 信息流与发现

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/feed` | 推荐信息流。参数：`cursor`、`limit`、`channel=recommend|hot|new`、`category`、`language`。需认证（匿名 token 即可）；返回卡片列表（见 3.3） |
| GET | `/v1/repos/trending` | 热门榜。参数：`window=24h|7d|30d`、`category`、`language`、`cursor`、`limit` |
| GET | `/v1/repos/new` | 新兴/新收录项目。参数：`category`、`language`、`cursor`、`limit` |
| GET | `/v1/categories` | 分类列表（含项目数量、封面示例）；公开缓存 |
| GET | `/v1/topics` | Topics 列表，参数 `category`、`q`、`limit` |
| GET | `/v1/search` | 搜索：`q`（≤100 字符）、`category`、`language`、`min_stars`、`max_stars`、`created_days`、`sort=relevance|stars|updated`、`cursor`、`limit` |
| GET | `/v1/config` | 客户端配置（功能开关、默认权重、最低版本、封面样式）；公开缓存 |

#### C. 项目详情

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/repos/{owner}/{repo}` | 详情：中文内容、元数据、许可证、链接、图片、Release 摘要、评分解释、是否收藏/关注（传 token） |
| GET | `/v1/repos/{owner}/{repo}/readme` | README 中文摘要 + 原文摘要（截断，安全渲染；不含 HTML 脚本） |
| GET | `/v1/repos/{owner}/{repo}/releases` | Release 列表（最近 10 条，来自采集缓存） |
| GET | `/v1/repos/{owner}/{repo}/similar` | 相似项目（同分类/Topics/语言，排除自身，返回 6~10 个卡片） |
| GET | `/v1/repos/{owner}/{repo}/stats` | Star 趋势快照（周粒度，最多 12 周），用于详情页折线图 |

#### D. 收藏、点赞、关注与动态

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/bookmark-collections` | 收藏夹列表（含数量） |
| POST | `/v1/bookmark-collections` | 创建收藏夹 `{name}` |
| PATCH | `/v1/bookmark-collections/{id}` | 重命名/排序 |
| DELETE | `/v1/bookmark-collections/{id}` | 删除收藏夹（其内收藏一并移除；默认收藏夹不可删） |
| GET | `/v1/bookmarks` | 收藏列表，参数 `collection_id`、`cursor`、`limit`、`sort=created|stars` |
| PUT | `/v1/bookmarks/{repo_id}` | 收藏/移动到收藏夹 `{collection_ids: [...]}`（幂等） |
| DELETE | `/v1/bookmarks/{repo_id}` | 取消收藏，参数 `collection_id`（不传则全部移除） |
| PUT | `/v1/repos/{repo_id}/like` | 点赞（幂等） |
| DELETE | `/v1/repos/{repo_id}/like` | 取消点赞 |
| PUT | `/v1/follows/{repo_id}` | 关注项目更新 |
| DELETE | `/v1/follows/{repo_id}` | 取消关注 |
| GET | `/v1/follows` | 已关注项目列表 |
| GET | `/v1/activity` | 动态：已关注项目的新 Release/重要变化，参数 `cursor`、`limit` |

#### E. 行为与曝光（推荐反馈）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v1/interactions` | 批量上报行为：`{events: [{client_event_id, type, repo_id, dwell_ms?, source_page?, session_id?, ts}]}`，单次 ≤50 条；服务端幂等去重并更新兴趣 |
| POST | `/v1/feed/impressions` | 上报信息流会话曝光：`{session_id, items: [{repo_id, position, rank_reason, shown_at}]}`，单次 ≤50 条；服务端按用户/日聚合写入 `feed_impressions` |
| POST | `/v1/reports` | 举报内容/图片：`{repo_id?, image_id?, reason, detail}` |

### 3.3 信息流响应示例

```json
{
  "data": {
    "items": [
      {
        "repo_id": "01J...",
        "full_name": "localsend/localsend",
        "title_zh": "手机和电脑互传文件，跨系统也能秒传",
        "tagline_zh": "开源跨平台 AirDrop 替代品",
        "category": "效率工具",
        "language": "Dart",
        "stars": 103873,
        "forks": 5120,
        "topics": ["file-sharing", "flutter", "dart"],
        "cover": {
          "image_id": "img_...",
          "url": "https://raw.githubusercontent.com/.../screenshot-pc.webp",
          "width": 1280,
          "height": 720,
          "aspect_ratio": 1.777,
          "blur_hash": "L6Pj0^...",
          "storage_mode": "external"
        },
        "images_count": 2,
        "license_spdx": "MIT",
        "repo_pushed_at": "2026-12-20T08:00:00Z",
        "rank_reason": ["quality_high", "interest:file-sharing", "fresh"]
      }
    ]
  },
  "meta": {
    "cursor": "eyJ2IjoxLCJzZXJ2ZWRfYXQiOjE3OTg...",
    "has_more": true,
    "request_id": "req_01J..."
  }
}
```

**字段约束**：卡片只返回渲染必需字段（控制单次响应 < 30KB）；`cover` 必填（无图时为 `generated` 封面 URL 或客户端本地生成标识）；`rank_reason` 用于调试与可解释推荐（也可只在设置中显示）。

### 3.4 其他关键响应示例

**项目详情**（节选）：

```json
{
  "data": {
    "repo_id": "01J...",
    "full_name": "localsend/localsend",
    "html_url": "https://github.com/localsend/localsend",
    "owner": { "login": "localsend", "avatar_url": "..." },
    "license": { "spdx_id": "MIT", "name": "MIT License" },
    "stats": { "stars": 103873, "forks": 5120, "language": "Dart", "open_issues": 300, "pushed_at": "...", "created_at": "..." },
    "lifecycle": "active",
    "content": {
      "title_zh": "...",
      "tagline_zh": "...",
      "summary_zh": "...",
      "features": [{"name": "...", "detail": "..."}],
      "highlights": ["..."],
      "use_cases": ["..."],
      "audience": ["..."],
      "tech_stack": ["Dart", "Flutter"],
      "category": "效率工具",
      "topics": ["file-sharing"],
      "reason_zh": "...",
      "generated_at": "...",
      "model_id": "deepseek-flash",
      "prompt_version": "v1"
    },
    "images": [
      { "image_id": "...", "url": "...", "width": 1280, "height": 720, "type": "screenshot", "source": "readme", "attribution": "图片来源：项目 README" }
    ],
    "releases": [
      { "tag": "v1.15.0", "name": "...", "published_at": "...", "html_url": "..." }
    ],
    "links": {
      "github": "https://github.com/localsend/localsend",
      "homepage": "https://localsend.org",
      "license": "https://github.com/localsend/localsend/blob/main/LICENSE"
    },
    "viewer": { "liked": false, "bookmarked": false, "followed": false, "bookmark_collection_ids": [] },
    "similar": [ "..." ]
  }
}
```

**行为上报**：

```json
POST /v1/interactions
{
  "events": [
    { "client_event_id": "01J...", "type": "open", "repo_id": "01J...", "source_page": "home", "session_id": "s_...", "ts": 1798380000000 },
    { "client_event_id": "01J...", "type": "read", "repo_id": "01J...", "dwell_ms": 12500, "session_id": "s_...", "ts": 1798380012500 },
    { "client_event_id": "01J...", "type": "bookmark", "repo_id": "01J...", "session_id": "s_...", "ts": 1798380015000 }
  ]
}
→ 200 { "data": { "accepted": 3, "duplicates": 0 } }
```

### 3.5 内部接口（不经公网 `/v1`）

仅 `gi-engine` / 受信任运行器可调用，使用 HMAC 签名 + 时间戳防重放（或随机 Bearer Secret）：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/internal/tasks/claim` | 认领到期任务（返回任务 + lease） |
| POST | `/internal/tasks/complete` | 写回结果/失败 |
| POST | `/internal/tasks/enqueue` | 手动/批量入队（种子导入） |
| POST | `/internal/content/review` | 通过/拒绝/下架内容 |
| GET | `/internal/metrics/daily` | 每日指标摘要 |

### 3.6 客户端缓存与离线策略

- 分类/Topics/热门榜/详情：HTTP 缓存 + 客户端 Room 缓存（详情 1 小时内直接用本地）；信息流不缓存响应体但缓存已加载卡片到 Room（离线可看已缓存内容，标注“离线”）。
- 信息流分页游标：客户端保存当前会话游标，下拉刷新时丢弃旧游标重新请求；同一会话内客户端用 `repo_id` Set 兜底去重。
- 图片：Coil 磁盘缓存 100~200MB 上限；外链失效时显示本地生成的确定性封面（与服务端 `generated` 封面样式一致）。
