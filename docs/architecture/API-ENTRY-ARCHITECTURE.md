# GitNote 后端 API 入口架构

> **架构调整提示（2026-12-29）**：文中涉及官方 AI（Workers AI / SiliconFlow / DeepSeek / 用户服务端 Key / AI Gateway / AI 翻译路由）的描述均为历史记录，已被规则提取 + 客户端 BYOK 架构替代。当前后端不再绑定任何官方 AI 服务；README 只返回原生中文或原文；Android AI 配置仅保存在本机；内容生成使用 `rules-v1` 规则引擎。

> 最后更新：2026-12-28
> 适用范围：`backend/`（Cloudflare Workers + D1）与 `android/` 客户端。
> 决策记录见 [ADR-API-ENTRY.md](./ADR-API-ENTRY.md)。本文是 API 入口、部署、验证、迁移与回滚的运维手册。

## 1. 结论

- 零成本前门：Cloudflare Pages 项目 **`gitnote-api-edge`**，当前公网正式地址 **`https://gitnote.pwapi.cn`**（pwdns 免费子域，CNAME -> `gitnote-api-edge.pages.dev`；`https://gitnote-api-edge.pages.dev` 保留为 Pages 源站/回滚别名）。
- 入口层只有一个固定转发函数（`backend/apps/api-edge/public/_worker.js`），通过 Cloudflare 原生 **Service Binding** `API -> gitnote-api` 直接调用现有 API Worker；不是 HTTP 反向代理，不经过 `workers.dev`，不复制业务代码，不持有 D1/密钥。
- 现有 `gitnote-api`、`gitnote-engine`、D1 `gitnote-db`、Cron、Workers AI、`/v1` 协议和 D1 数据全部保留；本次未新增 KV/R2、未购买域名、未升级付费计划、未创建付费资源。
- Android 通过 `android/api-endpoints.properties` 集中管理 Development/Staging/Production 入口，Release 使用构建期 HTTPS 地址且禁止运行时覆盖。
- 当前已知的主要风险：中国大陆蜂窝网络到 Cloudflare 的 IPv6 路径出现 TLS 重置；实测 OkHttp 会自动回退 IPv4，但会增加延迟；`pwdns` 免费子域无 SLA、条款禁止商用且可能回收；长期方案仍应按本文迁移到 `eu.org` 或自有域名。

## 2. 完整访问架构

```text
Android App (OkHttp, BuildConfig.API_BASE_URL)
  │  HTTPS  https://gitnote.pwapi.cn  (pwdns CNAME -> Pages 别名)
  ▼
Cloudflare Pages 项目 gitnote-api-edge
  │  Pages Function (_worker.js，仅固定转发，无业务/无数据库/无密钥/无缓存)
  │  Service Binding: env.API.fetch(request)  ← Worker 内部调用，不经过 workers.dev
  ▼
现有 API Worker: gitnote-api (backend/apps/api-worker/src/index.ts)
  │  createApiHandler() 统一处理 /v1/*、认证、错误、缓存头、内部接口
  ▼
D1: gitnote-db (binding DB)  ← 用户、会话、偏好、收藏、内容、发现任务等全部既有数据

现有 Engine Worker: gitnote-engine（不变，无客户端入口）
  ├─ Cron: */2 * * * *、0 3 * * *、0 */6 * * *、30 4 * * 1
  ├─ D1 binding DB -> gitnote-db
  └─ Workers AI binding AI
```

请求经过链路时：

1. Android 只请求集中配置的 `API_BASE_URL`，所有 API 调用走现有 `ApiClient` 网络层。
2. Pages Function 不解析业务路由、不改写头/路径/方法/请求体，原样交给 `gitnote-api`。
3. `gitnote-api` 的 `createApiHandler` 仍是唯一业务与权限边界；页面对 `/internal/*` 的请求也必须通过 `ENGINE_SECRET` 校验（实测无密钥返回 403）。
4. D1 写入由 `gitnote-api` 完成；Pages 函数没有任何 D1 绑定，因此“经 Pages 写入成功且 D1 中查到记录”可直接证明请求进入了原 API Worker。

## 3. 现有 Cloudflare 资源与绑定

| 资源 | 名称 / 配置 | 绑定与说明 |
| --- | --- | --- |
| API Worker | `gitnote-api`，入口 `backend/apps/api-worker/src/index.ts`，配置 `backend/apps/api-worker/wrangler.jsonc` | D1 binding `DB` -> `gitnote-db`；vars `APP_ENV=production`；secrets 名称 `ENGINE_SECRET`、`GITHUB_TOKEN`（只读，用于 `/v1/search` 实时搜索兜底，值不记录）；公网 `workers.dev` 地址仅保留，不作为国内生产入口 |
| Engine Worker | `gitnote-engine`，入口 `backend/apps/engine-worker/src/index.ts`，配置 `backend/apps/engine-worker/wrangler.jsonc` | D1 binding `DB` -> `gitnote-db`；Workers AI binding `AI`；vars `APP_ENV=production`、`TASKS_PER_TICK=2`、`MAX_IMAGES_PER_REPO=3`、`WORKERS_AI_MODEL=@cf/qwen/qwen3.8-27b`、`AUTO_APPROVE_MIN_CONFIDENCE=0.25`；secrets 名称 `ENGINE_SECRET`、`GITHUB_TOKEN`；Cron `*/2 * * * *`、`0 3 * * *`、`0 */6 * * *`、`30 4 * * 1` |
| D1 | `gitnote-db`，配置文件中的 `database_id` 不变 | 本次部署后核对：30 个仓库、28 条已发布内容、96 条任务记录；D1 数据未重置 |
| Pages | `gitnote-api-edge`（`https://gitnote-api-edge.pages.dev`；已绑定自定义域 `gitnote.pwapi.cn`），Git Provider：None（Direct Upload） | 配置 `backend/apps/api-edge/wrangler.jsonc`；函数 `backend/apps/api-edge/public/_worker.js`；仅 production 环境；无环境变量、无 secret |
| KV | 无 | `wrangler kv namespace list` 为空；API/Engine 代码与配置未使用 KV |
| R2 | 未启用 | `wrangler r2 bucket list` 返回 10042（未在 Dashboard 启用 R2）；本次未启用、未创建 bucket，封面为外部图 + 生成 SVG |
| Domain / Zone | `gitnote.pwapi.cn`（pwdns 免费子域，NS `us1/jp1.dns.pwdns.org`） | 无自购域名费用；CNAME 指向 `gitnote-api-edge.pages.dev`，Pages 自定义域状态 `active`，TLS 由 Cloudflare 签发；无 Cloudflare Zone |

### 3.1 Pages 项目绑定核对

Cloudflare API 读取 `gitnote-api-edge` 项目生产配置确认：

```json
{
  "production": {
    "compatibility_date": "2026-12-01",
    "services": {
      "API": {
        "service": "gitnote-api",
        "environment": ""
      }
    },
    "env_vars": {}
  },
  "preview": {
    "services": null
  }
}
```

- `preview` 环境未配置绑定，也未使用；不要把 Preview 部署地址当生产入口。日常只做 production 部署。
- 最新生产部署（2026-12-28）：`baff2b89-a679-463d-996b-8ec094578dce`；初始验证部署：`56a9457f-e3b8-41db-af15-2a7a96e83ed7`。两者都通过 `https://gitnote-api-edge.pages.dev` 别名访问，生产始终指向最新成功部署。
- 2026-12-28 晚已为项目绑定自定义域 `gitnote.pwapi.cn`（DNS 校验/HTTP 校验 `active`，证书 `CN=gitnote.pwapi.cn`，Google Trust Services，有效期至 2027-02-26）；`pages.dev` 继续保留并可回滚。
- 可用 `npx wrangler pages deployment list --project-name gitnote-api-edge` 查看部署记录。

## 4. Pages 入口层实现

### 4.1 文件

- `backend/apps/api-edge/wrangler.jsonc`：Pages 配置，`pages_build_output_dir = "./public"`，`services` 固定 `API -> gitnote-api`。
- `backend/apps/api-edge/public/_worker.js`：Advanced Mode Pages Function，仅约 30 行。
- `backend/package.json`：`pages:deploy`、`smoke:edge` 脚本。
- `backend/scripts/smoke-api-edge.mjs`：可重复执行的入口冒烟测试，默认测试生产地址，创建临时匿名用户并自动清理，不输出 token。

### 4.2 转发行为

`_worker.js` 逻辑：

1. 若 `env.API` 不存在：返回 HTTP 503，JSON 错误码 `API_BINDING_UNAVAILABLE`，`Cache-Control: no-store`。
2. 直接返回 `await env.API.fetch(request)`。
3. 若绑定调用抛异常：返回 HTTP 502，JSON 错误码 `API_UPSTREAM_ERROR`，`Cache-Control: no-store`，仅记录错误类型名，不记录请求头/body/token。
4. 不调用 `fetch()` 访问任何外部 URL；不存在“任意 URL 代理”能力。
5. 不做路径重写、查询参数改写、方法限制、body 重编码或 header 增删；流式请求/响应对象直接传递。
6. 不使用 Cache API，不注入 CORS 头，不做鉴权；保留 API Worker 原始状态码、响应头、响应体与错误结构。

### 4.3 缓存、CORS 与内部接口

- **缓存**：入口层不新增缓存。API Worker 自身控制的缓存策略保持不变：
  - 公共只读接口（如 `/v1/config`、`/v1/categories`、`/v1/topics`、`/v1/discover`、`/v1/search` 等）使用 `public, max-age=300`；封面 SVG `public, max-age=86400` 并支持 ETag/304。
  - 登录、`/v1/feed`、`/v1/me`、偏好、收藏、关注、交互上报等使用 `no-store` 或 `private, no-store`。
  - 实测：修改偏好/收藏后立即读回新值，未发现入口层缓存用户或动态数据；登录响应为 `Cache-Control: no-store`。
- **CORS / OPTIONS**：现有 API 业务层没有实现浏览器 CORS；入口层也不重复注入。`OPTIONS` 原样进入 API Worker，返回 404 `NOT_FOUND` 且无 `Access-Control-Allow-Origin`（实测）。Android 原生 OkHttp 不发送预检请求，不受影响；将来若增加 Web 客户端，应在业务 API 层统一实现一次 CORS，而不是在入口层和业务层各加一套导致冲突。
- **内部运维接口 `/internal/*`**：与现有 Worker 一样继续受 `ENGINE_SECRET` 保护；经 Pages 无密钥调用返回 403（实测），不存在绕过。不要将 `ENGINE_SECRET` 放入 Android、Pages 环境变量或文档。
- **Service Binding 与 `workers.dev`**：Service Binding 是 Cloudflare 内部 Worker 调用，不经过 `gitnote-api.gitnote-yjhsb.workers.dev`；`workers.dev` 域名仅作为 Cloudflare 默认地址存在，不能作为国内生产入口。

## 5. Android API 入口配置

### 5.1 集中位置

| 位置 | 作用 |
| --- | --- |
| `android/api-endpoints.properties` | **唯一环境默认入口表**：`apiBaseUrl.dev`、`apiBaseUrl.staging`、`apiBaseUrl.prod`；不含任何密钥 |
| `android/app/build.gradle.kts` | 读取上述文件与 Gradle 属性，生成 `BuildConfig.API_BASE_URL`、`API_ENVIRONMENT`、`ALLOW_API_BASE_OVERRIDE`；校验 Release/Staging 必须为 `https://` |
| `android/app/src/main/java/com/gitnote/app/core/network/ApiClient.kt` | 所有请求统一从 `BuildConfig.API_BASE_URL` 初始化，通过相对路径拼接；Release 中 `updateBaseUrl()` 强制回到构建期地址 |
| `android/app/src/main/java/com/gitnote/app/GitNoteApplication.kt` | 仅 `ALLOW_API_BASE_OVERRIDE=true` 时应用调试覆盖，Release 始终使用 `BuildConfig.API_BASE_URL` |
| `android/app/src/main/java/com/gitnote/app/data/GitNoteRepository.kt` | Release 中拒绝写入 `apiBaseUrlOverride` |
| `android/app/src/main/java/com/gitnote/app/feature/profile/ProfileScreen.kt` | 开发者选项仅 Debug 显示；已移除硬编码的 `http://10.0.2.2:8787` 文案，动态显示当前构建默认地址 |

页面、Repository、ViewModel 中不再散落硬编码 API 域名；只读取统一配置/网络层。

### 5.2 Development / Staging / Production

| 环境 | Android 构建 | 默认 API 地址（2026-12-28） | 运行时覆盖 | 说明 |
| --- | --- | --- | --- | --- |
| Development | `debug` | `http://10.0.2.2:8787` | 允许（`ALLOW_API_BASE_OVERRIDE=true`） | 模拟器访问宿主机；真机可 `-Pgitnote.apiBaseUrl.dev=http://局域网IP:8787`；仅 Debug 清单允许明文 HTTP |
| Staging | `staging` | 空（预留） | 不允许 | 必须显式提供 `https://` 地址才能构建，如 `-Pgitnote.apiBaseUrl.staging=https://...`；未创建单独 Staging 后端/Cloudflare 资源 |
| Production | `release` | `https://gitnote.pwapi.cn` | 不允许 | 构建期注入；Gradle 拒绝非 HTTPS；Release 清单/网络策略不允许明文；APK 内不含开发地址或密钥 |

构建配置规则：

1. 优先级：`-Pgitnote.apiBaseUrl.<env>` > 旧参数 `-Pgitnote.apiBaseUrl`（作用于当前构建环境） > `android/api-endpoints.properties`。
2. `release` 或 `staging` 构建出现非 `https://` 地址会在 Gradle 配置阶段直接失败（已实测 `-Pgitnote.apiBaseUrl.prod=http://insecure.example` 构建失败）。
3. 未来更换环境/域名只需改 `android/api-endpoints.properties` 对应一行或构建参数，无需改页面、Repository 或后端业务代码。
4. 更改生产入口必须重新构建并分发 Release APK；Release 客户端不接受运行时切换入口。

## 6. 部署步骤

### 6.1 首次创建 Pages 项目（已完成，仅作记录）

前提：本机 Wrangler 已登录同一 Cloudflare 账号（`npx wrangler whoami`）；现有 `gitnote-api` Worker 已部署。

```bash
cd D:/GitNote/backend
npx wrangler --cwd apps/api-edge pages project create gitnote-api-edge \
  --production-branch production --compatibility-date 2026-12-01 --force
```

`--force` 用于避免新版 Wrangler 在 Agent/非交互环境下把新建静态项目自动委派为 Workers Static Assets；本项目使用 Pages Advanced Mode `_worker.js`，应保持在 Pages。

### 6.2 部署 / 重新部署 Pages 入口

```bash
cd D:/GitNote/backend
npm run pages:deploy
```

等价命令：

```bash
npx wrangler --cwd apps/api-edge pages deploy --force
```

说明：

- 不带 `-c` 时 Wrangler 自动读取 `apps/api-edge/wrangler.jsonc` 中的项目名、输出目录与 Service Binding；`--cwd` 保证配置生效。
- 仅上传 `_worker.js` 打包产物（0 个静态文件）；不触发 GitHub 构建，不消耗 Pages 构建分钟。
- 如只修改现有 `gitnote-api` 业务代码：按原方式部署 API Worker 即可（`npx wrangler deploy -c apps/api-worker/wrangler.jsonc`），Service Binding 始终指向 `gitnote-api` 当前生产版本，无需重新部署 Pages。
- 如修改 `_worker.js` 或 `wrangler.jsonc`：执行 `npm run pages:deploy` 重新部署。
- 如重命名 API Worker：必须同步修改 `apps/api-edge/wrangler.jsonc` 的 `services[].service` 并重新部署，否则入口返回 503 `API_BINDING_UNAVAILABLE`。

部署后验证：

```bash
curl --noproxy '*' -4 -sS -D - https://gitnote.pwapi.cn/v1/health
```

应看到 HTTP 200、`"env":"production"`、`"db":"ok"`、`Cache-Control: no-store`、`X-Request-Id`。

### 6.3 Android Release 构建

```bash
cd D:/GitNote/android
JAVA_HOME=D:/jdk-25 ./gradlew assembleRelease --console=plain
```

- 生产地址来自 `android/api-endpoints.properties` 的 `apiBaseUrl.prod`。
- 签名继续使用现有 `keystore/gitnote-release.jks` + 本地被忽略的 `keystore.properties`；**不得重新生成 JKS**。
- 产物：`android/app/build/outputs/apk/release/app-release.apk`。

## 7. 验证方法与本次验证记录

### 7.1 Service Binding 验证

本次采用三层证据：

1. **配置证据**：Cloudflare 项目 API 返回 `deployment_configs.production.services.API.service = "gitnote-api"`；`apps/api-edge/wrangler.jsonc` 固定该绑定。
2. **代码证据**：Pages 函数只调用 `env.API.fetch(request)`，无 D1 绑定、无业务路由、无对外 `fetch`、无密钥。
3. **功能证据**：
   - 经 Pages 调用 `/v1/health` 返回原 API Worker 生产响应（`env=production`、`db=ok`）。
   - 经 Pages 创建匿名用户、修改昵称/偏好、收藏、删除用户，再使用 `wrangler d1 execute gitnote-db --remote` 直接查询 D1，确认 `users`、`user_preferences`、`user_bookmarks` 等表实时写入/删除；Pages 无 D1 权限，数据只能来自原 `gitnote-api`。
   - 交互式终端可用 `npx wrangler tail gitnote-api --format json` 观察请求（本次自动化非 TTY 环境下 tail 无输出，因此以配置 + D1 写入作为确证；不影响运行）。
4. **冒烟脚本**：`npm run smoke:edge` 默认访问生产入口，覆盖健康检查、发现、搜索、封面 ETag/304、认证、资料/偏好、收藏夹、收藏、方法/错误/401/403/404、OPTIONS、64KB 限制、约 50KB 请求体与自动清理。本次结果：**30/30 通过**（脚本在一次执行中把创建/清理都计入，实际业务断言 28 项）。

### 7.2 其他验证记录（2026-12-28）

| 项目 | 结果 |
| --- | --- |
| `backend npm run typecheck` | 通过 |
| `backend npm test` | 46 项全部通过 |
| `backend npm run smoke:edge` | 30/30 通过，临时用户已删除 |
| 远程 D1 写入验证 | 经 Pages 创建用户/偏好/收藏夹/收藏后远程 D1 可查；删除后为 0 |
| D1/内容数据基线 | 30 仓库、28 已发布内容、96 任务；`users` 仅余既有 2 个 QA 匿名账号，本次所有测试账号均已清理 |
| 现有 API Worker / Engine Worker | 未改动部署版本；API 最新版本 `c57828f3-a6a3-4f5c-8fee-b26a8b387db8`，Engine 最新 `ef65a93f-3442-41b2-b7c1-a93140e99696`；Cron 配置不变 |
| KV / R2 | 未使用 KV；R2 未启用；未创建 |
| `android ./gradlew testDebugUnitTest` | 通过 |
| Android Release 构建 | 成功；版本 `0.1.0`（`versionCode=1`）；签名 v1+v2；证书 SHA-256 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43`（与既有密钥一致）；APK SHA-256 `b1ae8c4ef0c66442fbb7eebda6b5cade7b21dcf2908cc08c460c002fc65d4492`，已接入 GitHub 风格 04 自适应图标（此前内部测试版 `0.2.0-phase2(2000)` 的 APK SHA-256 `f56943881afbacce9311f4a719de7ee5e13dd5b1b984b6313f004c371a71dd44` 已备份到 `android/rollback/gitnote-release-0.2.0-phase2-pre-0.1.0.apk`） |
| Release APK 扫描（最终域名版） | DEX 中仅见生产入口 `https://gitnote.pwapi.cn`；无 `gitnote-api-edge.pages.dev`、`10.0.2.2`、`127.0.0.1`、`localhost`、`workers.dev`、`gitnote.example`、`ENGINE_SECRET`、`GITHUB_TOKEN`、GitHub token 前缀；对本地 `.dev.vars` 与签名密码值扫描命中 0 项 |
| Release 真机 QA | Redmi K20 Pro（Android 14）安装成功；冷启动约 485ms；匿名登录/会话创建、引导、D1 偏好同步（4 个兴趣）、瀑布流、详情、收藏（D1 `user_bookmarks` 可见）、收藏页、发现页、我的（统计 1 收藏/4 兴趣）、“清除全部个人数据”后 D1 用户/会话/收藏清零并回到引导页；无崩溃 |
| Pages 公共路由扩展验证（PC） | 17/17 通过：`/v1/discover?limit=50` 返回 28 条（19,304 字节）、`/v1/categories` 17 项、`/v1/topics`、`trending/new/7d`、详情/readme/releases/similar/stats、封面 ETag；非法百分号编码 400；HEAD 转发 404；10 并发 health 全 200（最大 713ms）；客户端超时后恢复请求 200（650ms） |
| Release 真机扩展 QA（Wi-Fi `S-GDPI`） | 搜索 `note` 返回 joplin 结果并打开详情；点赞/关注后 D1 `user_likes=1`、`user_follows=1`，UI 显示“已喜欢/已关注”；主题切到深色 D1 `theme=dark` 后恢复系统；横屏与 1.3 倍字体渲染正常无崩溃（测试后已恢复系统设置）；清除数据后 D1 用户/点赞/关注清零并回到引导页；logcat 无崩溃 |
| Android 15 模拟器验证（临时 AVD，已清理） | 使用本机 `system-images;android-35;google_apis;x86_64` 创建临时 AVD，安装签名 Release；软件渲染冷启动 `TotalTime=3603ms`（模拟器软件渲染，不作为性能基线）；匿名登录在 D1 新增用户/会话；选择“仅浏览，不参与统计”并跳过兴趣后信息流正常加载，D1 `analytics_enabled=0`、`onboarding_topics_json=[]`；测试后已删除临时 AVD 与测试用户 |
| Release 同签名覆盖升级 | 旧占位地址 Release 与当前 Release 证书均为 `5fce0090...a165c43`；在真机上依次 `adb install -r` 旧包、再 `adb install -r` 当前包均成功，无需卸载/清数据，安装后版本与包状态正常（未启动 App，D1 保持 2 个既有用户） |

### 7.3 UI/README 优化与翻译上线记录（2026-12-28）

| 项目 | 结果 |
| --- | --- |
| D1 迁移 | 远程 D1 已应用 `0004_readme_content.sql`（原始 README Markdown、语言、原生中文文件与翻译缓存/每日用量表）；既有表数据保留 |
| API Worker 部署 | 最新版本 `31653658-65fc-4ca0-86cc-6c8560367a95`；新增 Workers AI binding `AI` 与 vars `WORKERS_AI_MODEL=@cf/qwen/qwen3.8-27b`、`README_TRANSLATE_ENABLED=1`、`README_TRANSLATE_DAILY_LIMIT=60`、`README_TRANSLATE_MAX_CHARS=3600`、`README_TRANSLATE_CHUNKS=8`；未新增付费资源 |
| Engine Worker 部署 | 最新版本 `be82da1c-9a16-4905-b5e1-07fbcd66b022`；保存原始 README 与原生中文候选、模板字段边界截断；Cron 配置不变 |
| 后端测试 | `npx tsc --noEmit` 通过；`npm test` 57 项通过（新增 `tests/readme.test.ts` 7 项） |
| 生产 README 验证 | `krahets/hello-algo`：`display.source=native_zh`、`translation.status=not_needed`（不调用 AI）；`toeverything/AFFiNE`：`source_language=en`、`display.source=original_fallback`、`translation.status=failed`、`error_code=ai_quota`、`retryable=false`，`display.markdown` 为真实原始 Markdown（16191 字符）。当日 Workers AI 免费 10,000 neurons 已耗尽，线上 AI 译文成功路径尚未验证 |
| Android 单测 | `./gradlew testDebugUnitTest` 通过（`TextFormatTest` 8 项 + `MarkdownParserTest` 8 项，共 16 项） |
| Android Release 构建 | `app-release.apk` 0.1.0(1)，证书 SHA-256 不变；新 APK SHA-256 `ba47dd7b9c0ac09d8e75c4f940dde370299cc176ddcd8ad329eccd17197bc8e5`；已覆盖安装到 Redmi K20 Pro（保留数据） |
| 真机 UI/README/交互验证 | 首页卡片间距与标题截断、详情标题/统计 FlowRow/标签/评分权重与解释/底部安全留白、README 原生中文 Markdown 与英文回退、GIF/图片失败提示、Releases 空态与展开、相似项目、点赞/收藏/关注切换与回滚、我的统计、动态页不推送说明、收藏夹计数、系统分享面板均验证；logcat 无崩溃。详见 `android/README.md` |
| 未验证/环境限制 | 线上英文 README 的 AI 翻译成功译文（免费额度耗尽）；原生中文候选文件（英文默认 README + `README.zh-CN.md`）线上真机展示；GitHub Release 上的 APK 尚未替换为本次本地构建（本次未执行提交/推送/发布） |

### 7.4 应用内更新与 0.2.0 / 0.2.1 发布记录（2026-12-28）

| 项目 | 结果 |
| --- | --- |
| 当前版本与产物（0.2.1） | Android `0.2.1`（`versionCode=3`），`app-release.apk` 12,317,645 字节，SHA-256 `6f00478c0c95644c37ae31f4022fd75bb05e4e655e55597ecbc27a1b24589df0`，证书 SHA-256 不变 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43`；本地构建、GitHub Release 资产与生产中转下载哈希一致 |
| 上一版本（0.2.0） | Android `0.2.0`（`versionCode=2`），`app-release.apk` 12,317,653 字节，SHA-256 `488d96f51c87b5c00372227d1ea0e9873c771521f44cbf43b84793e064da7171`；保留在 GitHub Release `v0.2.0`，0.2.0 客户端可应用内升级到 0.2.1 |
| D1 迁移 | 本轮无新增迁移；沿用 `0004_readme_content.sql` |
| API Worker 部署 | 最新版本 `20fe529f-6aa9-4afa-9ce4-4b434a9c4250`；新增 vars `APP_UPDATE_REPO=wzhdgithub/GitNote`、`APP_UPDATE_CACHE_SECONDS=300`；复用现有 `GITHUB_TOKEN`，无新增密钥/付费资源；本轮接口代码未改动 |
| 应用更新接口 | `GET /v1/app/version` 从 GitHub 最新 Release 读取 `gitnote-update.json` 与 `app-release.apk`（校验 SHA-256/digest/大小），返回版本/说明/哈希/中转地址/GitHub 直链；`GET /v1/app/download?version_code=N` 流式中转固定 Release APK；清单结果内存缓存 300s、不缓存空结果；生产已返回 0.2.1(3)，`version_code=3` 中转下载 12,317,645 字节且哈希一致 |
| 发布产物 | GitHub Release `v0.2.0`（id `501030126`）与 `v0.2.1`（id `501053661`）均上传 `app-release.apk`、`app-release.apk.sha256`、`gitnote-update.json`；`v0.2.1` 资产 size/digest 与本地构建一致 |
| 后端测试 | `npx tsc --noEmit` 通过；`npm test` 62 项通过（新增 `tests/app-update.test.ts` 5 项） |
| Android 单测 | `./gradlew testDebugUnitTest` 通过（`TextFormatTest` 8 + `MarkdownParserTest` 8 + `UpdateVersionTest` 4 = 20 项）；`assembleRelease` + lintVital 通过 |
| 0.2.1 修复内容 | 更新弹窗改用带 `MochiDialogDismissReason` 的 `MochiDialog` 重载并忽略 `Action` 关闭（旧重载在 action 后会再触发 `onDismissRequest`，导致权限引导/等待安装阶段弹窗消失并误记忽略版本）；`READY/NEED_PERMISSION/INSTALLING` 阶段不再记忽略版本；新增 `Lifecycle.Event.ON_RESUME` 权限返回检测，已授权自动继续调起系统安装器，未授权保留弹窗；`AppUpdateManager.canInstallPackages()` |
| 应用内更新真机验证 | Redmi K20 Pro（Android 14，生产 `https://gitnote.pwapi.cn` + GitHub Release）：① 同签名临时 0.1.9(1) 测试包 → 启动自动弹窗 0.2.0 → 下载/校验 → 无权限跳转系统设置 + MIUI 二次确认 → 系统安装器升级 0.2.0，引导状态与浏览历史保留；② 正式 0.2.0 → 「检查更新」发现 0.2.1(3) → 下载校验 → 系统安装器升级 0.2.1，浏览历史/引导状态保留，我的页显示「当前已是最新版本 0.2.1」；③ 修复后同签名测试包（`versionCode=2`）默认拒绝权限 → 点击“安装更新”进入权限设置 → 授权返回后自动调起系统安装器 → 安装正式 0.2.1(3)，无需再次点击；各阶段 logcat 无崩溃；详见 `android/README.md` |


### 7.5 硅基流动 AI 服务接入记录（2026-12-29，已部署并完成真实接口验证）

| 项目 | 结果 |
| --- | --- |
| 当前状态 | 已部署生产：远程 D1 已应用 `0005_ai_service.sql`、`0006_user_ai_keys.sql`；API Worker 版本 `dfacc35e-31ef-41f9-8978-de1286562576`，Engine Worker 版本 `15266039-6903-4058-8220-c7275eddb152`；API Worker secrets 已配置 `SILICONFLOW_API_KEY`、`AI_KEY_ENCRYPTION_SECRET`；`/internal/ai/probe` 真实返回 200，`/internal/ai/status` 反映超时 45000ms、用户 Key 加密可用、免费模型白名单与默认关闭 embedding/rerank |
| 新增 D1 迁移 | `0005_ai_service.sql`：`readme_translations.cache_version`、`ai_call_logs`、`ai_feature_usage_daily`、`ai_circuit_state`、`ai_task_locks`、`repo_embeddings`；`0006_user_ai_keys.sql`：`user_ai_keys`（AES-256-GCM 密文、尾号、验证状态，无明文）、`user_ai_usage_daily`、`ai_call_logs.user_id` 与索引；均前向兼容 |
| 模型与费用策略 | 仅白名单 `tencent/Hunyuan-MT-7B`（翻译）、`BAAI/bge-m3`（embedding）、`BAAI/bge-reranker-v2-m3`（rerank），官方价格页 2026-12-28 显示免费；Pro/ 收费版本与未知模型永远拒绝；`AI_ALLOW_PAID_MODELS=0` 默认，免费模型失败不自动切收费模型；无实时价格 API，不伪造自动价格检测 |
| 保护与访问 | `AI_ENABLED`、分功能开关、每日请求/Token、并发、超时（45s）、有界重试（网络/5xx，429/超时不自动重试）、输入上限、熔断、D1 任务锁/缓存去重、降级原文；占位符改为 Unicode `⟦B/I/L/Tn⟧` 并保持 Markdown 链接括号平衡，TAG 独占段原样保留，丢失占位符时最多重试 1 次并做一次有界分块降级；服务端 API Key 仅存 Worker Secret，Android 不内置 |
| 用户自定义 API Key | 接口 `GET/PUT/DELETE /v1/me/ai-key`（需匿名登录，`private, no-store`，不回显 Key）：保存前用真实 `/v1/models` 校验，仅允许免费白名单 `tencent/Hunyuan-MT-7B`，AES-256-GCM 加密存 `user_ai_keys`（密钥 `AI_KEY_ENCRYPTION_SECRET`，缺失时拒绝保存不落明文）；每用户每日 60 次 / 60,000 tokens、并发 1；运行时 401/余额不足将该用户 Key 标为 `invalid`；注销匿名账号时删除密文与用量并解除日志关联；不影响全局熔断；Android 入口「我的 → AI 与翻译 → 我的翻译 API Key」，内存输入/密码遮罩/提交后清空，不写本机存储与日志 |
| 测试与真实验证 | `npx tsc --noEmit` 通过；`npm test` 78 项全部通过；`npm run verify:siliconflow` 真实 Key 11/11 通过（vscode README 4/5 块、cjk=927、无占位符泄露；BGE-M3 1024 维、cosine 0.755 vs 0.444；Reranker top1=0.9978；质量集 embedding/rerank 与规则基线同为 1.0 无提升，默认仍关闭）；生产实测服务端 Key 翻译 `cli/cli`、`microsoft/vscode` 成功且 HTML 标签/链接保留；生产实测用户自有 Key 翻译 `kubernetes/kubernetes` 成功、日志无 Key、测试账号与 Key 已清理；Android `compileDebugKotlin testDebugUnitTest` 通过 |
| 未完成/待用户决定 | 0.2.2 已发布 GitHub Release（见 7.6），待真机安装回归；BGE-M3/Reranker/相似度默认关闭，需扩充质量集或业务确认后再开启；用户曾粘贴到聊天的 Key 建议在硅基流动控制台轮换后同步更新 `SILICONFLOW_API_KEY` Secret |

### 7.6 0.2.2 发布记录（2026-12-29）

| 项目 | 结果 |
| --- | --- |
| 版本 | Android `0.2.2`（`versionCode=4`），源码提交 `cb53c16`；新增用户自助配置 API Key 入口与 SiliconFlow README 翻译 |
| APK | 12,334,027 字节，V1+V2 签名，证书 SHA-256 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43` 与 0.2.1 一致；APK SHA-256 `65b89dd2518ff67f4edf26bed5196465588da0878d978c439913a8cdb8d8ba81`；本地扫描 DEX 含生产入口 `https://gitnote.pwapi.cn`，无 `pages.dev`、无 SiliconFlow 端点/密钥、含新入口；`rollback/gitnote-release-0.2.1.apk` 已备份 |
| GitHub Release | `v0.2.2`（id `501315119`，https://github.com/wzhdgithub/GitNote/releases/tag/v0.2.2），上传 `app-release.apk`、`app-release.apk.sha256`、`gitnote-update.json`（manifest version_code=4, version_name=0.2.2, min_supported=1, force_update=false）；GitHub asset digest 与本地 SHA-256 一致 |
| 构建与验证 | `./gradlew assembleRelease` 成功（lintVital 通过）；`apksigner verify --print-certs` 证书一致；`aapt dump badging` 确认 `com.gitnote.app` 0.2.2(4)/minSdk 23/targetSdk 35；生产 `GET /v1/app/version` 返回 0.2.2(4)、12,334,027 字节与正确 SHA-256；`GET /v1/app/download?version_code=4` 完整下载 12,334,027 字节且 SHA-256 一致；公开 manifest 可访问 |
| 已知限制 | 未在真机执行 0.2.2 安装/升级回归；应用内更新逻辑未改动（沿用 0.2.1 已验证的签名/SHA-256/版本校验流程）；发布前 GitHub API 的只读 Token 权限不足，使用本机已有 repo 权限 GitHub 凭据创建 Release，未将任何凭据写入仓库 |

### 7.7 AI Gateway 与 0.3.1 发布记录（2026-12-29）

| 项目 | 结果 |
| --- | --- |
| 远程 D1 迁移 | 应用 `0008_ai_gateway.sql`（19 条语句成功）；迁移前 Time Travel 书签 `00000333-00000124-00005150-ac2c0b85955c5de0501ef744fac03dd6`，关键表 JSON 快照 `.backups/pre-0008-*`；前后核心行数一致（537 仓库 / 406 approved / 19 翻译 / 34 AI 日志 / 1403 任务） |
| Worker 部署 | API `5fbcc7db-60b7-43dd-8c81-32d847f523e5`（回滚 `9142e6ed-5219-4596-93cc-1242eadbac0b`）；Engine `322d5e1d-6449-4b02-92cc-271a9ace2073`（回滚 `87087bc4-70c4-47bc-a1ca-ea3f7095ae37`）；新增 vars `AI_DAILY_COST_BUDGET_MICROS=500000`、`AI_ANON_TRANSLATE_RATE_PER_MINUTE=60`、`AI_USER_KEY_PUT_RATE_PER_MINUTE=10`、`AI_RETRY_MAX_WAIT_MS=1200`、`AI_JOBS_PER_TICK=2`；付费开关保持 `AI_ALLOW_PAID_MODELS=0` |
| 生产验证 | 入口 smoke 30/30；`/internal/ai/status` 返回 7 模型/2 翻译候选（均 free）；异步 README 翻译：`elementary/wingpanel` 9.3s、`consulo/consulo` 14.4s、`joranemla/system-prompts-ai-tools` 多分块 1/6 → 2/6 续跑并在 56.7s 完成 3/6 可翻译块；`ai_jobs` / `ai_provider_usage_daily` 正常写入并清理 |
| Android 0.3.1 | `versionCode=6`、`versionName=0.3.1`；APK 12,366,803 字节，SHA-256 `1f66ba765ab21a12658bd6cc3a21cc2f172ee9e472ac32f121177c2c96a6bf9a`，证书 SHA-256 与 0.3.0 一致；DEX 仅含 `https://gitnote.pwapi.cn`，无开发地址/密钥 |
| GitHub Release | `v0.3.1`（id `502503359`，https://github.com/wzhdgithub/GitNote/releases/tag/v0.3.1），上传 `app-release.apk`（digest 与本地一致）、`app-release.apk.sha256`、`gitnote-update.json`；生产 `/v1/app/version` 返回 0.3.1(6)，`/v1/app/download?version_code=6` 完整下载哈希一致 |
| 真机回归 | Redmi K20 Pro 已 `adb install -r` 覆盖升级 0.3.0 → 0.3.1 并启动至首页无崩溃；本次未重复点击应用内更新弹窗（更新校验逻辑未改动，沿用 0.3.0 已验证链路） |
| 已知事项 | 本次未创建 git commit/未推送代码，变更保留在工作区；Release tag 由 GitHub API 创建在远端 main 当前 HEAD |

### 7.8 原生中文 README 发现修复与回填记录（2026-12-29）

| 项目 | 结果 |
| --- | --- |
| 问题与根因 | `localsend/localsend` 等仓库已自带中文 README，但旧发现逻辑只扫描根目录且嵌套匹配受限，导致误走 AI 翻译 |
| 修复方式 | 解析默认 README 中中文链接/本地化目录与嵌套路径，校验候选文件内容语言，优先简体、跳过仅指路存根，再回退根目录候选；覆盖 `support/readme/README_ZH.md`、`docs/zh-CN/README.md`、`docs/README.zh-CN.md` 等布局 |
| 生产回填 | 远程 D1 回填 23 个已存储仓库的 `readme_native_zh_path/readme_native_zh_markdown/readme_native_zh_sha256`（仅更新原生中文为空的行） |
| Worker 部署 | API `5557ab98-73a3-4a7c-b78a-977606fa0d8e`（嵌套修复中间版本 `4d60c687-c7c5-4836-9ba4-be0ccdfdb3ca`）；Engine `7eff4072-fb94-4d6e-9f83-58e0e631757b`（中间版本 `5dfeb50f-3831-4f92-9cbc-548ed8f30b78`）；付费开关保持 `AI_ALLOW_PAID_MODELS=0` |
| 验证 | `npm run typecheck` 通过，`npm test` 110/110 通过；生产 `localsend/localsend`、`langgenius/dify`、`thtbee/nectarlink`、`supabase/supabase` 的 `GET /v1/repos/{owner}/{repo}/readme?lang=zh` 均返回 `display.source=native_zh`、`translation.status=not_needed`、`display.provider=null` |


### 7.9 规则提取 + 客户端 BYOK 与 0.4.0 发布记录（2026-12-30）

| 项目 | 结果 |
| --- | --- |
| 远程 D1 迁移 | 应用 `0009_byok_extraction.sql`（新增 `extraction_meta_json`，删除 `user_ai_keys`）；迁移前 Time Travel 书签 `00000351-00000016-00005150-e4a271697f62fb0726b60370b1050065`；快照 `.backups/pre-byok-project_contents.json` |
| Worker 部署 | API `b2fe7116-f8b3-4754-8408-3466141a60ca`（仅绑定 DB；secrets 仅 `ENGINE_SECRET`、`GITHUB_TOKEN`）；Engine `e4b83ee9-2197-4def-90d4-7b44001a3af4`；已删除旧 secrets `SILICONFLOW_API_KEY`、`AI_KEY_ENCRYPTION_SECRET` 与 Worker 配置中的 AI binding/vars |
| 生产回填 | 461 条已发布内容全部回填为 `rules-v1`，`extraction_meta_json` 全覆盖，旧模板噪音片段 0 条，旧 `evidence_json` 清空；旧 `/v1/me/ai-key`、`/v1/ai/jobs/*` 返回 404；README `lang=zh` 无原生中文时返回 `client_ai` |
| Android 0.4.0 | `versionCode=7`、`versionName=0.4.0`；APK 12,448,727 字节，SHA-256 `daf29ee13600b3877c50f4eeed9cda1159c5711f3c91d0a6ec8f7f41c150254a`；证书 SHA-256 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43` 与 0.3.x 一致；`testDebugUnitTest`（36 项）、`assembleRelease`、`apksigner` 校验通过 |
| GitHub Release | `v0.4.0`（id `502731932`，https://github.com/wzhdgithub/GitNote/releases/tag/v0.4.0），上传 `app-release.apk`、`app-release.apk.sha256`、`gitnote-update.json`；资产 digest 与本地一致 |
| 生产验证 | `/v1/app/version` 返回 0.4.0(7)、12,448,727 字节与正确 SHA-256；`/v1/app/download?version_code=7` 完整下载哈希一致；真机 Redmi K20 Pro 覆盖升级 0.3.1 → 0.4.0，验证首页、我的、AI 设置页/模板表单/缺 Key 校验、项目详情页无崩溃 |
| 已知事项 | 本次未创建 git commit/未推送代码，变更保留在工作区；Release tag 由发布 API 创建在远端 main 当前 HEAD |


### 7.10 图片代理与 0.4.1 发布记录（2026-12-30）

| 项目 | 结果 |
| --- | --- |
| 图片代理 | API Worker 新增 `GET /v1/image?url=...`：仅允许 GitHub 图片域名（含 `githubusercontent.com`/`githubassets.com`/`opengraph.githubassets.com` 等），拒绝 HTTP/认证信息/非白名单域名；逐跳校验重定向、仅返回 `image/*`、限制 15MB 与 15s 超时；API Worker 部署版本 `2296d9d4-27b0-46f1-ad6b-3b7de4d2d78c` |
| Android UI 修复 | AI 设置表单改为单列 temperature/max_tokens、按钮自适应且不截断、移除字数计数；浏览历史清理旧模板标题并展示分类/摘要/Star/时间/首字母图标；Coil 启用 HTTP/磁盘缓存、超时重试与淡入，README/详情图片使用代理并 25s 超时提示 |
| Android 0.4.1 | `versionCode=8`、`versionName=0.4.1`；APK 12,448,712 字节，SHA-256 `71499ee60a8aeb47c533467da96b9a2f1529ed09ea1f3eef7e8daf11ffa6dddf`；证书 SHA-256 与 0.4.0 一致；`testDebugUnitTest` 38 项、`assembleRelease`、`apksigner` 校验通过 |
| GitHub Release | `v0.4.1`（id `502779219`，https://github.com/nanguaxian-mooncake/GitNote/releases/tag/v0.4.1），上传 APK/SHA-256/`gitnote-update.json`；资产 digest 与本地一致 |
| 生产验证 | `/v1/app/version` 返回 0.4.1(8)、12,448,712 字节与正确 SHA-256；真机 Redmi K20 Pro 覆盖安装验证首页图片、AI 设置表单、浏览历史、README 图片，均正常显示 |
| 已知事项 | 本次未创建 git commit/未推送代码，变更保留在工作区；Release tag 由发布 API 创建在远端 main 当前 HEAD；GitHub 仓库规范 URL 为 `nanguaxian-mooncake/GitNote`（旧路径 `wzhdgithub/GitNote` 自动重定向） |

### 7.11 精选月刊与 0.5.0 发布记录（2026-12-30）

| 项目 | 结果 |
| --- | --- |
| 版本与源码 | Android `0.5.0`（`versionCode=9`），源码提交 `5d11549`，tag `v0.5.0` 指向该提交；新增「精选月刊」频道（发现页入口、月度/每周热点/项目讲解、历史期数、详情页「精选来源收录」）与精选仓库水合控制 |
| 生产迁移与 Cron | 远程 D1 已应用 `0010_featured_hellogithub.sql` 与 `0011_featured_hydrate_control.sql`；217 个来源记录、4585 条条目；生产真实 `scheduled` 触发完成三类 provider 同步，Engine Worker `48823b6d-6d38-44e4-a923-fb0beeff860a` / API Worker `217d610d-1aa2-46bf-9923-8094d194675d` |
| Android 0.5.0 | `clean testDebugUnitTest assembleRelease` 通过（38 项单测）；APK 12,514,253 字节，SHA-256 `5c7428921f42dbe32e4bd6de347c80c67bedc9caf0954f42fa3e20912c6a1aa1`；证书 SHA-256 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43` 与 0.4.1 一致；DEX 仅含 `https://gitnote.pwapi.cn` |
| GitHub Release | `v0.5.0`（id `503495265`，https://github.com/nanguaxian-mooncake/GitNote/releases/tag/v0.5.0），上传 `app-release.apk`（digest `sha256:5c7428921f42dbe32e4bd6de347c80c67bedc9caf0954f42fa3e20912c6a1aa1`）、`app-release.apk.sha256`（digest `sha256:6f7d27cf661d8ddfbada3ba8acd18cfcc2de6d61f55c52cc51e8097c6a1eca6b`）、`gitnote-update.json`（digest `sha256:1e76aac635e9361bd56993c84a9ca6fd202d75bc23f664a8ca2709ecc804d76a`） |
| 生产验证 | `/v1/app/version` 返回 0.5.0(9)、12,514,253 字节与正确 SHA-256；`/v1/app/download?version_code=9` 完整下载 12,514,253 字节且与本地构建逐字节一致；Redmi K20 Pro 已覆盖升级 0.4.1(8) → 0.5.0(9)，首页与精选频道加载正常；精选频道全流程真机截图见 `docs/screenshots/featured/` |
| 已知限制 | 精选仓库后台水合仍在按每日预算持续执行，未水合项目显示同步中占位；OPPO Find X8 未连接，尚未执行该机型真机验证 |

### 7.12 精选月刊 0.5.1 修复与生产验证（2026-12-30）

| 项目 | 结果 |
| --- | --- |
| 版本与源码 | Android `0.5.1`（`versionCode=10`），源码提交 `752c75d`，tag `v0.5.1` 指向该提交；修复精选 feed 500、水合写入 Release/贡献者/图片、进入精选偶发整屏灰屏 |
| 后端修复 | `loadSourcesForRepos` 与 `listCardsByIds` 按 80 个仓库分块查询，避免 D1 绑定参数上限；`hydrateFeaturedRepo` 写入最多 10 个 Release、贡献者数量/前 5、并行校验的 README/OG 图片与 `hydrated_version=2`；调度优先 `weekly_hot`/`explainer` 并回填缺少 v2 标记的已解析仓库；新增 `POST /internal/featured/hydration/schedule` 与 `/run` 内部接口；Engine Cron `*/2` 增开每次最多 2 个精选专用任务 |
| 部署版本 | API Worker `b792ea2d-5a89-43e7-9aae-f882f848cf83`（热修复：认证 session touch 改为 best-effort，D1 写额度用尽时已登录只读请求不再 500；此前 `b6fb93a3-408b-436c-9000-687d064a7aea`、`24989ce5-0ee0-4117-b1f8-94e8df19a08e`），Engine Worker `6ae7e3bc-cbaf-4d41-8bb6-c2b1bb1d1545` |
| 生产接口验证 | `/v1/featured/feed?source=all&limit=6`、`source=monthly&limit=6`、`weekly_hot`、`explainer` 均返回 200；`/v1/repos/alpha-liu-01/SpeedyNote` 返回 10 个 Release、5 张外链图片、8 位贡献者 |
| 水合与配额事实 | 截至 2026-12-30T06:45Z：4508 个去重仓库中 233 个已补全、4275 个待补全；`hydrate_tasks`: succeeded 151、pending 248、running 1；`hydrate_skipped`: `github_404` 1；失败 0。生产 API 明确返回 Cloudflare D1 免费版“账户当日行写入额度已用尽”，剩余写入（含 230 个每周热点/项目讲解任务）将在 UTC 次日 00:00（北京时间 08:00）配额恢复后由后台继续，不伪造数据 |
| Android 0.5.1 | `testDebugUnitTest` 39 项通过、`assembleRelease` 通过；修正启动窗口背景与根背景为浅色、Featured 入口防重复导航并使用显式转场；APK 12,514,385 字节，SHA-256 `ec783160cd4f2a7902fa524d3cce4915703252df493ae5f8c04e26b74541f76a`，证书 SHA-256 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43` 不变 |
| GitHub Release | `v0.5.1`（id `503536076`，https://github.com/nanguaxian-mooncake/GitNote/releases/tag/v0.5.1），上传 `app-release.apk`（digest `sha256:ec783160cd4f2a7902fa524d3cce4915703252df493ae5f8c04e26b74541f76a`）、`app-release.apk.sha256`（digest `sha256:35171092761c5e297af6757b8dd89794762b7b03f2a56071b23cd408c3a21599`）、`gitnote-update.json`（digest `sha256:2ca03136eb1b2211e369c8e8ea5ff24e5545e58d6f58867250f2dfd10e15e1bc`） |
| 生产更新验证 | `/v1/app/version` 返回 0.5.1(10)、12,514,385 字节与正确 SHA-256；`/v1/app/download?version_code=10` 下载 12,514,385 字节且哈希一致；Redmi K20 Pro 已覆盖升级 0.5.0(9) → 0.5.1(10)，验证精选「全部」「月刊」「每周热点」均无加载错误，连续 4 次从发现页进入精选页面均正常绘制（非灰屏） |
| 配额影响排查 | 2026-12-30 15:00（北京时间）OPPO Find X8（PKB110，Android 17）复现首页“网络不可用，已显示缓存内容”：定位为 D1 写额度用尽后 `authenticate` 更新 `auth_sessions.last_used_at` 触发 500，Android `FeedViewModel` 把带缓存时的任意失败都显示为“网络不可用”。已部署 API Worker `b792ea2d-5a89-43e7-9aae-f882f848cf83` 使该 touch 失败不影响已登录只读请求，并补回归测试（`tests/api.test.ts`，90/90 通过）；在 D1 写入仍被拒绝时让 OPPO 会话保持 >5 分钟未访问后重启应用，首页正常加载且无“离线缓存/网络不可用”提示，同时 `auth_sessions.last_used_at` 未被改写，确认容错生效；新增匿名注册、用户写操作与后台任务仍需等 UTC 00:00 配额恢复 |
| 已知限制 | 每周热点仍有 4 个项目在当前首篇显示待同步，需等待 UTC 次日 00:00 后 D1 配额恢复自动补齐；封面图与 Release 回填同样需要该配额；全量历史 4275 个仓库在免费 D1 每日 10 万行写入额度下需持续多日分批完成 |

## 8. 中国网络测试记录（2026-12-28）

> 仅记录实际执行的网络路径；未把海外结果当国内结果，未对未测试项作通过声明。测试时间约 2026-12-28 15:45–16:35（北京时间）。

### 8.1 测试条件

| 环境 | 详情 |
| --- | --- |
| 测试网络 A（PC） | Windows 11，已连接 WLAN（国内宽带 Wi-Fi）；`curl --noproxy '*'` 直连无代理；本机无可用 IPv6 出口（`curl -6` 无法解析/路由） |
| 测试网络 B（真机，移动数据阶段） | Redmi K20 Pro（Android 14，设备序列号 `ab8a0317`），中国移动 LTE / CMNET 移动数据；IPv4 `10.89.27.193`，IPv6 `2409:895a:f366:1814:...`；该阶段 Wi-Fi 关闭；未修改设备网络设置 |
| 测试网络 C（真机，Wi-Fi 阶段） | 同一台 Redmi K20 Pro 在 16:21 左右自动连接 Wi-Fi `S-GDPI`（开放网络）成为默认网络；IPv4 `10.98.137.85`，Wi-Fi 无全局 IPv6 地址；未修改设备网络设置 |
| DNS 对比 | PC 本地 DNS `192.168.41.159` 与 AliDNS `223.5.5.5` 均返回 A：`172.66.44.55`、`172.66.47.201`；AAAA：`2606:4700:310c::ac42:2fc9`、`2606:4700:310c::ac42:2c37`（无污染迹象）；真机蜂窝与 Wi-Fi 默认 DNS 也解析到 Cloudflare 地址 |
| 测试日期 | 2026-12-28（UTC 07:45–08:35 / 北京时间 15:45–16:35） |

### 8.2 结果

| 测试项 | PC WLAN | 真机中国移动 LTE | 真机 Wi-Fi `S-GDPI` |
| --- | --- | --- | --- |
| DNS A 记录 | 通过 | 通过 | 通过（解析至 Cloudflare 任播地址） |
| IPv4 TCP + TLS 握手 | 通过 | 通过 | 通过（TLS 约 0.37s，total 约 0.58s） |
| TLS 证书校验（未使用 `-k`） | 通过：`CN=pages.dev`，SAN `pages.dev, *.pages.dev`，Google Trust Services WE1，至 2027-02-14 | 通过：`CN=gitnote-api-edge.pages.dev`，Let's Encrypt YE1，至 2027-03-28 | 通过：`CN=gitnote-api-edge.pages.dev`，Let's Encrypt YE1，至 2027-03-28 |
| `/v1/health`（IPv4） | 200，约 0.7–1.2s | 200，约 1.29s | 200，自动 0.68s / `-4` 0.58s |
| 公开接口 / 缓存 / 错误 | 扩展 17/17 通过 | 抽测通过 | 通过：discover 28 条（约 0.61s）、search 3 条（约 0.61s）、config `max-age=300` + ETag、封面 SVG 0.69s、未登录 401、OPTIONS 404、内部接口 403 |
| 认证 / `/v1/me` / D1 写入（IPv4） | `smoke:edge` 30/30 通过 | 认证 200 约 1.7s、`/v1/me` 200、D1 查到用户/会话、DELETE 200、旧 token 401、D1 清零 | 认证 200 约 0.76s、`/v1/me` 200、D1 查到用户/会话、DELETE 200、D1 清零 |
| IPv6 路径 | **未测**（本机无 IPv6 出口） | **失败**：TCP 可连（约 0.65s）后 TLS 重置（`curl (35)`，tls=0）；curl 默认优先 IPv6 时直接失败 | **无 IPv6 地址**：`curl -6` 报 Couldn't connect（该 Wi-Fi 不提供全局 IPv6）；IPv4 正常 |
| App 实际网络（OkHttp） | — | **通过**：Debug/Release 创建匿名用户、拉取内容、收藏、删除均成功 | **通过**：Release 搜索/点赞/关注/主题/清除数据均正常写入 D1 |
| 延迟 / 回源节点 | `CF-RAY ...-SEA`，约 0.7–1.2s | `CF-RAY ...-SEA`，约 1.3–1.7s | 测试期间响应头未单独记录 CF-RAY；延迟约 0.58–0.76s |
| 长时间稳定性 | **待验证** | **待验证** | **待验证** |

### 8.3 结论边界

- 已验证：实际 `https://gitnote-api-edge.pages.dev` 在国内宽带 WLAN（IPv4）、中国移动 LTE（IPv4）与真机 Wi-Fi `S-GDPI`（IPv4）下可完成 DNS、TLS、HTTPS、核心 API 读写与 Release App 主流程/扩展 QA。
- 明确失败：中国移动 LTE 的 IPv6 到 Cloudflare 出现 TLS 重置；依赖 IPv6 直连的客户端（如系统 curl 默认行为）会失败，OkHttp 实测可回退 IPv4。
- 明确未测：PC IPv6、真机 Wi-Fi 的 IPv6（该 Wi-Fi 无全局 IPv6）、其他运营商（联通/电信）、Android 10~11 低端真机、多台真机连续 3 天/后端 24–48 小时稳定性、Pages 国内长期可用性；这些仍为待验证，不应描述为“已稳定可用”。

### 8.4 自定义域 `gitnote.pwapi.cn` 切换验证（2026-12-28 18:00–18:08 北京时间）

| 项目 | 结果 |
| --- | --- |
| DNS 配置 | pwdns 面板“所属域名”为 `gitnote.pwapi.cn` 时，主机记录需填 `@`（填 `gitnote` 会生成 `gitnote.gitnote.pwapi.cn`）；TTL 60，记录值 `gitnote-api-edge.pages.dev`。权威 NS `us1/jp1.dns.pwdns.org` 与 AliDNS 均返回 CNAME -> `gitnote-api-edge.pages.dev`，A `172.66.44.55`/`172.66.47.201`，AAAA 可沿 CNAME 得到 `2606:4700:310c::ac42:2fc9`/`2c37` |
| Cloudflare Pages 自定义域 | 添加 `gitnote.pwapi.cn` 后，DNS 校验/HTTP 校验均为 `active`，状态 `active`；证书 `CN=gitnote.pwapi.cn`，SAN 仅 `DNS:gitnote.pwapi.cn`，签发者 Google Trust Services WE6，有效期 2026-12-28 至 2027-02-26 |
| PC HTTPS / API | 未使用 `-k` 校验证书通过；`/v1/health` 200 `env=production db=ok`；`smoke-api-edge.mjs https://gitnote.pwapi.cn` 30/30 通过（含认证、偏好、收藏夹/收藏读写、401/400/404/403、OPTIONS、64KB 拒绝、~50KB 转发与临时用户清理）；`/v1/categories`、`/v1/topics`、`/v1/discover?limit=50`、`discover?mode=trending/new&window=7d`、`/v1/config` 均 200 |
| 真机 Wi-Fi `S-GDPI` | 安装指向 `https://gitnote.pwapi.cn` 的 0.1.0 Release 后首次请求超时（Android/本地 DNS 缓存了此前 `error.pwdns.org` 旧记录）；断开并重连 Wi-Fi 刷新 DNS 后点击重试，信息流正常加载，D1 新增用户可查；logcat 无崩溃 |
| 真机中国移动 LTE | 清除 App 数据后从头走隐私“仅浏览，不参与统计”与跳过兴趣，信息流通过新域名正常加载（AFFiNE/Jellyfin/DB Browser/dify 等），D1 新增用户可查；logcat 无崩溃 |
| 清理与回归 | 删除本次 2 个测试用户（级联 8 行变更），D1 `users` 恢复为既有 2 个；App 测试数据已清除，Wi-Fi 已恢复；PC 与真机测试均未出现证书错误或崩溃 |
| 证书/协议边界 | 自定义域证书与 `pages.dev` 证书独立；DNS 走 pwdns（NS 为 `us1/jp1.dns.pwdns.org`），但 TLS 终止与回源仍由 Cloudflare 边缘处理；未单独记录 CF-RAY 与长时稳定性 |

## 9. DNS / TLS / API 排障

1. **DNS 排查**：`nslookup -type=A gitnote-api-edge.pages.dev`、`nslookup -type=AAAA ...`、`nslookup ... 223.5.5.5`；与 `curl -4/-6 -v` 的 connected IP 对比。新建 Pages 项目首次部署前子域名可能 NXDOMAIN，部署完成后才会生成记录。
2. **TLS 排查**：`curl --noproxy '*' -4 -v https://.../v1/health` 查看 `SSL certificate verify ok`；`openssl s_client -connect gitnote-api-edge.pages.dev:443 -servername gitnote-api-edge.pages.dev` 查看证书链。不要用 `-k` 绕过证书错误，也不要关闭 Android 系统证书校验。
3. **IPv6 异常**：若真机系统 curl 默认失败但 `-4` 成功，先用 App 实际请求验证 OkHttp 是否回退；如某些机型/网络不回退，属于客户端网络栈/运营商问题，后续应优先迁移到支持稳定 IPv6 或可自定义 DNS 的入口，不要简单关闭全局 IPv6。
4. **入口 503 `API_BINDING_UNAVAILABLE`**：Pages Function 未拿到 `env.API`。检查：项目 production 环境的 Service Binding 是否存在且 `service = gitnote-api`；是否误部署到未配置绑定的 preview；`wrangler.jsonc` 修改后是否重新 `npm run pages:deploy`。
5. **入口 502 `API_UPSTREAM_ERROR`**：Service Binding 调用抛异常。检查 `gitnote-api` 是否被删除/改名、Worker 是否部署失败、是否超过 CPU/请求限制；查看 Cloudflare Dashboard 的 Pages/Worker 日志与 `.wrangler` 本地输出；不要输出 Authorization 或 secrets。
6. **404 `NOT_FOUND`**：确认请求路径与方法符合 `/v1/*` 路由；`OPTIONS` 目前按业务层现状返回 404 且无 CORS 头，这是预期行为（Android 不受影响）。
7. **401 `UNAUTHENTICATED`**：确认请求带 `Authorization: Bearer <token>`，token 未过期、用户未删除；订阅 token 在 `auth_sessions` 哈希存储，不要明文落库或打印。
8. **403 `FORBIDDEN`（`/internal/*`）**：内部接口需 `ENGINE_SECRET`；Android 不应调用内部接口，也不应将密钥放入 APK。
9. **D1 读写异常**：检查 `wrangler d1 execute gitnote-db --remote --command "SELECT ..."`；本次入口层不持有 D1，任何 D1 报错都回到 `gitnote-api` 的绑定与迁移状态排查。
10. **Android 地址问题**：确认构建参数/`api-endpoints.properties` 优先级；检查生成文件 `android/app/build/generated/source/buildConfig/release/com/gitnote/app/BuildConfig.java` 的 `API_BASE_URL`；Release 不允许在「开发者选项」改地址（该菜单不应出现）。
11. **密钥轮换**：若怀疑泄露，在 Cloudflare Dashboard 或 `wrangler secret put` 更新两个 Worker 的 `ENGINE_SECRET`（必须成对一致）、Engine 的 `GITHUB_TOKEN`，同时更新本机被忽略的 `.dev.vars`；不要回滚提交密钥；禁止把真实密钥写入日志、文档、截图或聊天。
12. **pwdns 自定义域排查**：确认 pwdns 面板“所属域名”为完整域名时“主机记录”填 `@`；用 `nslookup -type=CNAME gitnote.pwapi.cn <NS>` 与 AliDNS DoH 确认 CNAME 指向 `gitnote-api-edge.pages.dev`；Cloudflare Pages 的 Domains 列表状态应为 `active`。若修改记录后仍解析到 `error.pwdns.org`，多为本地/手机 DNS 缓存（TTL 60），刷新 DNS 或重连 Wi-Fi 后重试；证书未签发前云端 TLS 会拒绝 SNI，需等待 Cloudflare 校验完成。

## 10. 免费额度、费用边界与监控

> 额度以 Cloudflare 官方页面为准（2026-12-27/28 核对）；Cloudflare 可能调整政策。

| 项目 | 免费计划限制 / 当前状态 | 对 GitNote 的影响 |
| --- | --- | --- |
| Pages | 免费：500 次构建/月、静态请求/带宽免费、Direct Upload 单次最多 20,000 文件；本项目 Direct Upload 仅 1 个 Worker 文件，无 static 请求 | 几乎不消耗构建额度；不启用 Git 构建 |
| Workers / Pages Functions | 免费账户 100,000 请求/天（UTC 重置）、10ms CPU/次、128MB 内存；Pages Functions 与 Workers 共享该请求额度 | 每次 API 调用经 Pages Function + Service Binding；Service Binding 是否在请求计数中重复计算官方未有明确说明，按最保守估计 **50,000 次 API 调用/天** 预算；当前内容 28 条、用户极少，远低于限额 |
| Cron Triggers | 免费 5 个/账户 | 现有 Engine 使用 4 个，不变 |
| D1 | 免费计划行读写/存储额度（以官方 D1 Limits 为准）；当前数据库约 1.3MB、30 个仓库 | 当前强度远低于限制；不要做全表大导出/高频轮询 |
| Workers AI | 免费 10,000 neurons/day；当前每日重新生成任务已排期，避免超限 | Engine Worker 任务受额度影响，与入口层无关 |
| KV / R2 | 未使用 KV；R2 未启用 | 无费用；**不要为了测试随意启用 R2**（Dashboard 启用 R2 可能要求绑定支付方式） |
| 自定义域名 | 使用 pwdns 免费子域 `gitnote.pwapi.cn`，无购买费用 | CNAME -> Pages，平台无 SLA/条款禁止商用/可能回收且不提供备案；不是长期主域名，未来仍应迁移 `eu.org` 或自有域名 |
| EdgeOne | 未创建账号/项目 | 无费用；未来备用入口使用腾讯 EdgeOne Pages 免费计划，注意其条款/额度 |

**费用风险控制**：

- 不要升级到 Workers Paid / 开启付费 AI 模型 / 开启 R2（除非明确评估并同意）。
- 不要创建付费 add-on、Queues、Containers 等；当前只使用既有 D1 + Workers Free + Pages Free。
- 免费额度用尽通常表现为限流/报错而非自动扣费；但仍应定期在 Cloudflare Dashboard 查看 Workers & Pages、D1、Workers AI 用量与账单状态。
- 如果请求量接近 50,000/天或需要 SLA/自定义域名/浏览器 CORS/公网限流，应触发迁移评估而非盲目升级付费。

## 11. 安全约束

- 所有服务端密钥仅存在于 Cloudflare secrets/本机被忽略的 `.dev.vars`：`ENGINE_SECRET`（API/Engine 两端一致）、`GITHUB_TOKEN`（Engine）、`DEEPSEEK_API_KEY`（未配置，未来可选）。Pages `api-edge` 不配置任何 secret 或 `.dev.vars`。
- `.dev.vars` 已在 `backend/.gitignore` 忽略；`android/keystore.properties`、`*.jks`、`rollback/` 已在 `android/.gitignore` 忽略；根目录 `.gitignore` 进一步兜底忽略密钥、签名、本地设计原图与构建产物。仓库已发布到 `https://github.com/wzhdgithub/GitNote`（Apache-2.0），不得将敏感文件强制加入版本库。
- Android 不包含任何服务端密钥；Release 包已扫描无密钥值与开发地址；只保存匿名会话 token（Android Keystore AES-GCM，既有实现）。
- 入口层固定绑定 `gitnote-api`，不存在开放代理、SSRF 或任意转发；不添加 `Access-Control-Allow-Origin: *`；不缓存认证/用户数据；不跳过 `createApiHandler` 的认证与内部密钥校验。
- 日志与文档不得出现真实 token、密钥、签名密码、`.dev.vars` 值；测试脚本与文档仅使用占位符或公开的证书/APK 哈希。

## 12. 未来迁移方案

原则：Pages 入口只是可替换前门；API 协议、认证、D1 数据、Engine 任务不变。迁移时只改“入口资源 + DNS/TLS + Android 集中配置”，不改业务代码。

每次迁移都必须记录并验收：DNS 解析（本地 DNS、AliDNS 与运营商 DNS，A/AAAA）、TLS 证书主题/SAN/有效期/证书链校验、中国大陆 Wi-Fi 与移动网络实际请求结果（IPv4/IPv6 分开）、延迟与回源节点、费用/免费额度变化；任一项不达标不得切换生产入口，保留旧入口与旧 APK 回滚。

### 12.1 迁移到 `eu.org` 免费子域名

背景：`eu.org` 是 1996 年以来的志愿者免费域名注册，支持将子域 NS 委派到 Cloudflare；人工审批通常数天到数周，无 SLA，不能当作已可用资源。

步骤：

1. 到 nic.eu.org 注册目标子域（例如 `gitnote-api.eu.org`），填写 NS（若走 Cloudflare 则填 Cloudflare 分配的 NS；若不委派 NS，也可仅用 CNAME -> `gitnote-api-edge.pages.dev`，但需先确认该域名注册商/托管支持）。
2. 审批通过后二选一：
   - **方案 A（保留 Pages）**：在 Cloudflare Pages 项目 `gitnote-api-edge` 添加自定义域 `gitnote-api.eu.org`，按提示在 eu.org DNS 添加 CNAME 指向 `gitnote-api-edge.pages.dev`（外部 DNS 的 CNAME 验证），等证书签发；保留 `.pages.dev` 作回滚。
   - **方案 B（直接绑 Worker，减少入口层）**：把 `eu.org` 的 NS 委派给 Cloudflare，添加 Zone，在 `gitnote-api` Worker 配置 `routes: [{ "pattern": "gitnote-api.eu.org", "custom_domain": true }]` 并部署；此时 Pages 可保留为备用或以后删除。
3. 验证 DNS A/AAAA、TLS 证书、`/v1/health`、登录、收藏读写，并按本文第 8 节重新做中国大陆 Wi-Fi/移动网络测试（含 IPv6）。
4. 仅修改 `android/api-endpoints.properties` 的 `apiBaseUrl.prod=https://gitnote-api.eu.org`；递增 `versionCode` 后重新构建 Release（同一 `keystore/gitnote-release.jks`，不得重建），实机验证后发布。
5. 保留旧 `*.pages.dev` 与旧 APK 一段时间作为回滚；观察无问题后再决定是否停用 Pages。D1 `gitnote-db` 数据与用户 token 不需迁移，现有用户无感知。

### 12.2 迁移到自有付费域名

1. 注册自有域名（唯一新增成本为注册商费用，选不选 Cloudflare Registrar 均可）；把 NS 接入 Cloudflare（若直接用 Worker/Pages 自定义域）。
2. 推荐优先把自定义域直接绑定到 `gitnote-api` Worker 的自定义域（`routes` + `custom_domain: true`），或绑定到 Pages 项目 `gitnote-api-edge` 的自定义域；两种都无需复制业务代码，Pages 仍可作为备用入口。
3. 验证证书与国内可达性；保留旧入口作为过渡。
4. 更新 `android/api-endpoints.properties` 的 `apiBaseUrl.prod`，递增 `versionCode`、构建签名 Release、真机测试、灰度发布。
5. 回滚：DNS 回到旧入口或保留旧入口；客户端回退安装旧 APK（保留签名与应用数据兼容）。

### 12.3 迁移到腾讯 EdgeOne 作为备用入口

定位：仅作为备案/备用接入，不替代业务层；当前未创建 EdgeOne 账号或项目（调研数据来自 2026-12-27，免费计划约 3M Edge Function 调用/月、3M ms CPU/月、1M Cloud Function/月、5GB 流量、120s 函数上限、无 SLA、非商业条款；最终以腾讯云最新控制台为准）。

步骤（未来执行）：

1. 准备一个单独的腾讯云账号/EdgeOne Pages 项目（无信用卡也可按调研的免费套餐开通，但需以实际控制台为准）。
2. 在 EdgeOne Pages 边缘函数中编写**仅转发**代码：`fetch('https://gitnote-api-edge.pages.dev' + path/query, request)`，或未来直连 `gitnote-api` 的 HTTPS 自定义域；不要复制 `http-app`/`api-store` 业务代码，不要把 D1/密钥放到 EdgeOne。
3. 验证 EdgeOne 出站 `fetch` 对目标入口（`pages.dev` 或 `workers.dev`）的支持、HTTP/2、超时与中国大陆解析/证书；必须重新跑第 8 节真机测试。
4. 如验证通过，将 `apiBaseUrl.prod` 切换到 EdgeOne 提供的 HTTPS 域名并重建 Release；保留 Pages 作为原入口与回滚。
5. 风险：EdgeOne 边缘函数 `fetch` 到 Cloudflare 可能受出站/协议限制（待验证），且多一跳代理增加延迟与故障点；没有原生 Cloudflare Service Binding 的等价内部调用保证。

### 12.4 域名迁移时 Android Release 更新清单

- [ ] 只改 `android/api-endpoints.properties` 的对应环境 URL（必要时改 `apiBaseUrl.staging`），不改页面/Repository/业务 API。
- [ ] 新地址必须 `https://`；确认 `ALLOW_API_BASE_OVERRIDE=false`（Release）与网络策略无明文放行。
- [ ] 确认 `keystore/gitnote-release.jks`、`keystore.properties` 仍是原文件，**不要重新生成 JKS**。
- [ ] 为新版本递增 `versionCode`（0.1.0 当前为 `1`，后续按 `2, 3, ...` 递增），保持相同 `applicationId` 与签名才能覆盖安装并保留用户数据。
- [ ] `./gradlew assembleRelease`；检查生成的 `BuildConfig.API_BASE_URL`；用 `apksigner verify --print-certs` 确认证书 SHA-256 仍为 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43`。
- [ ] 扫描 APK：无开发地址、无 `workers.dev`、无密钥、无旧占位域名；确认 `API_ENVIRONMENT=production`。
- [ ] 真机（Wi-Fi + 国内移动数据）验证登录、会话持久化、页面加载、收藏/写读、清除数据；保留旧 APK 与旧入口用于回滚。
- [ ] 旧入口至少保留到绝大多数客户端更新；回滚时可发布旧入口 + 更高 `versionCode` 的 APK，保持同一签名与 `applicationId`。

## 13. 回滚方案

### 13.1 Pages 入口回滚

- **优先**：Cloudflare Dashboard → Workers & Pages → `gitnote-api-edge` → Deployments，找到上一成功生产部署（例如初始验证部署 `56a9457f-e3b8-41db-af15-2a7a96e83ed7`）执行 Rollback；或在本地回退 `apps/api-edge` 代码到上一个修订后执行 `npm run pages:deploy`。
- 若绑定配置被破坏：恢复 `apps/api-edge/wrangler.jsonc` 中 `API -> gitnote-api`，执行 `npm run pages:deploy`，用 Cloudflare API/项目设置确认 `production.services.API.service`。
- 不要通过删除 `gitnote-api`、回滚 D1 或重建用户表来处理入口故障；本次入口层无状态，不影响 D1 数据与用户登录。
- 紧急情况下可临时回退 Android 客户端至旧 APK 或通过 Pages 上一部署继续服务；不要删除 Pages 项目直到客户端确认迁移完毕。
- 自定义域故障回退：若 `gitnote.pwapi.cn` 的 DNS/证书异常，可先把 Android `apiBaseUrl.prod` 回退到 `https://gitnote-api-edge.pages.dev` 并以更高 `versionCode` 重新发布；Pages 侧也可在 Domains 列表移除/重绑自定义域，不影响 `pages.dev` 与 D1。不要删除被其他客户端仍在使用的 pwdns 记录后再重建同名记录，以免缓存/证书重新验证。

### 13.2 Android 回滚

- 保留的旧包位于本地被忽略目录 `android/rollback/`（不要提交到版本库）：
  - `android/rollback/gitnote-qa-debug-pre-edge.apk`（SHA-256 `ea6f71c7819ce4c801ea355f8e4651987262e8e737872633a104d17278158c9a`，旧 QA Debug）
  - `android/rollback/gitnote-release-placeholder-pre-edge.apk`（SHA-256 `e11d05e26a07a32803a211f655b2ef953c02cef72f777afeddd99782cbbf4fca`，占位地址 Release）
  - `android/rollback/gitnote-release-0.2.0-phase2-pre-0.1.0.apk`（SHA-256 `f56943881afbacce9311f4a719de7ee5e13dd5b1b984b6313f004c371a71dd44`，内部测试版 `0.2.0-phase2(2000)`；版本号高于 0.1.0，仅用于内部回退，不能覆盖安装 0.1.0）
- 当前正式包：`android/app/build/outputs/apk/release/app-release.apk`（版本 `0.2.2(4)`，12,334,027 字节，SHA-256 `65b89dd2518ff67f4edf26bed5196465588da0878d978c439913a8cdb8d8ba81`，证书 SHA-256 `5fce00903aa91ab7704355f3bcdd1f4a51c1b48ce9be7b9b148455e47a165c43`）。上一正式包 `0.2.1(3)`（SHA-256 `6f00478c...`）保留在 GitHub Release `v0.2.1` 与 `rollback/gitnote-release-0.2.1.apk`；`0.2.0(2)` 保留在 `v0.2.0`。
- 应用内更新 E2E 临时测试包（同签名、含更新代码，仅本地忽略目录，不对外发布）：`android/rollback/gitnote-update-e2e-test-0.1.9.apk`（`versionCode=1`、`versionName=0.1.9`）、`android/rollback/gitnote-update-e2e-test-0.2.0-fixed.apk`（`versionCode=2`、`versionName=0.2.0-e2e`，含 0.2.1 修复）。
- 0.1.0 阶段备份：`android/rollback/app-release-0.1.0-ui-readme-20261228.apk`（初始 0.1.0 构建 `b1ae8c4e...`）、`android/rollback/gitnote-release-0.1.0-readme-ui-round2.apk`（0.1.0 UI/README 优化构建 `ba47dd7b...`；同证书，用于本地回退；`rollback/` 不提交版本库）。
- 应用内更新回滚：旧版本 APK 仅用于本地手动回退（`adb install -r -d` 或卸载重装）；已发布客户端通过新 Release 的 `gitnote-update.json` 控制更新，不要复用已发布的 tag 重新上传不匹配的 APK，应发布更高 `versionCode` 的新版本。
- 旧 QA Debug 与当前 Release 签名不同，不能直接覆盖安装；需要回滚 Debug 时先卸载 Release 再安装旧 Debug（会清数据）。回滚到旧 Release 占位包仅用于离线/内部验证，不要发布给用户。
- 未来正式发版回滚：保持同一签名和 `applicationId`，发布指向旧入口的更高 `versionCode` APK；用户本地数据不被清除。数据层回滚前先做 D1 导出备份（`npm run d1:export`，注意先确认 `.backups/` 目录存在），不要盲目恢复覆盖线上。

## 14. 已知缺陷与剩余待验证项

1. **IPv6 风险**：中国移动 LTE 到 Cloudflare 的 IPv6 TLS 被重置；系统 curl 默认失败，OkHttp 实测可回退 IPv4，但连接耗时增加，且不能保证所有 Android 设备/运营商行为一致。
2. **`*.pages.dev` 国内长期可用性无保证**：当前测试通过，但无 SLA、可能受运营商/地区影响；Cloudflare 节点在测试期为 SEA，延迟约 0.7–1.7s。
3. **多设备 / 低端机 / 其他运营商未测**：真机 Wi-Fi（`S-GDPI`）已于 2026-12-28 补测通过；目前只有 1 台真机（Redmi K20 Pro Android 14）与临时 Android 15 模拟器，Android 10~11 低端真机、3 台真机连续 3 天、联通/电信、24–48 小时稳定性仍未覆盖。
4. **CORS**：业务层未实现浏览器 CORS，`OPTIONS` 返回 404 无 ACAO；仅影响 Web 客户端，不影响 Android；如未来需要应在 API 业务层统一添加。
5. **未实现公网限流**：现有限流/配额护栏与 Phase 1 描述一致；入口层不添加限流。
6. **配额**：Pages/Workers 免费额度与服务绑定是否重复计数尚无明确官方说明；当前流量远低于限额，按 50,000 API 调用/天保守估算。
7. **Staging/Preview**：`staging` 构建类型与配置已预留但无 Staging 后端；Pages preview 绑定为 null，不使用。
8. **D1/内容管线**：2026-12-28 已应用 `0004_readme_content.sql`、部署最新 API/Engine Worker（含 README 原文/翻译）；2026-12-29 SiliconFlow 接入已部署并配置真实 Key，D1 已应用 `0005_ai_service.sql`/`0006_user_ai_keys.sql`，线上英文 README 翻译与用户自有 Key 翻译已验证；向量/重排序真实质量集与规则基线持平，默认继续关闭。
9. **Release 打包**：当前版本 `0.2.2(4)`，`isMinifyEnabled=false`；应用内更新需保持同一签名证书与 `applicationId`，后续版本递增 `versionCode` 并在 GitHub Release 提供 `gitnote-update.json`、`app-release.apk`、`app-release.apk.sha256`；正式发版前按需处理混淆等打包项。
10. **Test artifacts**：本次 QA 临时截图/XML 与临时 AVD 已清理；当前远程 D1 中仅保留既有旧 QA 匿名账号 2 个，本任务测试账号均已清理。
11. **pwdns 免费子域风险**：`gitnote.pwapi.cn` 仅用于零成本过渡/当前入口；pwdns 为小型公益平台，无 SLA、条款禁止商业牟利/企业商用且保留回收权、不提供备案，后缀不在 Public Suffix List。若平台停服/回收域名或需要备案/商业化，应按第 12 节迁移到 `eu.org` 或自有域名；保留 `pages.dev` 作为回退。

## 15. 运维速查

```bash
# 查看 Cloudflare 登录与账号
cd D:/GitNote/backend && npx wrangler whoami

# 查看 Pages 项目与部署
npx wrangler pages project list
npx wrangler pages deployment list --project-name gitnote-api-edge

# 重新部署入口
npm run pages:deploy

# 入口冒烟测试（创建并清理临时匿名用户；当前正式入口）
node scripts/smoke-api-edge.mjs https://gitnote.pwapi.cn

# 指定其他入口测试（如 pages.dev 回退或未来 eu.org/自有域名）
node scripts/smoke-api-edge.mjs https://gitnote-api-edge.pages.dev

# 检查 API / Engine Worker 健康与内容
curl --noproxy '*' -4 -sS https://gitnote.pwapi.cn/v1/health
npx wrangler d1 execute gitnote-db --remote --json --command "SELECT COUNT(*) AS repos FROM repositories;"

# 重新构建 Android Release（同一签名密钥）
cd D:/GitNote/android && JAVA_HOME=D:/jdk-25 ./gradlew assembleRelease --console=plain
```

相关文档： [ADR-API-ENTRY.md](./ADR-API-ENTRY.md) · [backend/README.md](../../backend/README.md) · [android/README.md](../../android/README.md) · [research/README.md](../../research/README.md)
