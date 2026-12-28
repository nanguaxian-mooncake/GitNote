# worker-probe

Phase 0 本地 Cloudflare Worker + D1 能力验证（不部署、不访问远程云资源）。

## 运行

```bash
cd spikes/worker-probe
npx wrangler@latest d1 migrations apply gitnote-probe-db --local
npx wrangler@latest d1 execute gitnote-probe-db --local --file=seed.sql
npx wrangler@latest dev --port 8791 --ip 127.0.0.1
# 另开终端：
curl -s http://127.0.0.1:8791/probe
```

中文分词探针：

```bash
npx wrangler@latest d1 execute gitnote-probe-db --local --file=probe_zh.sql
npx wrangler@latest d1 execute gitnote-probe-db --local --file=probe_zh_query.sql --json
npx wrangler@latest d1 execute gitnote-probe-db --local --file=probe_bigram.sql --json
```

## 本地实测结果（wrangler 4.177.0 / workerd SQLite）

- 迁移 `0001_init.sql` 11 条命令执行成功（含 FTS5 虚表 + 触发器）。
- FTS5：`unicode61` 与 `bm25()` 可用；ASCII 检索正常。
- 中文分词：`unicode61` 对中文 2 字/4 字查询均 0 命中；`trigram` 3 字命中、2 字不命中、2 字符 ASCII 不命中；预先写入二元组 token 的 FTS5 列对 2 字中文与多字中文均可命中（2 字→1、4 字 AND→1、单字→0、`ai`→1）。
- 外键：级联删除生效（before 1 → after 0）；插入不存在父键被拒绝（`SQLITE_CONSTRAINT_FOREIGNKEY`）。
- `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`、子查询 + `UPDATE ... RETURNING` 任务认领（优先级 5 的任务被先认领）、JSON 函数、窗口函数均可用。
- LIKE/GLOB：50 字节 pattern 可用，62 字节 pattern 报 `LIKE or GLOB pattern too complex`。
- `GET /probe` 本地请求总耗时约 112ms（含本地 D1，不能代表线上 10ms CPU；线上 V-01/V-02 仍需部署实测）。

详细数据见 [../research/PHASE0_VALIDATION.md](../../research/PHASE0_VALIDATION.md)。

注意：`.wrangler/` 为本地生成的 D1 状态，已加入 `.gitignore`；不要提交真实 Cloudflare `database_id` 或 token。
