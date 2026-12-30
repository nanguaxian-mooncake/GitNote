import type { Db } from './db.ts';
import { enqueueTask } from './storage.ts';

export const README_NATIVE_REVALIDATION_CUTOFF_MS = Date.UTC(2026, 11, 31, 0, 0, 0);
const README_REVALIDATE_VERSION = 'v3';

export async function scheduleReadmeRevalidation(
  db: Db,
  now: number = Date.now(),
  options: { limit?: number } = {},
): Promise<{ candidates: number; enqueued: number }> {
  const limit = Math.max(0, Math.min(Math.trunc(options.limit ?? 2), 20));
  if (limit === 0) return { candidates: 0, enqueued: 0 };
  const rows = (await db
    .prepare(
      `SELECT r.full_name, r.full_name_lower
       FROM repositories r
       WHERE r.deleted_at IS NULL
         AND r.readme_native_zh_path IS NULL
         AND (r.readme_markdown_updated_at IS NULL OR r.readme_markdown_updated_at < ?)
         AND EXISTS (
           SELECT 1 FROM project_contents pc
           WHERE pc.repo_id = r.id AND pc.status = 'approved'
         )
         AND NOT EXISTS (
           SELECT 1 FROM collection_tasks ct
           WHERE ct.task_type = 'README_REVALIDATE' AND ct.target_key = r.full_name_lower
         )
       ORDER BY
         EXISTS (SELECT 1 FROM featured_entries fe WHERE fe.repo_id = r.id) DESC,
         CASE WHEN r.readme_markdown_updated_at IS NULL THEN 0 ELSE 1 END,
         COALESCE(r.readme_markdown_updated_at, 0) DESC,
         r.full_name_lower ASC
       LIMIT ?`,
    )
    .bind(README_NATIVE_REVALIDATION_CUTOFF_MS, limit)
    .all<{ full_name: string; full_name_lower: string }>()).results;

  let enqueued = 0;
  for (const row of rows) {
    const result = await enqueueTask(
      db,
      {
        taskType: 'README_REVALIDATE',
        targetType: 'repo',
        targetKey: row.full_name_lower,
        payload: { full_name: row.full_name },
        priority: 1,
        maxAttempts: 4,
        idempotencyKey: `readme-revalidate:${row.full_name_lower}:${README_REVALIDATE_VERSION}`,
      },
      now,
    );
    if (result.enqueued) enqueued++;
  }
  return { candidates: rows.length, enqueued };
}
