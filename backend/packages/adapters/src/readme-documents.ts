import type { ReadmePayload } from './github.ts';
import { detectReadmeLanguage, pickNativeChineseReadmePath } from '../../engine-core/src/readme.ts';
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
  if (github.listRootContents && github.getFile) {
    try {
      const entries = await github.listRootContents(owner, name, branch ?? undefined);
      const paths = entries
        .filter((entry) => !entry.type || entry.type === 'file')
        .map((entry) => entry.path ?? entry.name ?? '')
        .filter(Boolean);
      const candidatePath = pickNativeChineseReadmePath(paths);
      if (candidatePath && candidatePath !== primary?.path) {
        const file = await github.getFile(owner, name, candidatePath, branch ?? undefined);
        if (file?.text && detectReadmeLanguage(file.text).language === 'zh') {
          nativeZh = { path: file.path ?? candidatePath, sha: file.sha ?? null, text: file.text };
        }
      }
    } catch {
      // Native README discovery is best-effort; the default README remains usable.
    }
  }

  return { primary, primaryLanguage, nativeZh };
}
