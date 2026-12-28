# github-probe

Phase 0 GitHub 未认证 API / 页面探针。只使用公共数据，不读取、不输出任何 Token。

## 运行

```bash
cd spikes/github-probe
node --use-system-ca probe.mjs
# 结果：results.json
```

本机 Node 24 默认证书校验报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`，需加 `--use-system-ca`；curl 对应加 `--ssl-no-revoke`。

## 实测摘要（2026-12-27，未认证）

- 限流头：core 60/小时、search 10/分钟（`x-ratelimit-resource` 区分）。
- Search qualifiers 生效：`stars:>5000 fork:false archived:false language:kotlin created:>2025-01-01 pushed:>=2026-01-01` 返回 33 个结果、`incomplete_results=false`；`topic:ai stars:>2000 fork:false archived:false pushed:>=2026-08-01` 返回 858 个结果。
- `/repos/{owner}/{repo}`：`watchers_count` 与 `stargazers_count` 相同（27260），真正的关注者为 `subscribers_count`（104），评分时不要误用 `watchers_count`。
- README API：base64 内容可解码；komi-store/komi-store README 含 31 个图片引用 / 9 个 host（相对路径需按下载地址解析）；excalidraw README 23 个图片引用中 21 个为徽章/图标，必须做强过滤。
- 仓库页面 `og:image` 可通过 HTML 抓取获得（页面约 360KB，耗时约 1.7s）；`https://opengraph.githubassets.com/1/{owner}/{repo}` 直接返回 PNG（约 70KB，200，`cache-control: public, max-age=21600, immutable`）。
- Trending HTML：`https://github.com/trending?since=daily` 200（约 554KB，耗时约 3.4s）；本次简单正则只匹配到 12 个 `Box-row` 且混入 `sponsors/explore`，说明必须写针对真实结构的解析与单测，并准备 Search API 兜底。
- Raw README：`https://raw.githubusercontent.com/{owner}/{repo}/HEAD/README.md` 200，带 `ETag` 与 `cache-control: max-age=300`，不占 API 配额。

脚本只做了少量请求；再次运行前请确认 Search API 配额（未认证 10 次/分钟），不要高频批量跑。
