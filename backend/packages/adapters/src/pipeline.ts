import type { GitHubRepo, ImageCandidate, SearchResultItem } from '../../domain/src/types.ts';
import { dayKeyUtc, msFromIso, nowMs } from '../../domain/src/time.ts';
import { sha256Hex } from '../../domain/src/id.ts';
import { PROMPT_VERSION, SCHEMA_VERSION } from '../../domain/src/config.ts';
import {
  applyBasicFilters,
  assessCandidateMetadata,
  assessRepoQuality,
  buildAiContentInput,
  buildContentFingerprint,
  buildTemplateContent,
  computeScores,
  extractMarkdownHeadings,
  inferCategorySlug,
  parseReadmeSafe,
  validateAiOutput,
} from '../../engine-core/src/index.ts';
import type { ScoreInputs } from '../../engine-core/src/index.ts';
import { quotaAllows } from '../../engine-core/src/quota.ts';
import type { AiProvider } from './ai.ts';
import { AiProviderError, TemplateProvider } from './ai.ts';
import type { GitHubClient, GitHubResource } from './github.ts';
import { GitHubError } from './github.ts';
import { loadReadmeDocuments } from './readme-documents.ts';
import type { Db } from './db.ts';
import {
  approveContent,
  claimTask,
  completeTask,
  enqueueTask,
  failTask,
  findContentByFingerprint,
  getAiUsageDay,
  getLatestSnapshotBefore,
  getQuotaState,
  finishDiscoveryRun,
  finishDiscoverySourceRun,
  finishTopicScanRun,
  getRepositoryById,
  getRepositoryByFullName,
  getScoringConfig,
  getSource,
  getLatestQualityScore,
  insertProjectContent,
  insertRepositorySnapshot,
  parseJson,
  reapExpiredTasks,
  recordAiUsage,
  recordQualityScore,
  recordRepositoryDiscovery,
  repoInputFromGitHub,
  replaceRepoImages,
  replaceRepositoryReleases,
  runCleanup,
  setCandidateEvaluation,
  startDiscoveryRun,
  updateRepositoryReadme,
  upsertContentTask,
  upsertRepository,
  upsertRepositoryTopics,
} from './storage.ts';
import { candidateMetadataFromGitHub } from '../../engine-core/src/quality.ts';
import { runDiscoveryHandler } from './discovery/registry.ts';
import type { RepoInput, RepoRow, TaskRow } from './storage.ts';

import { PipelineError } from './errors.ts';
export { PipelineError };

export interface EngineConfig {
  aiDailyBudgetMicros: number;
  aiDailyMaxRequests: number;
  autoApproveMinConfidence: number;
  maxImagesPerRepo: number;
}

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  aiDailyBudgetMicros: 500_000,
  aiDailyMaxRequests: 60,
  autoApproveMinConfidence: 0.7,
  maxImagesPerRepo: 5,
};

export interface ImageProbeOk {
  ok: boolean;
  reason?: string;
}

export interface EngineDeps {
  github: GitHubClient;
  providers: AiProvider[];
  templates?: TemplateProvider;
  now?: () => number;
  config?: Partial<EngineConfig>;
  imageValidator?: (url: string) => Promise<ImageProbeOk>;
  log?: (message: string) => void;
}

function resolveConfig(deps: EngineDeps): EngineConfig {
  return { ...DEFAULT_ENGINE_CONFIG, ...(deps.config ?? {}) };
}

function repoInputFromListItem(item: SearchResultItem, now: number): RepoInput {
  const spdx = item.license?.spdx_id && item.license.spdx_id !== 'NOASSERTION' ? item.license.spdx_id : null;
  return {
    github_id: item.id,
    owner_login: item.owner.login,
    name: item.name,
    full_name: item.full_name,
    html_url: item.html_url,
    description: item.description ?? null,
    homepage: item.homepage ?? null,
    language: item.language ?? null,
    license_spdx: spdx,
    license_name: item.license?.name ?? null,
    license_url: spdx ? `https://github.com/${item.full_name}/blob/${item.default_branch ?? 'main'}/LICENSE` : null,
    topics: item.topics ?? [],
    default_branch: item.default_branch ?? 'main',
    stars: item.stargazers_count,
    forks: item.forks_count,
    open_issues: item.open_issues_count,
    archived: item.archived,
    is_fork: item.fork,
    is_template: item.is_template ?? false,
    repo_created_at: msFromIso(item.created_at),
    repo_updated_at: msFromIso(item.updated_at),
    repo_pushed_at: msFromIso(item.pushed_at),
  };
}

function mapGithubError(error: unknown): unknown {
  if (error instanceof GitHubError) {
    const retryable = error.rateLimited || error.status === 0 || error.status === 408 || error.status >= 500;
    if (!retryable) return new PipelineError(error.message, { retryable: false });
    return new PipelineError(error.message, { retryable: true, retryAfterMs: error.retryAfterMs });
  }
  return error;
}

async function assertGithubQuota(db: Db, resource: GitHubResource, now: number): Promise<void> {
  const state = await getQuotaState(db, resource);
  if (!quotaAllows(state, resource, now)) {
    const until = state?.blocked_until && state.blocked_until > now ? state.blocked_until : state?.reset_at && state.reset_at > now ? state.reset_at : now + 60_000;
    throw new PipelineError(`GitHub ${resource} 配额/限流保护中，稍后重试`, { retryable: true, retryAfterMs: Math.max(1000, until - now) });
  }
}

async function handleDiscover(db: Db, task: TaskRow, deps: EngineDeps, now: number): Promise<Record<string, unknown>> {
  const payload = parseJson<Record<string, unknown>>(task.payload_json, {});
  const sourceId = typeof payload.source_id === 'string' ? payload.source_id : task.target_key ?? '';
  const isTopic = sourceId.startsWith('topic:');
  const source = !isTopic && sourceId ? await getSource(db, sourceId) : null;
  const sourceType = String(payload.source_type ?? source?.source_type ?? '');
  const baseParams: Record<string, unknown> = isTopic ? { topic: typeof payload.topic === 'string' ? payload.topic : sourceId.slice(6), max_pages: Number(payload.max_pages ?? 2) } : parseJson<Record<string, unknown>>(source?.params_json ?? '{}', {});
  const params: Record<string, unknown> = { ...baseParams, ...((payload.params as Record<string, unknown>) ?? {}) };
  const categoryHint = source?.category_slug ?? (typeof payload.category_slug === 'string' ? payload.category_slug : null);
  const page = Math.max(0, Number(payload.page ?? 0) || 0);
  const runId = `run_${task.id}_${task.attempts}`;
  const beforeCalls = (deps.github as unknown as { requestCount?: number }).requestCount ?? 0;
  await startDiscoveryRun(db, { id: runId, sourceId, sourceType, page, now });
  try {
    const result = await runDiscoveryHandler({
      db,
      github: deps.github,
      now,
      runId,
      sourceId,
      sourceType,
      source,
      payload,
      params,
      categoryHint,
      page,
    });
    const afterCalls = (deps.github as unknown as { requestCount?: number }).requestCount ?? 0;
    const apiCalls = result.apiCalls || Math.max(0, afterCalls - beforeCalls);
    await finishDiscoveryRun(db, runId, {
      status: 'succeeded',
      discovered: result.discovered,
      newRepos: result.newRepos,
      duplicates: result.duplicates,
      filtered: result.filtered,
      enqueued: result.enqueued,
      apiCalls,
      detail: result.detail,
      now,
    });
    if (isTopic) {
      const topic = typeof params.topic === 'string' ? params.topic : sourceId.slice(6);
      await finishTopicScanRun(db, topic, {
        ok: true,
        discovered: result.discovered,
        newRepos: result.newRepos,
        nextPage: result.nextPage ?? page,
        now,
      });
    } else if (source && sourceId) {
      await finishDiscoverySourceRun(db, sourceId, {
        ok: true,
        discovered: result.discovered,
        newRepos: result.newRepos,
        apiCalls,
        now,
      });
    }
    return { source_type: sourceType, ...result, api_calls: apiCalls };
  } catch (error) {
    const mapped = mapGithubError(error);
    const limited = error instanceof GitHubError && error.rateLimited;
    const message = mapped instanceof Error ? mapped.message : String(mapped);
    await finishDiscoveryRun(db, runId, {
      status: limited ? 'limited' : 'failed',
      errorCode: limited ? 'rate_limited' : 'discovery_failed',
      errorMessage: message,
      now,
    });
    if (isTopic) {
      const topic = typeof params.topic === 'string' ? params.topic : sourceId.slice(6);
      await finishTopicScanRun(db, topic, { ok: false, discovered: 0, newRepos: 0, nextPage: page, errorMessage: message, now });
    } else if (source && sourceId) {
      await finishDiscoverySourceRun(db, sourceId, { ok: false, discovered: 0, newRepos: 0, errorMessage: message, now });
    }
    throw mapped;
  }
}

function repoRowAsDetailLike(row: RepoRow): GitHubRepo {
  return {
    id: row.github_id,
    full_name: row.full_name,
    name: row.name,
    owner: { login: row.owner_login },
    html_url: row.html_url,
    description: row.description,
    homepage: row.homepage,
    language: row.language,
    license: row.license_spdx || row.license_name ? { spdx_id: row.license_spdx, name: row.license_name } : null,
    topics: parseJson<string[]>(row.topics_json, []),
    default_branch: row.default_branch,
    stargazers_count: row.stars,
    forks_count: row.forks,
    subscribers_count: row.subscribers,
    watchers_count: row.watchers,
    open_issues_count: row.open_issues,
    archived: Boolean(row.archived),
    fork: Boolean(row.is_fork),
    is_template: Boolean(row.is_template),
    created_at: row.repo_created_at ? new Date(row.repo_created_at).toISOString() : new Date(row.created_at).toISOString(),
    updated_at: row.repo_updated_at ? new Date(row.repo_updated_at).toISOString() : new Date(row.updated_at).toISOString(),
    pushed_at: row.repo_pushed_at ? new Date(row.repo_pushed_at).toISOString() : null,
  };
}

async function handleFetchRepo(db: Db, task: TaskRow, deps: EngineDeps, now: number): Promise<Record<string, unknown>> {
  const payload = parseJson<Record<string, unknown>>(task.payload_json, {});
  let existing: RepoRow | null = null;
  if (typeof payload.repo_id === 'string' && payload.repo_id) existing = await getRepositoryById(db, payload.repo_id);
  let owner = typeof payload.owner === 'string' ? payload.owner : '';
  let name = typeof payload.name === 'string' ? payload.name : '';
  if ((!owner || !name) && task.target_key && task.target_key.includes('/')) {
    const parts = task.target_key.split('/');
    owner = owner || parts[0]!;
    name = name || parts[1]!;
  }
  if ((!owner || !name) && existing) {
    owner = existing.owner_login;
    name = existing.name;
  }
  if (!owner || !name) throw new PipelineError('FETCH_REPO 任务缺少 owner/name', { retryable: false });
  if (!existing) existing = await getRepositoryByFullName(db, `${owner}/${name}`);
  if (existing?.deleted_at) return { skipped: 'deleted', repo_id: existing.id };

  await assertGithubQuota(db, 'github_core', now);
  let detail: GitHubRepo;
  try {
    detail = await deps.github.getRepo(owner, name);
  } catch (error) {
    throw mapGithubError(error);
  }
  const source = typeof payload.source === 'string' ? payload.source : existing?.source ?? 'manual';
  const sourceType = typeof payload.source_type === 'string' ? payload.source_type : source === 'manual' ? 'MANUAL' : source === 'github_search' ? 'MANUAL' : source.startsWith('similar:') ? 'SIMILAR_REPO' : source.startsWith('topic') ? 'SEARCH_TOPIC_TOP' : source === 'trending_daily' || source === 'trending_weekly' ? 'TRENDING_PAGE' : source === 'public_events' ? 'PUBLIC_EVENTS' : source;
  const basicFilter = applyBasicFilters(detail);
  const metadataAssessment = assessCandidateMetadata(candidateMetadataFromGitHub(detail, now), now);
  const detailInput = repoInputFromGitHub(detail, now);
  const upserted = await upsertRepository(db, detailInput, { source, now });
  const repoId = upserted.id;
  if (existing && source !== 'manual') {
    await recordRepositoryDiscovery(db, {
      repoId,
      sourceId: source,
      sourceType,
      runId: typeof payload.discovery_run_id === 'string' ? payload.discovery_run_id : null,
      now,
      isNew: upserted.isNew,
    });
  }
  if (detail.archived || !basicFilter.pass || basicFilter.isNonProject || basicFilter.needsReview || !metadataAssessment.pass) {
    const reasons = [...new Set([...basicFilter.reasons, ...metadataAssessment.reasons])];
    const archived = Boolean(detail.archived);
    await setCandidateEvaluation(db, repoId, {
      status: archived ? 'archived' : 'not_recommended',
      verdict: 'reject',
      score: metadataAssessment.score,
      version: 'rules-v1-meta',
      assessment: { stage: 'metadata', reasons, flags: metadataAssessment.flags },
      evaluatedAt: now,
      nextEvalAt: archived ? null : now + 14 * 86_400_000,
      now,
    });
    return { repo_id: repoId, skipped: 'filtered', reasons, eligibility: 'reject', eval_verdict: 'reject' };
  }

  const readmeDocs = await loadReadmeDocuments(deps.github, owner, name, detail.default_branch ?? 'main').catch((error) => {
    throw mapGithubError(error);
  });
  const readmePayload = readmeDocs.primary;
  const readmeText = readmePayload?.text ?? '';
  const parsedReadme = parseReadmeSafe(readmeText, { owner, repo: name, branch: detail.default_branch ?? 'main' });
  const readmeSha = await sha256Hex(readmePayload?.sha || readmeText);
  const nativeZhMarkdown = readmeDocs.nativeZh?.text ?? null;
  const nativeZhSha = readmeDocs.nativeZh ? await sha256Hex(readmeDocs.nativeZh.sha || readmeDocs.nativeZh.text) : null;
  await updateRepositoryReadme(
    db,
    repoId,
    {
      sha256: readmeSha,
      excerpt: parsedReadme.excerpt,
      path: readmePayload?.path ?? null,
      bytes: parsedReadme.bytes,
      markdown: readmeText,
      language: readmeDocs.primaryLanguage,
      nativeZhPath: readmeDocs.nativeZh?.path ?? null,
      nativeZhMarkdown,
      nativeZhSha256: nativeZhSha,
      markdownUpdatedAt: now,
    },
    now,
  );

  let releaseList: Awaited<ReturnType<GitHubClient['getReleases']>>;
  try {
    releaseList = await deps.github.getReleases(owner, name);
  } catch (error) {
    if (error instanceof GitHubError && !error.rateLimited && (error.status === 403 || error.status === 404)) releaseList = [];
    else throw mapGithubError(error);
  }
  const releasesResult = await replaceRepositoryReleases(db, repoId, releaseList, now);
  let contributors;
  try {
    contributors = await deps.github.getContributors(owner, name);
  } catch (error) {
    if (error instanceof GitHubError && !error.rateLimited && (error.status === 403 || error.status === 404 || error.status === 204)) {
      contributors = { count: 0, top: [] };
    } else {
      throw mapGithubError(error);
    }
  }
  await db
    .prepare('UPDATE repositories SET contributors_count = ?, top_contributors_json = ?, updated_at = ? WHERE id = ?')
    .bind(contributors.count, JSON.stringify(contributors.top), now, repoId)
    .run();

  const maxImages = resolveConfig(deps).maxImagesPerRepo;
  const candidates: ImageCandidate[] = [...parsedReadme.images];
  const ogUrl = await deps.github.getRepoOgImage(owner, name);
  if (ogUrl && !candidates.some((candidate) => candidate.url === ogUrl)) {
    let host = '';
    try {
      host = new URL(ogUrl).hostname;
    } catch {
      host = 'opengraph.githubassets.com';
    }
    candidates.push({ url: ogUrl, source_page: 'github_og', priority: 50, kind: 'banner', host });
  }
  candidates.sort((a, b) => a.priority - b.priority);
  const validate = deps.imageValidator ?? ((url: string) => deps.github.probeImage(url));
  const validCandidates: ImageCandidate[] = [];
  const seenUrls = new Set<string>();
  let imageChecks = 0;
  for (const candidate of candidates) {
    if (validCandidates.length >= maxImages) break;
    if (seenUrls.has(candidate.url)) continue;
    seenUrls.add(candidate.url);
    if (imageChecks >= maxImages + 3) break;
    imageChecks++;
    try {
      const probe = await validate(candidate.url);
      if (probe.ok) validCandidates.push(candidate);
    } catch {
      // invalid image candidates are skipped
    }
  }
  const imageResult = await replaceRepoImages(db, repoId, validCandidates, { licenseSpdx: detail.license?.spdx_id ?? null }, now);

  const sevenDaysAgo = now - 7 * 86_400_000;
  const snapshot7d = await getLatestSnapshotBefore(db, repoId, sevenDaysAgo);
  const topics = detailInput.topics ?? [];
  const categorySlug = inferCategorySlug({ categoryHint: typeof payload.category_hint === 'string' ? payload.category_hint : undefined, topics, language: detail.language });
  await upsertRepositoryTopics(db, repoId, [...topics, ...(detail.topics ?? [])], 'repo', categorySlug, now);
  const validImages = imageResult.generated ? 0 : validCandidates.length;
  const trendingLinks = await db
    .prepare("SELECT COUNT(*) AS n FROM repository_discovery_sources WHERE repo_id = ? AND source_type = 'TRENDING_PAGE' AND last_seen_at >= ?")
    .bind(repoId, sevenDaysAgo)
    .first<{ n: number }>();
  const trendingHits7d = Math.max(payload.trending ? 1 : 0, Number(trendingLinks?.n ?? 0));
  const scoreInputs: ScoreInputs = {
    stars: detail.stargazers_count,
    forks: detail.forks_count,
    contributors: contributors.count,
    releases12m: releasesResult.releases12m,
    pushedAt: msFromIso(detail.pushed_at),
    createdAt: msFromIso(detail.created_at),
    archived: detail.archived,
    readmeBytes: parsedReadme.bytes,
    readmeHeadings: parsedReadme.headings,
    hasInstall: parsedReadme.hasInstall,
    hasUsage: parsedReadme.hasUsage,
    hasFeatures: parsedReadme.hasFeatures,
    hasScreenshots: parsedReadme.hasScreenshots,
    hasDemo: parsedReadme.hasDemo,
    hasHomepage: Boolean(detail.homepage),
    hasDescription: Boolean(detail.description),
    hasTopics: topics.length > 0,
    hasLicense: Boolean(detail.license?.spdx_id || detail.license?.name),
    hasRelease: Boolean(releasesResult.latestTag),
    hasChangelog: parsedReadme.hasChangelog,
    hasDocs: parsedReadme.hasDocs,
    validImages,
    trendingHits7d,
    stars7dAgo: snapshot7d?.stars ?? null,
    sourceType: source,
    now,
  };
  const scoringConfig = await getScoringConfig(db);
  const score = computeScores(scoreInputs, scoringConfig);
  const assessment = assessRepoQuality({
    ...scoreInputs,
    forks: detail.forks_count,
    openIssues: detail.open_issues_count,
    isTemplate: Boolean(detail.is_template),
    isFork: Boolean(detail.fork),
    language: detail.language,
    topics,
    descriptionPresent: Boolean(detail.description),
    homepagePresent: Boolean(detail.homepage),
    licensePresent: Boolean(detail.license?.spdx_id || detail.license?.name),
    firstSeenAt: upserted.row.first_seen_at,
    starDelta7d: snapshot7d ? Math.max(0, detail.stargazers_count - snapshot7d.stars) : null,
  });
  const eligibility = assessment.eligibility;
  const lifecycle = detail.archived ? 'archived' : eligibility === 'emerging' ? 'emerging' : score.lifecycle;
  await recordQualityScore(
    db,
    {
      repoId,
      configVersion: score.configVersion,
      qualityScore: score.qualityScore,
      popularityScore: score.popularityScore,
      subScores: score.subScores,
      eligibility,
      inputs: scoreInputs as unknown as Record<string, unknown>,
      breakdown: { ...score.breakdown, reasons: assessment.reasons, assessment: { score: assessment.score, verdict: assessment.verdict, dimensions: assessment.dimensions, flags: assessment.flags, hiddenGem: assessment.hiddenGem } },
    },
    now,
  );
  await db.prepare('UPDATE repositories SET lifecycle = ?, updated_at = ? WHERE id = ?').bind(lifecycle, now, repoId).run();
  await insertRepositorySnapshot(
    db,
    repoId,
    {
      stars: detail.stargazers_count,
      forks: detail.forks_count,
      open_issues: detail.open_issues_count,
      releases_count: releasesResult.count,
      contributors_count: contributors.count,
      pushed_at: msFromIso(detail.pushed_at),
      latest_release_tag: releasesResult.latestTag,
    },
    now,
  );

  const poolRow = await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(repoId).first();
  const candidateStatus = eligibility === 'reject' ? 'not_recommended' : poolRow ? 'recommended' : 'qualified';
  await setCandidateEvaluation(db, repoId, {
    status: candidateStatus,
    verdict: assessment.verdict,
    score: assessment.score,
    version: assessment.version,
    assessment: {
      stage: 'detailed',
      score: assessment.score,
      dimensions: assessment.dimensions,
      flags: assessment.flags,
      hiddenGem: assessment.hiddenGem,
      reasons: assessment.reasons,
    },
    evaluatedAt: now,
    nextEvalAt: eligibility === 'reject' ? now + 14 * 86_400_000 : null,
    now,
  });

  let enqueuedAi = false;
  if (eligibility !== 'reject') {
    const aiTask = await enqueueTask(
      db,
      {
        taskType: 'AI_GENERATE',
        targetType: 'repo',
        targetKey: repoId,
        payload: { repo_id: repoId, candidate_status: candidateStatus },
        priority: eligibility === 'publish' || assessment.verdict === 'recommend' ? 6 : 5,
        idempotencyKey: `ai:${repoId}:${readmeSha.slice(0, 16)}:${releasesResult.latestTag ?? ''}:${dayKeyUtc(now)}`,
      },
      now,
    );
    enqueuedAi = aiTask.enqueued;
  }
  let enqueuedSimilar = false;
  const expandableSource = !['manual', 'github_search'].includes(source);
  if (eligibility !== 'reject' && assessment.verdict === 'recommend' && expandableSource && payload.expand_similar !== false) {
    const similarTask = await enqueueTask(
      db,
      {
        taskType: 'EXPAND_SIMILAR',
        targetType: 'repo',
        targetKey: repoId,
        payload: { repo_id: repoId },
        priority: 1,
        idempotencyKey: `similar:${repoId}:${dayKeyUtc(now)}`,
      },
      now,
    );
    enqueuedSimilar = similarTask.enqueued;
  }
  return {
    repo_id: repoId,
    full_name: detail.full_name,
    quality_score: score.qualityScore,
    popularity_score: score.popularityScore,
    lifecycle,
    eligibility,
    eval_verdict: assessment.verdict,
    eval_score: assessment.score,
    candidate_status: candidateStatus,
    reasons: assessment.reasons,
    readme_bytes: parsedReadme.bytes,
    images_count: imageResult.count,
    images_generated: imageResult.generated,
    releases_count: releasesResult.count,
    contributors_count: contributors.count,
    enqueued_ai: enqueuedAi,
    enqueued_similar: enqueuedSimilar,
  };
}

async function handleRefreshTracked(db: Db, task: TaskRow, deps: EngineDeps, now: number): Promise<Record<string, unknown>> {
  const payload = parseJson<Record<string, unknown>>(task.payload_json, {});
  const repoId = typeof payload.repo_id === 'string' ? payload.repo_id : task.target_key ?? '';
  const repo = repoId ? await getRepositoryById(db, repoId) : null;
  if (!repo) throw new PipelineError('REFRESH_TRACKED 找不到仓库', { retryable: false });
  if (repo.deleted_at) return { skipped: 'deleted', repo_id: repo.id };
  await assertGithubQuota(db, 'github_core', now);
  let detail: GitHubRepo;
  try {
    detail = await deps.github.getRepo(repo.owner_login, repo.name);
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) {
      await setCandidateEvaluation(db, repo.id, {
        status: 'archived',
        verdict: 'reject',
        version: 'rules-v2',
        assessment: { stage: 'refresh', reason: 'github_404' },
        evaluatedAt: now,
        nextEvalAt: null,
        now,
      });
      await db.batch([
        db.prepare('DELETE FROM feed_pool WHERE repo_id = ?').bind(repo.id),
        db.prepare('DELETE FROM search_fts WHERE repo_id = ?').bind(repo.id),
      ]);
      return { repo_id: repo.id, archived: true, reason: 'not_found' };
    }
    throw mapGithubError(error);
  }
  const upserted = await upsertRepository(db, repoInputFromGitHub(detail, now), { source: repo.source, now });
  const sevenDaysAgo = now - 7 * 86_400_000;
  const snapshot7d = await getLatestSnapshotBefore(db, repo.id, sevenDaysAgo);
  await insertRepositorySnapshot(
    db,
    repo.id,
    {
      stars: detail.stargazers_count,
      forks: detail.forks_count,
      open_issues: detail.open_issues_count,
      releases_count: repo.releases_count_12m,
      contributors_count: repo.contributors_count,
      pushed_at: msFromIso(detail.pushed_at),
      latest_release_tag: repo.latest_release_tag,
    },
    now,
  );
  const latestScore = await getLatestQualityScore(db, repo.id);
  const baseInputs = await scoreInputsFromRepo(db, { ...upserted.row, stars: detail.stargazers_count, forks: detail.forks_count, repo_pushed_at: msFromIso(detail.pushed_at), archived: detail.archived ? 1 : 0 }, now);
  const scoringConfig = await getScoringConfig(db);
  const nextInputs: ScoreInputs = {
    ...baseInputs,
    stars: detail.stargazers_count,
    forks: detail.forks_count,
    pushedAt: msFromIso(detail.pushed_at),
    createdAt: msFromIso(detail.created_at),
    archived: Boolean(detail.archived),
    stars7dAgo: snapshot7d?.stars ?? baseInputs.stars7dAgo ?? null,
    now,
  };
  const score = computeScores(nextInputs, scoringConfig);
  const assessment = assessRepoQuality({
    ...nextInputs,
    forks: detail.forks_count,
    openIssues: detail.open_issues_count,
    isTemplate: Boolean(detail.is_template),
    isFork: Boolean(detail.fork),
    language: detail.language,
    topics: parseJson<string[]>(detail.topics ? JSON.stringify(detail.topics) : repo.topics_json, []),
    descriptionPresent: Boolean(detail.description),
    homepagePresent: Boolean(detail.homepage),
    licensePresent: Boolean(detail.license?.spdx_id || detail.license?.name),
    firstSeenAt: repo.first_seen_at,
    starDelta7d: snapshot7d ? Math.max(0, detail.stargazers_count - snapshot7d.stars) : null,
  });
  const eligibility = assessment.eligibility;
  const lifecycle = detail.archived ? 'archived' : eligibility === 'emerging' ? 'emerging' : score.lifecycle;
  await recordQualityScore(
    db,
    {
      repoId: repo.id,
      configVersion: score.configVersion,
      qualityScore: score.qualityScore,
      popularityScore: score.popularityScore,
      subScores: score.subScores,
      eligibility,
      inputs: nextInputs as unknown as Record<string, unknown>,
      breakdown: { ...score.breakdown, reasons: assessment.reasons, assessment: { score: assessment.score, verdict: assessment.verdict, dimensions: assessment.dimensions, flags: assessment.flags, hiddenGem: assessment.hiddenGem } },
    },
    now,
  );
  await db.prepare('UPDATE repositories SET lifecycle = ?, updated_at = ? WHERE id = ?').bind(lifecycle, now, repo.id).run();
  if (detail.archived || assessment.eligibility === 'reject') {
    await db.batch([
      db.prepare('DELETE FROM feed_pool WHERE repo_id = ?').bind(repo.id),
      db.prepare('DELETE FROM search_fts WHERE repo_id = ?').bind(repo.id),
    ]);
    await setCandidateEvaluation(db, repo.id, {
      status: detail.archived ? 'archived' : 'not_recommended',
      verdict: assessment.verdict,
      score: assessment.score,
      version: assessment.version,
      assessment: { stage: 'refresh', score: assessment.score, dimensions: assessment.dimensions, flags: assessment.flags, reasons: assessment.reasons },
      evaluatedAt: now,
      nextEvalAt: detail.archived ? null : now + 14 * 86_400_000,
      now,
    });
    return { repo_id: repo.id, archived: Boolean(detail.archived), eligibility, eval_verdict: assessment.verdict, removed_from_feed: true };
  }
  const delta7 = snapshot7d ? Math.max(0, detail.stargazers_count - snapshot7d.stars) : 0;
  await db
    .prepare('UPDATE feed_pool SET stars = ?, lifecycle = ?, growth_score = ?, star_delta_7d = ?, stars_7d_ago = COALESCE(?, stars_7d_ago), updated_at = ? WHERE repo_id = ?')
    .bind(detail.stargazers_count, lifecycle, score.subScores.growth, delta7, snapshot7d?.stars ?? null, now, repo.id)
    .run();
  await setCandidateEvaluation(db, repo.id, {
    status: (await db.prepare('SELECT repo_id FROM feed_pool WHERE repo_id = ?').bind(repo.id).first()) ? 'recommended' : 'qualified',
    verdict: assessment.verdict,
    score: assessment.score,
    version: assessment.version,
    assessment: { stage: 'refresh', score: assessment.score, dimensions: assessment.dimensions, flags: assessment.flags, reasons: assessment.reasons },
    evaluatedAt: now,
    nextEvalAt: null,
    now,
  });
  const pushedChanged = Boolean(msFromIso(detail.pushed_at) && repo.repo_pushed_at && msFromIso(detail.pushed_at)! > repo.repo_pushed_at);
  if (pushedChanged) {
    await enqueueTask(
      db,
      {
        taskType: 'FETCH_REPO',
        targetType: 'repo',
        targetKey: repo.id,
        payload: { repo_id: repo.id, owner: repo.owner_login, name: repo.name, source: repo.source, refresh_content: true },
        priority: 2,
        idempotencyKey: `refresh-content:${repo.id}:${dayKeyUtc(now)}`,
      },
      now,
    );
  }
  void latestScore;
  return {
    repo_id: repo.id,
    full_name: detail.full_name,
    stars: detail.stargazers_count,
    star_delta_7d: delta7,
    growth_score: score.subScores.growth,
    lifecycle,
    eligibility,
    eval_verdict: assessment.verdict,
    enqueued_content_refresh: pushedChanged,
  };
}

async function handleExpandSimilar(db: Db, task: TaskRow, deps: EngineDeps, now: number): Promise<Record<string, unknown>> {
  const payload = parseJson<Record<string, unknown>>(task.payload_json, {});
  const repoId = typeof payload.repo_id === 'string' ? payload.repo_id : task.target_key ?? '';
  if (!repoId) throw new PipelineError('EXPAND_SIMILAR 缺少 repo_id', { retryable: false });
  const runId = `run_${task.id}_${task.attempts}`;
  const sourceId = `similar:${repoId}`;
  await startDiscoveryRun(db, { id: runId, sourceId, sourceType: 'SIMILAR_REPO', now });
  const before = (deps.github as unknown as { requestCount?: number }).requestCount ?? 0;
  try {
    const result = await runDiscoveryHandler({
      db,
      github: deps.github,
      now,
      runId,
      sourceId,
      sourceType: 'SIMILAR_REPO',
      source: null,
      payload: { ...payload, repo_id: repoId },
      params: {},
      categoryHint: null,
      page: 0,
    });
    const after = (deps.github as unknown as { requestCount?: number }).requestCount ?? 0;
    const apiCalls = result.apiCalls || Math.max(0, after - before);
    await finishDiscoveryRun(db, runId, {
      status: result.skipped ? 'skipped' : 'succeeded',
      discovered: result.discovered,
      newRepos: result.newRepos,
      duplicates: result.duplicates,
      filtered: result.filtered,
      enqueued: result.enqueued,
      apiCalls,
      detail: { ...(result.detail ?? {}), skipped: result.skipped ?? null },
      now,
    });
    return { repo_id: repoId, ...result, api_calls: apiCalls };
  } catch (error) {
    const mapped = mapGithubError(error);
    await finishDiscoveryRun(db, runId, {
      status: error instanceof GitHubError && error.rateLimited ? 'limited' : 'failed',
      errorCode: error instanceof GitHubError && error.rateLimited ? 'rate_limited' : 'similar_expansion_failed',
      errorMessage: mapped instanceof Error ? mapped.message : String(mapped),
      now,
    });
    throw mapped;
  }
}

async function scoreInputsFromRepo(db: Db, repo: RepoRow, now: number): Promise<ScoreInputs> {
  const latest = await getLatestQualityScore(db, repo.id);
  if (latest) {
    const stored = parseJson<ScoreInputs | null>(latest.inputs_json, null);
    if (stored) return { ...stored, now };
  }
  const imageCount = await db.prepare("SELECT COUNT(*) AS n FROM project_images WHERE repo_id = ? AND status = 'valid' AND storage_mode <> 'generated'").bind(repo.id).first<{ n: number }>();
  const snapshot7d = await getLatestSnapshotBefore(db, repo.id, now - 7 * 86_400_000);
  return {
    stars: repo.stars,
    forks: repo.forks,
    contributors: repo.contributors_count,
    releases12m: repo.releases_count_12m,
    pushedAt: repo.repo_pushed_at,
    createdAt: repo.repo_created_at,
    archived: Boolean(repo.archived),
    readmeBytes: repo.readme_bytes,
    readmeHeadings: [],
    hasInstall: false,
    hasUsage: false,
    hasFeatures: false,
    hasScreenshots: false,
    hasDemo: false,
    hasHomepage: Boolean(repo.homepage),
    hasDescription: Boolean(repo.description),
    hasTopics: parseJson<string[]>(repo.topics_json, []).length > 0,
    hasLicense: Boolean(repo.license_spdx || repo.license_name),
    hasRelease: Boolean(repo.latest_release_tag),
    hasChangelog: false,
    hasDocs: false,
    validImages: Number(imageCount?.n ?? 0),
    trendingHits7d: 0,
    stars7dAgo: snapshot7d?.stars ?? null,
    sourceType: repo.source,
    now,
  };
}

async function handleAiGenerate(db: Db, task: TaskRow, deps: EngineDeps, now: number): Promise<Record<string, unknown>> {
  const payload = parseJson<Record<string, unknown>>(task.payload_json, {});
  const repoId = typeof payload.repo_id === 'string' ? payload.repo_id : task.target_key ?? '';
  const repo = repoId ? await getRepositoryById(db, repoId) : null;
  if (!repo) throw new PipelineError('AI_GENERATE 找不到仓库', { retryable: false });
  if (repo.deleted_at) return { skipped: 'deleted', repo_id: repo.id };
  const templates = deps.templates ?? new TemplateProvider();
  const config = resolveConfig(deps);

  const releasesRows = await db
    .prepare('SELECT tag, name, body_excerpt FROM repository_releases WHERE repo_id = ? ORDER BY (published_at IS NULL), published_at DESC, id DESC LIMIT 3')
    .bind(repo.id)
    .all<{ tag: string; name: string | null; body_excerpt: string | null }>();
  const imagesRows = await db.prepare("SELECT kind, alt_text, source_page FROM project_images WHERE repo_id = ? AND status = 'valid' ORDER BY priority ASC LIMIT 8").bind(repo.id).all<{ kind: string; alt_text: string | null; source_page: string }>();
  const categoryRow = await db
    .prepare("SELECT t.slug FROM repository_topics rt JOIN topics t ON t.id = rt.topic_id WHERE rt.repo_id = ? AND t.kind = 'category' ORDER BY rt.confidence DESC LIMIT 1")
    .bind(repo.id)
    .first<{ slug: string }>();
  const topics = parseJson<string[]>(repo.topics_json, []);
  const readmeForAi = (repo.readme_markdown && repo.readme_markdown.trim()) || repo.readme_excerpt || '';
  let filesSummary: string[] = [];
  try {
    const entries = await deps.github.listRootContents(repo.owner_login, repo.name, repo.default_branch || 'main');
    filesSummary = entries
      .map((entry) => {
        const path = (entry.path ?? entry.name ?? '').trim();
        if (!path) return '';
        return entry.type === 'dir' ? `${path}/` : path;
      })
      .filter(Boolean)
      .slice(0, 40);
  } catch {
    filesSummary = [];
  }
  const aiInput = buildAiContentInput({
    repo: {
      full_name: repo.full_name,
      description: repo.description,
      homepage: repo.homepage,
      language: repo.language,
      topics,
      license_spdx: repo.license_spdx,
      stars: repo.stars,
      forks: repo.forks,
      repo_created_at: repo.repo_created_at,
      repo_pushed_at: repo.repo_pushed_at,
      archived: Boolean(repo.archived),
      default_branch: repo.default_branch,
    },
    readmeExcerpt: readmeForAi,
    readmeHeadings: extractMarkdownHeadings(readmeForAi),
    releases: releasesRows.results.map((row) => ({ tag: row.tag, name: row.name, body: row.body_excerpt })),
    filesSummary,
    imageNotes: imagesRows.results.map((row) => `${row.kind} (${row.source_page})${row.alt_text ? `: ${row.alt_text}` : ''}`),
    categoryHint: categoryRow?.slug,
  });

  const repoFields = {
    full_name: repo.full_name,
    description: repo.description,
    language: repo.language,
    topics,
    license_spdx: repo.license_spdx,
    default_branch: repo.default_branch,
    homepage: repo.homepage,
  };
  const fingerprintFor = (modelId: string) =>
    buildContentFingerprint({ repoFields, readmeSha256: repo.readme_sha256 ?? '', latestReleaseTag: repo.latest_release_tag, modelId, promptVersion: PROMPT_VERSION, schemaVersion: SCHEMA_VERSION });

  const finishWithContent = async (
    normalized: NonNullable<ReturnType<typeof validateAiOutput>['normalized']>,
    meta: { fingerprint: string; modelId: string; tokensIn: number; tokensOut: number; costMicros: number; note?: string },
  ) => {
    const baseInputs = await scoreInputsFromRepo(db, repo, now);
    const { aiValueScore: _aiValue, aiPresentationScore: _aiPresentation, ...deterministicInputs } = baseInputs;
    const scoringConfig = await getScoringConfig(db);
    const rescored = computeScores({ ...deterministicInputs, now }, scoringConfig);
    await recordQualityScore(
      db,
      {
        repoId: repo.id,
        configVersion: rescored.configVersion,
        qualityScore: rescored.qualityScore,
        popularityScore: rescored.popularityScore,
        subScores: rescored.subScores,
        eligibility: rescored.eligibility,
        inputs: { ...deterministicInputs, now } as unknown as Record<string, unknown>,
        breakdown: { ...rescored.breakdown, reasons: rescored.reasons },
      },
      now,
    );
    const inserted = await insertProjectContent(
      db,
      {
        repoId: repo.id,
        sourceFingerprint: meta.fingerprint,
        status: 'draft',
        modelId: meta.modelId,
        promptVersion: PROMPT_VERSION,
        schemaVersion: SCHEMA_VERSION,
        content: normalized,
        tokensIn: meta.tokensIn,
        tokensOut: meta.tokensOut,
        costMicros: meta.costMicros,
        generatedAt: now,
      },
      now,
    );
    const canAutoApprove = rescored.eligibility !== 'reject' && normalized.confidence >= config.autoApproveMinConfidence;
    if (canAutoApprove) {
      await approveContent(db, inserted.id, meta.note ?? 'auto_approved', now);
    }
    await upsertRepositoryTopics(db, repo.id, normalized.topics, meta.modelId === templates.modelId ? 'template' : 'ai', normalized.category_slug, now);
    await upsertContentTask(
      db,
      {
        repoId: repo.id,
        stage: 'content',
        fingerprint: meta.fingerprint,
        status: 'succeeded',
        modelId: meta.modelId,
        promptVersion: PROMPT_VERSION,
        attempts: 1,
        tokensIn: meta.tokensIn,
        tokensOut: meta.tokensOut,
        costMicros: meta.costMicros,
        errorCode: meta.note ?? null,
      },
      now,
    );
    return {
      repo_id: repo.id,
      content_id: inserted.id,
      content_version: inserted.version,
      status: canAutoApprove ? 'approved' : 'draft',
      eligibility: rescored.eligibility,
      quality_score: rescored.qualityScore,
      model_id: meta.modelId,
      fallback: false,
    };
  };

  const failNotes: string[] = [];
  let dayUsage = await getAiUsageDay(db, dayKeyUtc(now));
  for (const provider of deps.providers) {
    if (dayUsage.requests >= config.aiDailyMaxRequests) {
      failNotes.push('daily_request_cap');
      break;
    }
    if (provider.id === 'deepseek' && dayUsage.cost_micros >= config.aiDailyBudgetMicros) {
      failNotes.push('budget_exhausted');
      continue;
    }
    const fp = await fingerprintFor(provider.modelId);
    const existing = await findContentByFingerprint(db, repo.id, fp);
    if (existing) {
      await upsertContentTask(db, { repoId: repo.id, stage: 'content', fingerprint: fp, status: 'skipped', modelId: provider.modelId, promptVersion: PROMPT_VERSION, errorCode: 'fingerprint_cache_hit', errorMessage: existing.status }, now);
      return { repo_id: repo.id, content_id: existing.id, status: existing.status, model_id: existing.model_id, cached: true, fallback: false };
    }
    let result;
    try {
      result = await provider.generate(aiInput);
    } catch (error) {
      const providerError = error instanceof AiProviderError ? error : new AiProviderError('upstream', error instanceof Error ? error.message : String(error));
      failNotes.push(`${provider.id}:${providerError.code}`);
      await recordAiUsage(db, { provider: provider.id, model_id: provider.modelId, tokens_in: 0, tokens_out: 0, cost_micros: 0, failed: true }, now);
      dayUsage = { ...dayUsage, requests: dayUsage.requests + 1, failures: dayUsage.failures + 1 };
      await upsertContentTask(db, { repoId: repo.id, stage: 'content', fingerprint: fp, status: 'failed', modelId: provider.modelId, promptVersion: PROMPT_VERSION, attempts: 1, errorCode: providerError.code, errorMessage: providerError.message.slice(0, 500) }, now);
      continue;
    }
    const validation = validateAiOutput(result.output, aiInput, { parseString: true });
    await recordAiUsage(
      db,
      { provider: result.usage.provider, model_id: result.usage.model_id, tokens_in: result.usage.tokens_in, tokens_out: result.usage.tokens_out, cost_micros: result.usage.cost_micros, failed: !validation.ok },
      now,
    );
    dayUsage = {
      ...dayUsage,
      requests: dayUsage.requests + 1,
      tokens_in: dayUsage.tokens_in + result.usage.tokens_in,
      tokens_out: dayUsage.tokens_out + result.usage.tokens_out,
      cost_micros: dayUsage.cost_micros + result.usage.cost_micros,
      failures: dayUsage.failures + (validation.ok ? 0 : 1),
    };
    if (!validation.ok || !validation.normalized) {
      failNotes.push(`${provider.id}:validation:${validation.errors[0] ?? 'invalid'}`);
      await upsertContentTask(db, { repoId: repo.id, stage: 'content', fingerprint: fp, status: 'failed', modelId: provider.modelId, promptVersion: PROMPT_VERSION, attempts: 1, tokensIn: result.usage.tokens_in, tokensOut: result.usage.tokens_out, costMicros: result.usage.cost_micros, errorCode: 'validation_failed', errorMessage: validation.errors.slice(0, 3).join('; ').slice(0, 500) }, now);
      continue;
    }
    const finished = await finishWithContent(validation.normalized, {
      fingerprint: fp,
      modelId: provider.modelId,
      tokensIn: result.usage.tokens_in,
      tokensOut: result.usage.tokens_out,
      costMicros: result.usage.cost_micros,
    });
    return { ...finished, fallback: false };
  }

  // Deterministic template fallback (also used when no AI provider is configured).
  const templateFp = await fingerprintFor(templates.modelId);
  const existingTemplate = await findContentByFingerprint(db, repo.id, templateFp);
  if (existingTemplate) {
    await upsertContentTask(db, { repoId: repo.id, stage: 'content', fingerprint: templateFp, status: 'skipped', modelId: templates.modelId, promptVersion: PROMPT_VERSION, errorCode: 'fingerprint_cache_hit', errorMessage: existingTemplate.status }, now);
    return { repo_id: repo.id, content_id: existingTemplate.id, status: existingTemplate.status, model_id: existingTemplate.model_id, cached: true, fallback: true };
  }
  const template = buildTemplateContent(aiInput);
  const validation = validateAiOutput(template.raw, aiInput);
  if (!validation.ok || !validation.normalized) {
    throw new PipelineError(`模板内容校验失败: ${validation.errors.slice(0, 3).join('; ')}`, { retryable: false });
  }
  const finished = await finishWithContent(validation.normalized, {
    fingerprint: templateFp,
    modelId: templates.modelId,
    tokensIn: 0,
    tokensOut: 0,
    costMicros: 0,
    note: failNotes.length > 0 ? `template_fallback:${failNotes.join(',')}`.slice(0, 120) : 'template_no_provider',
  });
  return { ...finished, fallback: true, fallback_reasons: failNotes };
}

export async function runOneTask(db: Db, task: TaskRow, deps: EngineDeps): Promise<{ task_id: string; task_type: string; status: 'succeeded' | 'retry' | 'dead'; result?: Record<string, unknown>; error?: string }> {
  const now = (deps.now ?? nowMs)();
  try {
    let result: Record<string, unknown>;
    switch (task.task_type) {
      case 'DISCOVER':
        result = await handleDiscover(db, task, deps, now);
        break;
      case 'FETCH_REPO':
        result = await handleFetchRepo(db, task, deps, now);
        break;
      case 'REFRESH_TRACKED':
        result = await handleRefreshTracked(db, task, deps, now);
        break;
      case 'EXPAND_SIMILAR':
        result = await handleExpandSimilar(db, task, deps, now);
        break;
      case 'AI_GENERATE':
        result = await handleAiGenerate(db, task, deps, now);
        break;
      case 'CLEANUP':
        result = await runCleanup(db, now);
        break;
      default:
        throw new PipelineError(`未知任务类型: ${task.task_type}`, { retryable: false });
    }
    await completeTask(db, task.id, result, (deps.now ?? nowMs)());
    return { task_id: task.id, task_type: task.task_type, status: 'succeeded', result };
  } catch (error) {
    let retryable = true;
    let retryAfterMs: number | null = null;
    let message = error instanceof Error ? error.message : String(error);
    if (error instanceof PipelineError) {
      retryable = error.retryable;
      retryAfterMs = error.retryAfterMs;
    } else if (error instanceof GitHubError) {
      retryable = error.rateLimited || error.status === 0 || error.status === 408 || error.status >= 500;
      retryAfterMs = error.retryAfterMs;
      message = error.message;
    }
    const outcome = await failTask(db, task, message, { retryable, retryAfterMs: retryAfterMs ?? undefined, now: (deps.now ?? nowMs)() });
    deps.log?.(`task ${task.task_type}#${task.id.slice(-6)} ${outcome}: ${message}`);
    return { task_id: task.id, task_type: task.task_type, status: outcome === 'dead' ? 'dead' : 'retry', error: message };
  }
}

export async function processTasks(db: Db, deps: EngineDeps, options: { limit?: number } = {}): Promise<{ processed: number; succeeded: number; retry: number; dead: number; reaped: number; results: Awaited<ReturnType<typeof runOneTask>>[] }> {
  const limit = Math.max(1, Math.min(options.limit ?? 5, 50));
  const now = (deps.now ?? nowMs)();
  const reaped = await reapExpiredTasks(db, now);
  const results: Awaited<ReturnType<typeof runOneTask>>[] = [];
  for (let i = 0; i < limit; i++) {
    const task = await claimTask(db, (deps.now ?? nowMs)());
    if (!task) break;
    results.push(await runOneTask(db, task, deps));
  }
  return {
    processed: results.length,
    succeeded: results.filter((item) => item.status === 'succeeded').length,
    retry: results.filter((item) => item.status === 'retry').length,
    dead: results.filter((item) => item.status === 'dead').length,
    reaped,
    results,
  };
}

