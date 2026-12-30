import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractProjectContent, PROJECT_EXTRACTION_VERSION } from '../packages/engine-core/src/project-extract.ts';
import { buildSearchDocumentFields } from '../packages/engine-core/src/search.ts';
import { CATEGORY_BY_SLUG, SCHEMA_VERSION } from '../packages/domain/src/config.ts';

const apply = process.argv.includes('--apply');
const sampleArg = process.argv.find((arg: string) => arg.startsWith('--sample='));
const sample = sampleArg ? Number(sampleArg.split('=')[1]) : 0;
const root = resolve(import.meta.dirname, '..');
const workDir = resolve(root, '.tmp/backfill-rules');
mkdirSync(workDir, { recursive: true });

function runWrangler(args: string[]): string {
  return execFileSync(process.execPath, [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
  });
}

const sql = `SELECT r.id AS repo_id, r.full_name, r.description, r.homepage, r.language, r.topics_json,
  r.default_branch, r.readme_path, r.readme_language, r.readme_sha256, r.readme_excerpt,
  r.readme_markdown, r.readme_native_zh_path, r.readme_native_zh_markdown, r.readme_native_zh_sha256,
  c.id AS content_id, c.category_slug, c.topics_json AS existing_topics_json
  FROM repositories r JOIN project_contents c ON c.repo_id = r.id AND c.status = 'approved'
  WHERE r.deleted_at IS NULL ORDER BY r.full_name LIMIT ${sample > 0 ? sample : 10000}`;

let rows: any[];
const cachePath = resolve(workDir, sample > 0 ? `rows-sample-${sample}.json` : 'rows.json');
if (existsSync(cachePath) && !process.argv.includes('--refresh')) {
  const parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
  rows = parsed[0].results;
} else {
  console.log('Querying production project_contents...');
  const out = runWrangler(['d1', 'execute', 'gitnote-db', '--remote', '--json', '--command', sql]);
  const parsed = JSON.parse(out);
  rows = parsed[0].results;
  writeFileSync(cachePath, JSON.stringify(parsed), 'utf8');
}
console.log(`Rows: ${rows.length}`);

function q(value: string | null | undefined): string {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

const now = Date.now();
const statements: string[] = [];
let changed = 0;
const stats = { rows: rows.length, noSummary: 0, withHighlights: 0, withFeatures: 0, nativeZh: 0 };
for (const row of rows) {
  const topics = JSON.parse(row.topics_json || '[]');
  const extracted = extractProjectContent({
    repo: {
      full_name: row.full_name,
      description: row.description,
      homepage: row.homepage,
      language: row.language,
      topics,
      default_branch: row.default_branch,
    },
    readmeMarkdown: row.readme_markdown || row.readme_excerpt || '',
    readmePath: row.readme_path,
    readmeLanguage: row.readme_language,
    readmeSha256: row.readme_sha256,
    nativeZhMarkdown: row.readme_native_zh_markdown,
    nativeZhPath: row.readme_native_zh_path,
    categoryHint: row.category_slug,
  });
  if (!extracted.summary) stats.noSummary += 1;
  if (extracted.highlights.length > 0) stats.withHighlights += 1;
  if (extracted.features.length > 0) stats.withFeatures += 1;
  if (extracted.meta.used_native_zh) stats.nativeZh += 1;
  const contentTopics = JSON.parse(row.existing_topics_json || '[]');
  const category = CATEGORY_BY_SLUG[row.category_slug];
  const search = buildSearchDocumentFields({
    title_zh: extracted.title,
    tagline_zh: extracted.tagline,
    summary_zh: extracted.summary,
    full_name: row.full_name,
    category: category?.nameZh ?? row.category_slug,
    topics: contentTopics,
  });
  statements.push(
    `UPDATE project_contents SET title_zh=${q(extracted.title)}, tagline_zh=${q(extracted.tagline)}, summary_zh=${q(extracted.summary)}, features_json=${q(JSON.stringify(extracted.features))}, highlights_json=${q(JSON.stringify(extracted.highlights))}, use_cases_json='[]', audience_json='[]', evidence_json='[]', tech_stack_json=${q(JSON.stringify(extracted.techStack))}, reason_zh='', confidence=${extracted.confidence}, model_id=${q(PROJECT_EXTRACTION_VERSION)}, prompt_version=${q(PROJECT_EXTRACTION_VERSION)}, schema_version=${q(SCHEMA_VERSION)}, generation_mode='rules', degraded=0, fallback_reason=NULL, tokens_in=0, tokens_out=0, cost_micros=0, extraction_meta_json=${q(JSON.stringify(extracted.meta))}, updated_at=${now} WHERE id=${q(row.content_id)} AND status='approved';`,
  );
  statements.push(`UPDATE feed_pool SET title_zh=${q(extracted.title)}, tagline_zh=${q(extracted.tagline)}, updated_at=${now} WHERE repo_id=${q(row.repo_id)};`);
  statements.push(`DELETE FROM search_fts WHERE repo_id=${q(row.repo_id)};`);
  statements.push(`INSERT INTO search_fts (repo_id, title_zh, tagline_zh, summary_zh, full_name, search_tokens) VALUES (${q(row.repo_id)}, ${q(extracted.title)}, ${q(extracted.tagline)}, ${q(extracted.summary)}, ${q(row.full_name)}, ${q(search.search_tokens)});`);
  changed += 1;
}

const chunkSize = 25;
const files: string[] = [];
for (let i = 0; i < statements.length; i += chunkSize * 4) {
  const file = resolve(workDir, `part-${String(files.length + 1).padStart(3, '0')}.sql`);
  writeFileSync(file, statements.slice(i, i + chunkSize * 4).join('\n') + '\n', 'utf8');
  files.push(file);
}
console.log(JSON.stringify({ ...stats, changed, statements: statements.length, files: files.length, workDir }, null, 2));
if (!apply) {
  console.log('Dry-run only. Re-run with --apply to execute generated SQL via wrangler.');
  process.exit(0);
}
for (const file of files) {
  console.log(`Applying ${file} ...`);
  const out = runWrangler(['d1', 'execute', 'gitnote-db', '--remote', '-c', 'apps/api-worker/wrangler.jsonc', '--file', file]);
  const tail = out.trim().split('\n').slice(-2).join(' ');
  console.log(tail.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 300));
}
console.log('Backfill applied.');
