import type { AiContentInput, AiContentOutput, GitHubRepo } from '../../domain/src/types.ts';

function isoOrNull(ms: number | null | undefined): string | null {
  return ms ? new Date(ms).toISOString() : null;
}

export function buildAiContentInput(args: {
  repo: {
    full_name: string;
    description: string | null;
    homepage: string | null;
    language: string | null;
    topics: string[];
    license_spdx: string | null;
    stars: number;
    forks: number;
    repo_created_at: number | null;
    repo_pushed_at: number | null;
    archived: boolean;
    default_branch: string;
  };
  readmeExcerpt: string;
  readmeHeadings?: string[];
  releases: { tag: string; name: string | null; body: string | null }[];
  filesSummary?: string[];
  imageNotes?: string[];
  categoryHint?: string;
}): AiContentInput {
  const releaseExcerpt = args.releases
    .slice(0, 3)
    .map((release) => `### ${release.tag}${release.name ? ` ${release.name}` : ''}\n${release.body ?? ''}`)
    .join('\n')
    .slice(0, 1200);
  return {
    repo: {
      full_name: args.repo.full_name,
      description: args.repo.description,
      homepage: args.repo.homepage,
      language: args.repo.language,
      topics: args.repo.topics,
      license_spdx: args.repo.license_spdx,
      stars: args.repo.stars,
      forks: args.repo.forks,
      created_at: isoOrNull(args.repo.repo_created_at),
      pushed_at: isoOrNull(args.repo.repo_pushed_at),
      archived: args.repo.archived,
      default_branch: args.repo.default_branch,
    },
    readme_excerpt: args.readmeExcerpt.slice(0, 5000),
    readme_headings: (args.readmeHeadings ?? []).slice(0, 40),
    release_excerpt: releaseExcerpt,
    files_summary: (args.filesSummary ?? []).slice(0, 30),
    image_notes: (args.imageNotes ?? []).slice(0, 10),
    category_hint: args.categoryHint ?? 'developer-tools',
  };
}

export function renderRepoSummaryForTemplate(repo: Pick<GitHubRepo, 'name' | 'description' | 'language' | 'stargazers_count'>): string {
  const desc = repo.description?.trim() || '暂无描述';
  const lang = repo.language ?? '多种语言';
  return `${repo.name} 是一个使用 ${lang} 的开源项目，当前约 ${repo.stargazers_count} Star。仓库描述：${desc}`;
}

export type { AiContentOutput };
