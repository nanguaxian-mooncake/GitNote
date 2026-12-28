// Local-only Phase 0 probe for Cloudflare D1 behaviour. Not production code.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/probe") {
      return new Response("GitNote worker probe. GET /probe\n");
    }
    const db = env.DB;
    const results = {};
    const time = async (name, fn) => {
      const start = performance.now();
      try {
        results[name] = { ok: true, ms: +(performance.now() - start).toFixed(2), data: await fn() };
      } catch (error) {
        results[name] = { ok: false, ms: +(performance.now() - start).toFixed(2), error: String(error && error.message ? error.message : error) };
      }
    };

    await time("fts5_search", async () => {
      const { results: rows } = await db
        .prepare("SELECT r.id, r.owner, r.name, bm25(repositories_fts) AS rank FROM repositories_fts JOIN repositories r ON r.id = repositories_fts.rowid WHERE repositories_fts MATCH ? ORDER BY rank LIMIT 5")
        .bind("ai")
        .all();
      return rows;
    });

    await time("fk_cascade_delete", async () => {
      await db.batch([
        db.prepare("DELETE FROM repositories WHERE owner = 'probe' AND name = 'cascade-demo'"),
        db.prepare("INSERT INTO repositories (id, owner, name, description, stars) VALUES (9001, 'probe', 'cascade-demo', 'cascade delete demo ai', 10)"),
        db.prepare("INSERT INTO project_contents (repo_id, locale, title, summary) VALUES (9001, 'zh-CN', 't', 's')"),
      ]);
      const before = await db.prepare("SELECT COUNT(*) AS n FROM project_contents WHERE repo_id = 9001").first();
      await db.prepare("DELETE FROM repositories WHERE id = 9001").run();
      const after = await db.prepare("SELECT COUNT(*) AS n FROM project_contents WHERE repo_id = 9001").first();
      return { before: before.n, after: after.n };
    });

    await time("fk_violation_rejected", async () => {
      try {
        await db.prepare("INSERT INTO project_contents (repo_id, locale, title, summary) VALUES (999999, 'zh-CN', 't', 's')").run();
        return { rejected: false };
      } catch (error) {
        return { rejected: true, error: String(error.message || error) };
      }
    });

    await time("upsert_returning", async () => {
      const row = await db
        .prepare("INSERT INTO repositories (id, owner, name, description, stars) VALUES (9002, 'probe', 'upsert-demo', 'v1', 1) ON CONFLICT(owner, name) DO UPDATE SET stars = excluded.stars, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') RETURNING id, owner, name, stars")
        .first();
      return row;
    });

    await time("task_claim_returning", async () => {
      await db.prepare("DELETE FROM collection_tasks WHERE task_type = 'probe_claim'").run();
      await db.batch([
        db.prepare("INSERT INTO collection_tasks (task_type, priority) VALUES ('probe_claim', 1)"),
        db.prepare("INSERT INTO collection_tasks (task_type, priority) VALUES ('probe_claim', 5)"),
      ]);
      const claimed = await db
        .prepare("UPDATE collection_tasks SET status = 'running', attempts = attempts + 1, lease_until = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+5 minutes') WHERE id = (SELECT id FROM collection_tasks WHERE task_type = 'probe_claim' AND status = 'pending' AND next_run_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ORDER BY priority DESC, created_at ASC LIMIT 1) RETURNING id, task_type, priority, status, attempts")
        .first();
      return claimed;
    });

    await time("json_functions", async () => {
      const row = await db
        .prepare("SELECT json_extract(?, '$.a') AS a, (SELECT COUNT(*) FROM json_each(?)) AS n, json_group_array(value) AS arr FROM json_each(?)")
        .bind('{"a":1}', '["x","y"]', '["x","y"]')
        .first();
      return row;
    });

    await time("window_function", async () => {
      const { results: rows } = await db
        .prepare("SELECT owner, name, ROW_NUMBER() OVER (PARTITION BY owner ORDER BY stars DESC) AS rn FROM repositories WHERE owner = 'probe' ORDER BY rn")
        .all();
      return rows;
    });

    await time("like_50_byte_pattern", async () => {
      const short = "probe";
      const long = "x".repeat(60);
      const a = await db.prepare("SELECT COUNT(*) AS n FROM repositories WHERE name LIKE ?").bind("%" + short + "%").first();
      let longResult;
      try {
        const b = await db.prepare("SELECT COUNT(*) AS n FROM repositories WHERE name LIKE ?").bind("%" + long + "%").first();
        longResult = { accepted: true, n: b.n };
      } catch (error) {
        longResult = { accepted: false, error: String(error.message || error) };
      }
      return { shortCount: a.n, longPattern: longResult };
    });

    return Response.json(results);
  },
};
