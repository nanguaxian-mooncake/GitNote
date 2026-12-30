import type { ReadmePayload } from './github.ts';
import { detectReadmeLanguage, extractChineseReadmeLinkPaths, pickNativeChineseReadmePath } from '../../engine-core/src/readme.ts';
import type { ReadmeLanguage } from '../../engine-core/src/readme.ts';

export interface ReadmeTreeEntry {
  name?: string;
  path?: string;
  type?: string;
}

export interface ReadmeDocumentClient {
  getReadme(owner: string, name: string): Promise<ReadmePayload | null>;
  listRootContents?(owner: string, name: string, ref?: string | null): Promise<ReadmeTreeEntry[]>;
  getFile?(owner: string, name: string, path: string, ref?: string | null): Promise<ReadmePayload | null>;
}

export interface LoadedReadmeDocuments {
  primary: ReadmePayload | null;
  primaryLanguage: ReadmeLanguage;
  nativeZh: { path: string | null; sha: string | null; text: string } | null;
}

/**
 * Fetch the default README and, when it is not Chinese, look for a repository-provided
 * Chinese README (e.g. README.zh-CN.md) so native Chinese can be preferred over translation.
 */
export async function loadReadmeDocuments(
  github: ReadmeDocumentClient,
  owner: string,
  name: string,
  branch?: string | null,
): Promise<LoadedReadmeDocuments> {
  const primary = await github.getReadme(owner, name);
  const primaryText = primary?.text ?? '';
  const primaryLanguage = detectReadmeLanguage(primaryText).language;

  if (primaryText && primaryLanguage === 'zh') {
    return {
      primary,
      primaryLanguage,
      nativeZh: { path: primary?.path ?? null, sha: primary?.sha ?? null, text: primaryText },
    };
  }

  let nativeZh: LoadedReadmeDocuments['nativeZh'] = null;
  if (github.getFile) {
    const linkedPaths = extractChineseReadmeLinkPaths(primaryText, {
      owner,
      repo: name,
      primaryPath: primary?.path ?? 'README.md',
    });
    let rootPaths: string[] = [];
    if (github.listRootContents) {
      try {
        const entries = await github.listRootContents(owner, name, branch ?? undefined);
        rootPaths = entries
          .filter((entry) => !entry.type || entry.type === 'file')
          .map((entry) => entry.path ?? entry.name ?? '')
          .filter(Boolean);
      } catch {
        // Native README discovery is best-effort; the default README remains usable.
      }
    }
    const linkedCandidates = [...new Set(linkedPaths)]
      .filter((path) => path !== primary?.path)
      .map((path, index) => ({
        path,
        index,
        traditional: /zh[-_.]?(?:tw|hk|mo|hant)/i.test(path) ? 1 : 0,
      }))
      .sort((a, b) => a.traditional - b.traditional || a.index - b.index)
      .map((entry) => entry.path);
    const rootCandidate = pickNativeChineseReadmePath(rootPaths);
    const candidates = [...new Set([...linkedCandidates, ...(rootCandidate && rootCandidate !== primary?.path ? [rootCandidate] : [])])];
    for (const candidatePath of candidates) {
      try {
        const file = await github.getFile(owner, name, candidatePath, branch ?? undefined);
        if (file?.text && detectReadmeLanguage(file.text).language === 'zh') {
          nativeZh = { path: file.path ?? candidatePath, sha: file.sha ?? null, text: file.text };
          break;
        }
      } catch {
        // Fetching the candidate is best-effort; fall back to the default README.
      }
    }
  }

  return { primary, primaryLanguage, nativeZh };
}
