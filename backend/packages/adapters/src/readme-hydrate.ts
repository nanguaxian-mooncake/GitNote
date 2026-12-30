import type { Db } from './db.ts';
import type { ReadmeDocumentClient } from './readme-documents.ts';
import { loadReadmeDocuments } from './readme-documents.ts';
import { getRepositoryById, updateRepositoryReadme } from './storage.ts';
import type { RepoRow } from './storage.ts';
import { detectReadmeLanguage, parseReadmeSafe } from '../../engine-core/src/readme.ts';
import { sha256Hex } from '../../domain/src/id.ts';

export async function hydrateRepositoryReadme(
  db: Db,
  github: ReadmeDocumentClient,
  repo: RepoRow,
  now: number,
): Promise<RepoRow> {
  const docs = await loadReadmeDocuments(github, repo.owner_login, repo.name, repo.default_branch);
  const text = docs.primary?.text ?? '';
  const parsed = parseReadmeSafe(text, { owner: repo.owner_login, repo: repo.name, branch: repo.default_branch });
  const sha = await sha256Hex(docs.primary?.sha || text);
  const nativeZhMarkdown = docs.nativeZh?.text ?? null;
  const nativeZhSha = docs.nativeZh ? await sha256Hex(docs.nativeZh.sha || docs.nativeZh.text) : null;
  await updateRepositoryReadme(
    db,
    repo.id,
    {
      sha256: sha,
      excerpt: parsed.excerpt,
      path: docs.primary?.path ?? repo.readme_path,
      bytes: parsed.bytes,
      markdown: text,
      language: docs.primaryLanguage,
      nativeZhPath: docs.nativeZh?.path ?? null,
      nativeZhMarkdown,
      nativeZhSha256: nativeZhSha,
      markdownUpdatedAt: now,
    },
    now,
  );
  const refreshed = await getRepositoryById(db, repo.id);
  return (
    refreshed ?? {
      ...repo,
      readme_sha256: sha,
      readme_excerpt: parsed.excerpt,
      readme_path: docs.primary?.path ?? repo.readme_path,
      readme_bytes: parsed.bytes,
      readme_markdown: text,
      readme_language: docs.primaryLanguage,
      readme_native_zh_path: docs.nativeZh?.path ?? null,
      readme_native_zh_markdown: nativeZhMarkdown,
      readme_native_zh_sha256: nativeZhSha,
      readme_markdown_updated_at: now,
    }
  );
}

export function fallbackReadmeLanguage(markdown: string): string {
  return detectReadmeLanguage(markdown).language;
}
