# 后端架构与免费方案评估

> 日期：2026-12-27
> 所有额度以当日官方文档为准；查询来源见 [README.md](./README.md) 第三节。
> 目标：**优先完全免费**，同时不采用不稳定、难维护或存在严重安全问题的方案；架构必须可迁移（未来可换数据库、对象存储或迁到 VPS）。
> **Phase 0 实测更新（2026-12-27）**：本地 wrangler 4.177.0 + 本地 D1 已验证 FTS5 / 外键 / RETURNING / 任务认领 / LIKE 50 字节限制（见 [PHASE0_VALIDATION.md](./PHASE0_VALIDATION.md) §4.1~4.2）；线上免费 Worker 10ms CPU 实测（V-01）、Cron 请求计数（V-02）、R2 开通（V-03）因缺少 Cloudflare 凭据仍为 **待验证**，运行器选择与 R2 方案暂不改动。

---

## 1. 需求与约束

| 需求 | 特征 | 对架构的影响 |
| --- | --- | --- |
| 内容 API（信息流/详情/搜索/收藏/行为） | 读多写少、可缓存、需分页与个性化 | 适合边缘 Worker + 边缘缓存；数据库查询需索引与行数控制 |
| 自动采集与 AI 内容生产 | 定时、突发网络 I/O、CPU 中等（JSON/文本处理、图片处理） | **不适合塞进免费 Worker 10ms CPU 的单次调用**，需任务队列 + 小批次或外部免费运行器 |
| 图片存储/分发 | 流量随用户增长、需缩略图 | 默认外链；R2 可选（免费 10GB，需开通订阅） |
| 用户与行为数据 | 写入量随 DAU 增长 | 免费 D1 每日 10 万行写是硬约束，需要聚合与保留策略 |
| 成本 | 第一版尽量 $0 | Cloudflare 免费层 + GitHub Actions 公开仓库免费 runner + 极低 AI 费用 |

## 2. 免费后端方案对比

### 2.1 对比矩阵

| 维度 | Cloudflare Workers + D1 + R2 + Cron | Supabase（Free） | Firebase（Spark） | GitHub Actions（公开仓库）+ Cloudflare | 传统 VPS / 自托管 |
| --- | --- | --- | --- | --- | --- |
| 免费额度 | Workers 10 万请求/天、10ms CPU；D1 10 库/500MB/库/5GB 总、500 万行读/天、10 万行写/天；R2 10GB + 100 万 A/1000 万 B；Cron 5 个/账户 | 2 活跃项目；500MB/库；1GB 文件；5GB egress；Edge Functions 50 万次/月（CPU 2s/wall 150s） | Firestore 5 万读/2 万写/2 万删/天、1GiB 存储；无支付方式即可用 Spark；Cloud Storage 政策 2026 有变化（待验证） | Actions 公开仓库标准 runner 免费（6 小时/任务上限、cron 最小 5 分钟、整点延迟、60 天无活动禁用）；搭配 Cloudflare 承担 API/DB | 需付费（约 $5~20/月）或依赖免费试用；需自行运维、备份、安全 |
| 稳定性 | 高（全球边缘；但免费层突发超限会报错 1027/1102） | 中：**免费项目 1 周无活动自动暂停**；无自动备份 | 中：Firestore/Storage 每日配额；Cloud Functions/定时函数需 Blaze（付费） | 中高：Actions 调度可能延迟/丢弃；适合批量任务，不适合低延迟 API | 取决于运维 |
| 数据持久化/备份 | D1 Time Travel 7 天（免费）；可 `d1 export` 定期导出到 R2/Git | 免费无自动备份；数据库可 pg_dump | 免费无托管备份（需自行导出） | 可把导出文件提交/存 R2 | 需自建备份 |
| 定时任务 | Cron Triggers（5 个/账户，最小 1 分钟；wall 15 分钟；免费 CPU 10ms） | pg_cron / Scheduled Edge Functions（免费可用性待验证；项目暂停是风险） | **Spark 不支持 Cloud Functions 定时任务**（需 Blaze） | `schedule`（最小 5 分钟、可能延迟、60 天无活动禁用） | 可任意 crontab/systemd timer |
| AI 集成 | Workers AI 免费 10,000 Neurons/天；或 Worker 调外部 AI（DeepSeek/Gemini） | Edge Function 调外部 AI（同网络限制） | 需 Blaze 才能部署函数调用 AI | Actions 里自由调用任意 AI，密钥放 Actions Secrets | 自由 |
| 图片存储 | R2 10GB、出站免费、需开通 R2 订阅（是否绑卡待验证） | Storage 1GB、5GB egress | Cloud Storage Spark 政策待验证 | 可存 R2 或 GitHub Releases（不推荐） | 需对象存储/磁盘 |
| 开发难度 | 中：Worker JS/TS、SQLite SQL、Wrangler；本地可模拟（D1/R2 本地开发） | 中：Postgres + Supabase SDK + Edge Functions（Deno） | 中高：NoSQL 建模 + 安全规则 + Blaze 升级 | 中：CI YAML + Node/Python 脚本 + 调 Cloudflare API | 高：服务器、反向代理、TLS、部署、监控 |
| 后期扩展 | 升级 Workers Paid $5/月起（1000 万请求/月、3000 万 CPU ms/月、D1 250 亿行读/月等）；D1 单库 10GB 上限（付费） | Pro $25/月起 | Blaze 按量（需绑卡） | Actions 私有仓库超出包含额度按分钟计费/需支付方式 | 按配置付费 |
| 迁移成本 | 低中：标准 SQL + HTTP API；R2 兼容 S3；避免 Workers 专有 KV 可降低锁定 | 低中：标准 Postgres，易迁 VPS | 高：Firestore 数据模型迁移成本高 | 低：脚本可在任何环境运行 | 低 |

### 2.2 结论

- **推荐主方案**：Cloudflare Workers（API + 轻量 Cron 调度）+ D1（主数据库）+ R2（可选图片缓存）+ Cron Triggers；**重采集/AI/图片处理运行器作为可插拔组件**，默认优先用 Cloudflare 小批次实现，Phase 0 实测不通过则切换 GitHub Actions（公开仓库标准 runner 免费）。
- **不需要 Supabase**：免费层 500MB/库、1 周无活动暂停、无备份，约束比 Cloudflare 更严；第一版数据模型完全可用 SQLite/D1 表达，无需 Postgres 特有能力。若未来团队需要 RLS/复杂报表/多人协作或已升级 Pro，可作为迁移目标。
- **不需要 Firebase**：Spark 无 Cloud Functions/定时函数（需 Blaze 绑卡），Firestore 每日写 2 万次对采集+用户行为偏紧，且 NoSQL 不适合复杂筛选/分页与迁移。
- **不需要独立服务器**：第一版完全可由免费托管承担；VPS 保留为未来迁移选项。

## 3. 推荐架构

```mermaid
flowchart TB
    subgraph Client["Android (GitNote)"]
        APP["Kotlin + Compose + Mochi<br/>Retrofit/OkHttp + Coil + Room"]
    end

    subgraph CF["Cloudflare 免费层（可升级 Paid）"]
        API["Worker: gi-api<br/>/v1/* 公共 API<br/>鉴权 / 限流 / 缓存头"]
        CRON["Worker: gi-engine<br/>Cron Triggers（任务泵）"]
        D1[("D1: gitnote<br/>repo/content/user/tasks")]
        R2[("R2: gitnote-images（可选）<br/>缩略图缓存")]
        CACHE["Cache API / CDN 边缘缓存"]
        API --> D1
        API --> CACHE
        API --> R2
        CRON --> D1
    end

    subgraph Runner["可插拔内容运行器"]
        GA["GitHub Actions（公开仓库免费）<br/>重采集 / 图片校验/缩略图 / AI 批量生成"]
        WK["或 同构 Worker 任务执行（小批次）"]
    end

    GH["GitHub REST API<br/>Token 仅存服务端 Secret"]
    AI["AI Provider<br/>DeepSeek（主）/ Workers AI（备）/ Gemini（可选）"]
    IMG["外部图片源<br/>raw.githubusercontent.com 等"]
    SEC["Secrets<br/>Worker Secrets / Actions Secrets"]

    APP -->|"HTTPS JSON"| API
    APP -->|"图片外链（Coil 缓存）"| IMG
    APP -->|"可选：R2 公开/代理图片"| R2
    CRON -->|"认领任务"| Runner
    Runner --> D1
    Runner --> GH
    Runner --> AI
    Runner --> IMG
    Runner --> R2
    WK --> D1
    SEC -.-> API
    SEC -.-> CRON
    SEC -.-> Runner
```

### 3.1 为什么拆成 `gi-api` 与 `gi-engine` 两个 Worker

- **故障隔离**：内容抓取/官方 API 限流/AI 故障不影响用户 API。
- **CPU 隔离**：API 请求保持极轻（单次 D1 查询 + JSON 序列化），避免与采集任务抢 CPU 配额；它们共享账户每日 100k 请求额度，但独立部署与观测。
- **安全边界**：`gi-engine` 持有 GitHub Token 与 AI Key；`gi-api` 不需要这些 Secret（最小权限）。
- 免费账户 5 个 Cron 触发器与 100 个 Worker 配额足够。

### 3.2 运行器选择：纯 Cloudflare 还是混合

| 方案 | 做法 | 优点 | 风险 | 建议 |
| --- | --- | --- | --- | --- |
| A. 纯 Cloudflare | Cron 每 2~5 分钟触发 `gi-engine`，每次只认领 1~2 个小任务（发现/详情/评分/AI 单项目） | 无额外平台、部署简单、延迟低 | 免费 10ms CPU：JSON 解析较大响应、AI JSON 清洗、图片尺寸解析可能超限；Worker 单次最多 50 子请求；本地调试需 wrangler | **优先尝试**；每个任务都必须可独立计时并监控 CPU |
| B. 混合（Cloudflare 调度 + GitHub Actions 执行） | `gi-engine` 或 Actions `schedule` 运行重型任务（搜索批处理、图片校验/缩略图、AI 批量）；结果写入 D1（经受保护内部 API）与 R2 | Actions 公开仓库标准 runner 免费、CPU/内存充足、可用 sharp 处理图片、日志完整 | Actions cron 有延迟/可能被丢弃、整点拥堵、公开仓库 60 天无活动导致 schedule 禁用（需保持仓库活跃或改由 Worker 触发 `workflow_dispatch`，但需处理 workflow 被禁情况）；需要维护两份运行环境或打包同一 TS 包 | **推荐作为 Plan B / 重任务通道**；Phase 0 实测 A 不达标即启用 |
| C. Cloudflare Workflows | 用 Workflows 编排多步骤任务（免费：与 Workers 共享 10 万请求/天、3000 steps/天、10ms CPU/步、1GB-month 存储） | 官方提供步骤重试、持久化 | 免费 CPU 仍 10ms/步；3000 步/天上限；第一版复杂度增加 | 备选；不做第一版默认 |

**Phase 0 决策门槛（建议）**：
- 若单次 `DISCOVER`（搜索 30 条并写 D1）或单次 `AI_GENERATE`（4k 输入/800 输出解析校验）的 Worker CPU 耗时 P95 ≤ 8ms，则纯 Cloudflare 可行；
- 若 P95 > 8ms 或频繁触发 1102 错误，则把该类任务切到 GitHub Actions，Worker 仅做调度与轻量 API。

### 3.3 GitHub Actions 作为运行器的要点（如启用）

- 仓库设为 public 以使用免费标准 runner（Linux 2-core）；**注意开源仓库不得包含任何密钥/真实用户数据/Token**，Secrets 仅通过 Actions Secrets 注入，日志需脱敏。
- 定时：`schedule` 最小 5 分钟；建议错开整点（如 `7,22,37,52 * * * *`）；也可由 Worker Cron 调用 `repository_dispatch`（需要细粒度 PAT，且注意 60 天无活动禁用 scheduled workflow 的规则仅影响 `schedule` 触发，`repository_dispatch`/`workflow_dispatch` 仍可运行 —— **待验证**；最稳妥是定期有自动化提交或保留 Worker 纯 Cloudflare 兜底）。
- 任务领取与写回：Actions 任务通过 `gi-engine` 的内部接口（`POST /internal/tasks/claim`、`POST /internal/tasks/complete`，使用 HMAC/服务 Token 鉴权）读写 D1，避免在 Actions 中存放 D1 账号级 API Token；或使用 D1 HTTP API + 细粒度 Token（风险更高）。
- 运行环境：Node 22+；图片处理用 `sharp`（Actions 中可安装）；`wrangler d1 migrations apply` 不放在 Actions，迁移由人工/CI 控制。

## 4. 免费额度核算与规模边界

### 4.1 Workers 请求额度（100,000 次/天）

| 用途 | 估算 | 说明 |
| --- | --- | --- |
| 信息流 API | 每次打开 App 1 次 + 每页 1 次；建议每页 20 条 | 假设 3,000 DAU × 4 页/天 ≈ 12,000 请求/天 |
| 详情/搜索/收藏/行为 | 3,000 DAU × 8 次 ≈ 24,000/天 | 行为上报建议合批（每次上报 ≤50 条） |
| Cron 任务泵 | 每 2 分钟一次 = 720/天/触发器；若 2 个触发器 ≈ 1,500/天 | Cron 调用可能计入请求（**待验证 V-02**） |
| 合计（3,000 DAU） | ≈ 4 万/天 | 余量充足；DAU 达到 ~6,000~8,000 或每页图片走 Worker 代理时会接近上限 |
| 图片 | **不走 Worker 代理**（外链或 R2 公共访问），否则每张图 1 请求会迅速耗尽额度 | 重要设计约束 |

- **超限行为**：Workers Free 超过 100,000 请求/天返回 Error 1027（路由可配置 fail open/closed）；CPU 超限返回 1102。必须有告警与降级（客户端缓存、`Retry-After`）。
- **注意**：Cloudflare 文档明确指出 Worker 在缓存之前运行，缓存命中仍计请求费/额度（"Workers runs before the Cloudflare cache"），因此不能靠 CDN 缓存减少 Workers 请求计数（但可降低 D1 读取）。

### 4.2 D1 额度（读 500 万行/天、写 10 万行/天、5GB）

**单次信息流请求的 D1 读取估算**：

| 操作 | 读取行数 |
| --- | --- |
| 用户/偏好/兴趣（约 3~5 条） | ~5 |
| 最近曝光（按天聚合 JSON，取最近 7~14 行） | ~14 |
| 候选池查询（索引过滤 + LIMIT 300，应用层精排） | ~300 |
| 合计 | ~320 行/请求 |

- 3,000 DAU × 8 个内容请求/天 × 320 行 ≈ **7.7M 行/天 > 免费 5M** → 免费层实际舒适区间约 **1,500~2,000 DAU**（或减少候选读取行数：按分类/时间窗口预筛到 ~150 行，降低到 ~3.8M）。
- 优化：候选池查询只取必要列（D1 行数按扫描行计，不按列）；用预计算表 `feed_pool`（每日维护生成，按 category/quality 排序，查询 `LIMIT 150`）；缓存公共热门榜到 Cache API（仍计 Workers 请求但省 D1）。
- **写入预算**（100,000 行/天）：
  - 内容引擎（每日 100 新候选 + 30 发布）：约 1,500~3,000 行/天（任务、快照、评分、内容、图片）。
  - 用户行为：**单条事件一行会很快超限**。设计为：
    - `user_interactions` 按事件归并/批量写入，V1 仅记录高价值事件（open、dwell≥10s、like、bookmark、hide、github_click），不记录每次曝光；
    - `feed_impressions` 采用“每次信息流会话一行、`items_json` 数组”的聚合存储（1 次写入/会话）；3,000 DAU × 4 次 = 12,000 行/天；
    - `user_interests` 仅当分数变化超过阈值或每 N 次日更聚合更新，避免每条事件更新；
    - 合计约 3~5 万行/天，处于免费区间内。
  - 达到 5,000+ DAU 时写入会接近/超过 10 万行/天 → 升级 Workers Paid（$5/月，含 5,000 万行写/月 ≈ 166 万/天）。
- **存储（5GB 账户 / 500MB 单库）**：
  - `repositories` 1 万 × ~1KB ≈ 10MB；
  - `repository_snapshots`：保留 30 天日快照 + 12 周快照 ≈ 10k × 42 × 200B ≈ 84MB（可再降：仅对发布/热门项目保留日快照）；
  - `project_contents`：5,000 × 3~6KB ≈ 20~30MB（不含完整 README 原文，原文不存 D1）；
  - `project_images`：15,000 × ~500B ≈ 7.5MB；
  - `user_interactions` / `feed_impressions`：按保留期 90 天/14 天滚动清理，控制在 200MB 内；
  - 总计 < 400MB，单库 500MB 内可行；项目超过 ~20,000 或用户行为增长后需归档或升级付费（单库 10GB）。

### 4.3 R2 额度（10GB-month、100 万 Class A、1,000 万 Class B/月）

- 每项目 3 张缩略图 × ~100KB = 300KB → 10GB 可存约 3.3 万个项目的缩略图。
- Class A（写入）：每项目 3 次 Put → 1 万项目 3 万次，远低于 100 万/月。
- Class B（读取）：走 R2 公共访问（`r2.dev` 或自定义域名）不计入 Workers 请求但计入 R2 Class B；1,000 万次/月 ≈ 33 万次/天，3,000 DAU × 20 图/天 = 6 万次/天，余量充足。若图片经 Worker 代理，则请求数计入 Workers 10 万/天，需避免。
- R2 开通需完成订阅 checkout（官方文档）；是否必须绑卡 **待验证 V-03**。若不绑卡无法开通，第一版用外链方案，不阻塞。

### 4.4 Workers AI / 外部 AI 预算

- 免费 Workers AI 10,000 Neurons/天 ≈ `qwen3-30b-a3b-fp8` 约 230 次内容生成/天（估算，质量待验证）。
- DeepSeek 按量付费需充值，30 项目/天约 $1/月；可设置日预算上限（如 $0.5/天）并在 D1 记录用量。
- AI 调用不经过 `gi-api`，只在引擎/运行器中，避免占用公共 API 的 CPU 与请求额度。

## 5. 任务与可靠性设计（云端实现要点）

> 表结构与字段见 [DATABASE_AND_API.md](./DATABASE_AND_API.md)；内容侧任务类型见 [CONTENT_ENGINE.md](./CONTENT_ENGINE.md) 第 6 节。

1. **持久化队列**：所有采集/AI/图片动作先写 `collection_tasks` / `content_generation_tasks`，Cron 只做“认领 + 执行 + 写回”，不在 Cron 内递归扫描大量数据。
2. **小批次**：单次调用处理 1 个任务（或 1 个搜索请求）；`ctx.waitUntil()` 仅用于不超过 30 秒的收尾写日志，不承担关键任务。
3. **幂等**：入队唯一键（`task_type + target_key + dedupe_key`）；完成写回使用 `ON CONFLICT DO UPDATE`；AI 内容以 `source_fingerprint` 唯一；收藏/行为使用客户端 `client_event_id` 唯一。
4. **租约与超时**：`lease_until`（180s）回收僵死任务；每个 fetch 设置 `AbortSignal.timeout()`；D1 单次批量写入控制大小（建议单 batch ≤ 50 条语句，避免 30s 查询超时与 Worker 内存）。
5. **失败重试**：指数退避 1m/5m/30m/2h/6h，最多 5 次；限流按 reset/retry-after 延后；不可重试错误（404、仓库私有/归档）直接终结。
6. **配额与熔断**：`api_quota_state` 记录 `x-ratelimit-*`；剩余不足时暂停发放；连续失败率 > 20% 自动降频并记录告警日志。
7. **清理**：每日维护清理过期任务（>30 天）、过期快照、过期曝光/交互、失效图片记录；保证 D1 500MB 内。
8. **本地开发**：Wrangler 本地模拟 Workers/D1/R2（`wrangler dev`），迁移文件在本地反复测试；不依赖线上调试。

## 6. 安全与密钥

| 资产 | 存放位置 | 绝不 |
| --- | --- | --- |
| GitHub Token | Cloudflare Worker Secret（仅 `gi-engine`）/ GitHub Actions Secret | 写入 APK、客户端配置、日志、仓库代码 |
| AI API Key | Worker Secret / Actions Secret | 下发给客户端；GitNote 客户端不直连 AI |
| 内部任务接口密钥 | Worker Secret（HMAC 或随机 Bearer） | 暴露在公共 `/v1` 路由 |
| 用户 Token | 客户端 Keystore/EncryptedSharedPreferences；服务端只存 SHA-256 哈希 | 明文存 D1、日志打印 |
| D1/R2 账号 API Token | 尽量不需要（Worker Binding 天然鉴权）；如 Actions 需访问，用最小权限 + 短期 Token | 放入公开仓库 |

- `gi-api` 无 GitHub/AI 密钥；`gi-engine` 只接受 Cron 触发或内部鉴权调用（不在公网暴露无鉴权写接口）。
- 所有对外 API 强制 HTTPS；输入校验（长度/枚举/游标签名）；限流（按设备/IP + 路由，见数据库/API 文档）。
- 详见 [SECURITY_AND_COMPLIANCE.md](./SECURITY_AND_COMPLIANCE.md)。

## 7. 可迁移架构设计

### 7.1 模块边界

```text
packages/
  domain/          # 纯类型、评分公式、推荐规则（无平台依赖）
  contracts/       # API DTO、zod/JSON Schema、错误码
  engine-core/     # 采集/清洗/评分/内容校验/图片规则（接口化依赖）
  adapters/
    github-rest/   # 实现 GitHubClient 接口
    ai-deepseek/   # 实现 AiProvider 接口
    ai-workers-ai/ # 实现 AiProvider 接口
    storage-d1/    # 实现 Repository 接口（SQL 迁移在 migrations/）
    storage-postgres/ (未来)
    image-r2/      # 实现 ImageStore 接口
    image-external/# 外链模式
  apps/
    api-worker/    # Workers fetch handler（薄层）
    engine-worker/ # Workers scheduled handler（薄层）
    cli/           # 本地/手动运行任务、导入种子、审核
migrations/        # 编号 SQL 迁移文件（SQLite 兼容）
```

- 领域逻辑不 `import` Cloudflare 专有 API；Worker 入口只做绑定注入（`env.DB`、`env.BUCKET`、`env.GITHUB_TOKEN`）。
- API 路径带版本 `/v1`；响应契约在 `contracts` 中单一来源，Android 端对应 DTO。
- 图片存储接口：`put/get/delete/urlFor(mode)`，`external` 与 `r2` 两种实现可切换；切换不需要改业务。
- AI 接口：`generateContent(input) → structuredOutput`，通过 `model_id`、`prompt_version` 路由；可新增 Gemini/Workers AI 实现。
- 数据库使用标准 SQLite SQL；避免 D1 特有语法（除 `batch` 封装在适配器内）；提供导出脚本（`d1 export` → R2/Git 备份）。

### 7.2 迁移路径

| 触发条件 | 迁移目标 | 步骤 |
| --- | --- | --- |
| Workers 请求/CPU 不够 | Workers Paid（$5/月） | 升级账户 → 重新部署 Worker（官方说明升级前部署的版本不会自动获得新 CPU 限制）→ 按需调整 `limits.cpu_ms` |
| D1 单库容量/行读不够 | 付费 D1（单库 10GB）/ 拆库 / 迁移 Postgres | 用 `migrations/` 在目标数据库重建；导出数据脚本迁移；适配器切换 `storage-postgres` |
| 图片量增长/稳定性提升 | R2（已用则可直接扩）或自建对象存储 | `ImageStore` 接口切换；批量回填 |
| 重任务需要更多算力 | GitHub Actions → VPS/容器 | `engine-core` 不变；替换运行器入口；保持任务表接口一致 |
| 完整迁移到 VPS | Docker Compose：API（Node/Hono）+ Postgres + MinIO + Cron | 复用 SQL 迁移（少量 SQLite→Postgres 语法调整）、环境变量、域名；Android 只改 base URL |

## 8. 部署与运维清单（后续阶段执行）

- [ ] Cloudflare 账户、`wrangler` 配置（不提交密钥；`.dev.vars` 加入 `.gitignore`）。
- [ ] 创建 D1 数据库 `gitnote`，按编号执行 `migrations/*.sql`。
- [ ] 创建并使用 Secret：`GITHUB_TOKEN`、`AI_API_KEY`（仅 engine）、`INTERNAL_TASK_SECRET`。
- [ ] 部署 `gi-api`、`gi-engine`；配置 Cron triggers（见 [CONTENT_ENGINE.md](./CONTENT_ENGINE.md) 2.2）。
- [ ] 可选：创建 R2 bucket（仅当 V-03 通过且启用图片缓存）并配置公开访问/自定义域名（免费层可用 workers.dev 子域；自定义域名需购买域名，第一版可不买）。
- [ ] 每日备份：`wrangler d1 export` 导出 SQL/JSON 到本地或 R2（保留 7~30 天）。
- [ ] 指标与日志：D1 记录任务日志（14 天）；Cloudflare Dashboard 监控请求、错误 1027/1102、D1 读写行数；设置每日摘要任务。
- [ ] 压测/免费额度演练：模拟 100k 请求/天、D1 行读写上限，确认降级行为与告警。
