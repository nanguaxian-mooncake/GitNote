import type { ReadmePayload } from './github.ts';
import { detectReadmeLanguage, extractChineseReadmeLinkPaths, rankNativeChineseReadmePaths } from '../../engine-core/src/readme.ts';
import type { ReadmeLanguage } from '../../engine-core/src/readme.ts';

export interface ReadmeTreeEntry {
  name?: string;
  path?: string;
  type?: string;
}

export interface ReadmeDocumentClient {
  getReadme(owner: string, name: string): Promise<ReadmePayload | null>;
  listRootContents?(owner: string, name: string, ref?: string | null): Promise<ReadmeTreeEntry[]>;
  listTree?(owner: string, name: string, ref?: string | null): Promise<ReadmeTreeEntry[]>;
  getFile?(owner: string, name: string, path: string, ref?: string | null): Promise<ReadmePayload | null>;
}

export interface LoadedReadmeDocuments {
  primary: ReadmePayload | null;
  primaryLanguage: ReadmeLanguage;
  nativeZh: { path: string | null; sha: string | null; text: string } | null;
}

const TRADITIONAL_CHINESE_PATH_RE = /(?:^|[._\-/\s])(?:zh[-_.]?(?:tw|hk|mo|hant)|cht|tw|hk|mo)(?=$|[._\-/\s])/i;

function isRetryableDiscoveryError(error: unknown): boolean {
  const candidate = error as { rateLimited?: boolean; status?: number } | null;
  if (!candidate) return false;
  return Boolean(candidate.rateLimited) || candidate.status === 0 || candidate.status === 408 || (typeof candidate.status === 'number' && candidate.status >= 500);
}

function sortTraditionalLast(paths: string[]): string[] {
  return paths
    .map((path, index) => ({ path, index, traditional: TRADITIONAL_CHINESE_PATH_RE.test(path) ? 1 : 0 }))
    .sort((a, b) => a.traditional - b.traditional || a.index - b.index)
    .map((entry) => entry.path);
}

function filePaths(entries: ReadmeTreeEntry[]): string[] {
  return entries
    .filter((entry) => !entry.type || entry.type === 'file' || entry.type === 'blob')
    .map((entry) => entry.path ?? entry.name ?? '')
    .filter(Boolean);
}

/**
 * Fetch the default README and, when it is not Chinese, look for a repository-provided
 * Chinese README (linked from the primary README, listed at the root, or in a dedicated
 * localized docs/i18n directory discovered through the repository tree).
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
    const linkedPaths = sortTraditionalLast(
      [...new Set(extractChineseReadmeLinkPaths(primaryText, {
        owner,
        repo: name,
        primaryPath: primary?.path ?? 'README.md',
      }))].filter((path) => path !== primary?.path),
    );
    const tried = new Set<string>();
    const tryCandidates = async (paths: string[]): Promise<LoadedReadmeDocuments['nativeZh']> => {
      for (const candidatePath of paths) {
        if (!candidatePath || candidatePath === primary?.path || tried.has(candidatePath)) continue;
        tried.add(candidatePath);
        try {
          const file = await github.getFile!(owner, name, candidatePath, branch ?? undefined);
          if (file?.text && detectReadmeLanguage(file.text).language === 'zh') {
            return { path: file.path ?? candidatePath, sha: file.sha ?? null, text: file.text };
          }
        } catch (error) {
          if (isRetryableDiscoveryError(error)) throw error;
        }
      }
      return null;
    };

    nativeZh = await tryCandidates(linkedPaths);
    if (nativeZh) return { primary, primaryLanguage, nativeZh };

    if (github.listRootContents) {
      try {
        const entries = await github.listRootContents(owner, name, branch ?? undefined);
        const rootCandidates = rankNativeChineseReadmePaths(filePaths(entries)).filter((path) => path !== primary?.path);
        nativeZh = await tryCandidates(rootCandidates);
        if (nativeZh) return { primary, primaryLanguage, nativeZh };
      } catch (error) {
        if (isRetryableDiscoveryError(error)) throw error;
      }
    }

    if (github.listTree) {
      try {
        const entries = await github.listTree(owner, name, branch ?? undefined);
        const treeCandidates = rankNativeChineseReadmePaths(filePaths(entries))
          .filter((path) => path !== primary?.path)
          .slice(0, 8);
        nativeZh = await tryCandidates(treeCandidates);
      } catch (error) {
        const status = (error as { status?: number } | null)?.status;
        if (isRetryableDiscoveryError(error) && status !== 0) throw error;
      }
    }
  }

  return { primary, primaryLanguage, nativeZh };
}
