# ADR-API-ENTRY：零成本后端 API 入口决策

> **架构调整提示（2026-12-29）**：文中涉及官方 AI（Workers AI / SiliconFlow / DeepSeek / 用户服务端 Key / AI Gateway / AI 翻译路由）的描述均为历史记录，已被规则提取 + 客户端 BYOK 架构替代。当前后端不再绑定任何官方 AI 服务；README 只返回原生中文或原文；Android AI 配置仅保存在本机；内容生成使用 `rules-v1` 规则引擎。

- 状态：已采纳（阶段性方案，可替换入口）
- 日期：2026-12-28
- 相关文档：[API-ENTRY-ARCHITECTURE.md](./API-ENTRY-ARCHITECTURE.md)

## 背景

GitNote 后端已部署在 Cloudflare：API Worker `gitnote-api`、Engine Worker `gitnote-engine` 与 D1 `gitnote-db`，业务接口 `/v1/*` 与 Android MVP 均已可用。约束如下：

1. 用户当前不购买域名，不产生付费资源，不升级 Workers 付费计划，不更换 Cloudflare 账号。
2. 保留现有 Workers、D1、Cron、Workers AI 与业务代码，不做无理由重构；不重置 D1 用户与认证数据。
3. Android Release 需要稳定的 HTTPS 地址，且 Release 不能在运行时修改 API 地址。
4. `*.workers.dev` 在中国大陆当前网络存在 DNS 污染与 TLS 握手失败，不能作为最终生产入口。
5. 方案要能在未来平滑升级到 `eu.org`、自有付费域名或国内入口，不能把入口特性写进业务层。

## 决策

采用 **Cloudflare Pages Functions（Advanced Mode `_worker.js`）+ Service Binding** 作为零成本前门：

- Pages 项目：`gitnote-api-edge`，地址 `https://gitnote-api-edge.pages.dev`；当前公网正式别名 `https://gitnote.pwapi.cn`（pwdns 免费子域 CNAME -> Pages，2026-12-28 实测切换，`pages.dev` 保留为回退）。
- 入口函数仅做固定转发：`env.API.fetch(request)`，绑定目标为现有 `gitnote-api` Worker；无业务代码、无 D1 绑定、无密钥、无外部 `fetch`、无缓存、无 CORS 改写。
- Android 侧以 `android/api-endpoints.properties` 集中管理 Development/Staging/Production 入口；生产 Release 固定构建期 HTTPS 地址且禁止运行时覆盖。
- 保留 API Worker / Engine Worker / D1 原样，Pages 仅作为可删除、可替换的入口层。

## 为什么现在不购买域名

- 用户明确要求先实现零成本部署、避免额外支出。
- 当前阶段重点是验证产品与后端链路；域名不是业务代码依赖，入口层已与业务解耦。
- 购买域名只解决地址所有权与长期稳定性，不改变 API 协议、D1 或 Android 业务；未来可单独评估按需购买。
- 先不买域名可以避免过早锁定 DNS/备案/注册商选择；迁移成本集中在入口资源配置与一个 Android 配置项。

## 为什么选择 Pages + Service Binding

优点：

1. **零成本 HTTPS**：Cloudflare Pages 免费提供 `*.pages.dev` 与自动证书，无需信用卡、无需购买域名。
2. **不是反向代理**：Service Binding 是 Cloudflare 原生 Worker 内部调用，不经过公网 `workers.dev`，不增加第三方代理，也不会把业务代码复制到入口层。
3. **保留现有资源**：API Worker 仍是唯一业务与认证边界；D1、Cron、Workers AI、Engine Worker 不变；D1 数据与已有 token 不受影响。
4. **实现小且可替换**：入口层只有一个约 30 行的 `_worker.js` 和一份 Pages 配置；未来迁移只需换入口并更新 Android 一个配置项。
5. **请求语义完整**：直接返回 `env.API.fetch(request)`，保留方法、路径、查询串、请求头、请求体、流式响应、状态码、响应头与错误体；入口层不缓存用户/动态数据。
6. **国内实测可用（有条件）**：2026-12-28 在国内宽带 WLAN IPv4 与中国移动 LTE IPv4 下 DNS、TLS、核心 API 与真机 Release App 均可用；详见架构文档第 8 节。

代价/限制：

- `*.pages.dev` 无 SLA，国内长期可用性存在不确定性。
- 当前中国移动 LTE 到 Cloudflare IPv6 出现 TLS 重置；OkHttp 实测可回退 IPv4，但增加延迟，且不可保证所有设备/运营商一致。
- Pages Functions 与 Workers 共享免费请求额度；Service Binding 是否重复计入请求数官方未明确，保守按 50,000 API 调用/天估算。
- 业务层目前没有 CORS，入口层也不添加（Android 原生不需要）；Web 客户端需未来在业务层统一实现。

## 为什么不使用 `workers.dev`

- 2026-12-27/28 调研与实测：当前国内网络对 `*.workers.dev` 出现 DNS 污染（返回非 Cloudflare 假 IP）与直接 HTTPS TLS 握手失败，真机 DNS 解析失败。
- 继续使用 `workers.dev` 会导致 Android 国内用户无法稳定连接；因此仅保留其默认地址，不作为生产入口，也不通过 HTTP 降级绕过。

## 为什么不选择其他免费入口

| 备选 | 未选原因（2026-12-27/28 调研与实测） |
| --- | --- |
| Cloudflare Tunnel 临时隧道 (`trycloudflare.com`) | 临时随机地址、需本地机器常驻、无长期稳定性；命名隧道需要自有域名 |
| 自有域名 + Cloudflare | 需购买域名，用户当前明确不购买；不是零成本 |
| `eu.org` 免费域名 | 志愿者人工审批数天至数周、无 SLA，当前尚未获批；作为未来升级路径保留 |
| `is-a.dev` 等免费子域 | 需 GitHub PR/审核，NS 委派限制较多；不可作为立即生效入口 |
| Vercel (`vercel.app`) | 当前网络 DNS 污染/连接重置，真机 DNS 失败 |
| Netlify / Render / Koyeb | 免费计划额度紧、函数超时/冷启动/休眠，或需代理部署；不适合作为即时 API 前门 |
| Deno Deploy / Val Town / Fly.io / `*.ts.net` | 中国网络可达性不稳定、项目子域未验证或服务即将关停，长期风险高 |
| ngrok / localhost.run | 依赖本地进程/主机在线、随机临时地址、免费限制与稳定性不足 |
| GitHub Pages / js.org / `sslip.io` | 仅适合静态站点/无原生 API 代理能力或证书/控制权不适合 |
| 腾讯 EdgeOne Pages | 需额外腾讯云账号，边缘函数通过 `fetch` 代理而非原生绑定，出站到 Cloudflare 待验证；调研显示 `edgeone.app` 国内可达、免费额度较宽，保留为备用入口 |
| 把 API 业务代码搬入 Pages Functions | 重复代码、增加维护和安全风险，违背“Pages 仅入口、Worker 保留业务”的约束 |

## 迁移时哪些模块不能改

迁移入口时，以下内容必须保持稳定，只替换入口资源/DNS/TLS 与 Android 集中配置：

- API 协议：`/v1/*` 路径、方法、查询参数、响应包络 `{data, meta}` / `{error}`、错误码、认证 `Authorization: Bearer ...`、匿名 token 格式与过期规则。
- 业务代码：`backend/packages/adapters/src/http-app.ts`、`api-store.ts`、`storage.ts`、`db.ts` 的业务处理逻辑；`backend/apps/api-worker/src/index.ts` 的 Handler 装配。
- 数据层：D1 `gitnote-db` 的表结构、迁移、用户/会话/收藏/偏好/内容数据；不因迁移重置用户或 token。
- Engine：`backend/apps/engine-worker`、Cron、Workers AI、`ENGINE_SECRET`/`GITHUB_TOKEN` secret 名称与 Engine 逻辑。
- Android：`ApiClient` 网络层与统一 `BuildConfig.API_BASE_URL` 读取方式；Release `ALLOW_API_BASE_OVERRIDE=false` 约束；不得在页面/Repository 散落域名。
- 入口层职责边界：Pages 函数继续保持“固定 Service Binding 通用转发”；不要将业务逻辑、缓存、鉴权或密钥放入入口层。

## 当前已知缺陷

1. 中国移动 LTE IPv6 到 Cloudflare TLS 重置；OkHttp 回退 IPv4 可用但延迟增加。
2. 当前入口域名为 pwdns 免费子域 `gitnote.pwapi.cn`，无 SLA、可能被回收，且平台条款限制商业用途/不提供备案；Cloudflare 边缘仍经 SEA 节点，延迟约 0.7–1.7s，其他运营商与长期稳定性待验证。
3. 真机 Wi-Fi `S-GDPI`（IPv4）已补测通过；仍缺 Android 10~11 低端真机、多台真机/其他运营商与长期稳定性验证。
4. 无公共 CORS；`OPTIONS` 返回业务层 404 且无 CORS 头（Android 不受影响）。
5. 免费额度共享与 Service Binding 计数口径未确认，保守按 50,000 API 调用/天估算。
6. 未实现公网限流、R2 未启用（既有状态）；`staging` 仅预留构建类型/地址，无 Staging 后端。
7. Pages production 之外未配置 preview Service Binding，不要把 preview 当生产。
8. Release 0.1.0（versionCode 1）仍未混淆；应用图标已采用 GitHub 风格 04 黑白猫脸徽章（生成资料见 `design/app-icons/`）。

## 何时升级/重新评估

出现以下任一情况时触发入口升级（迁移到 `eu.org`、自有域名、EdgeOne 或其他 CDN/HTTPS 入口）：

- `eu.org` 申请获批，或决定购买自有域名。
- 国内多运营商/多地区实测不稳定、IPv6 问题扩散、延迟不可接受或需要 SLA。
- 每日请求接近免费额度（保守 50,000 API 调用/天）或需要公网限流、Web CORS、专属证书。
- Cloudflare Pages 政策/免费额度变化、产品弃用，或安全审计要求自有域名。
- 需要更完善的 IPv6/中国节点覆盖（例如腾讯 EdgeOne 验证通过）。

## 结果

- 当前以零成本提供可用的 HTTPS API 入口：`https://gitnote.pwapi.cn`（pwdns 免费子域 CNAME -> Cloudflare Pages `gitnote-api-edge.pages.dev`，后者保留为回退）；pwdns 无 SLA、条款禁止商用/可能回收且无备案，长期仍建议迁移到 `eu.org` 或自有域名。
- 现有业务、D1 数据与 Engine 任务保持正常；Android Release 使用集中配置的 HTTPS 地址并已完成真机核心流程验证。
- 入口可替换，后续迁移只需按 [API-ENTRY-ARCHITECTURE.md](./API-ENTRY-ARCHITECTURE.md) 第 12 节更新入口资源与 `android/api-endpoints.properties`，无需重写业务。
