import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractProjectContent } from '../packages/engine-core/src/project-extract.ts';
import { loadReadmeDocuments } from '../packages/adapters/src/readme-documents.ts';
import type { ReadmeDocumentClient } from '../packages/adapters/src/readme-documents.ts';

const REPOS = [
  'localsend/localsend',
  'langgenius/dify',
  'krahets/hello-algo',
  'ruanyf/weekly',
  'supabase/supabase',
  'microsoft/vscode',
  'torvalds/linux',
  'react/react',
  'flutter/flutter',
  'ollama/ollama',
  'n8n-io/n8n',
  'yt-dlp/yt-dlp',
  'kubernetes/kubernetes',
  'golang/go',
  'rust-lang/rust',
  'neovim/neovim',
  'BurntSushi/ripgrep',
  'python/cpython',
  'ohmyzsh/ohmyzsh',
  'godotengine/godot',
  'tldr-pages/tldr',
  'rustdesk/rustdesk',
  'puppeteer/puppeteer',
  'tw93/Mole',
];

const root = resolve(import.meta.dirname, '../..');
const outDir = resolve(root, 'docs/extraction-eval');
const cacheDir = resolve(import.meta.dirname, '../.tmp/eval-cache');
mkdirSync(cacheDir, { recursive: true });

function loadToken(): string | undefined {
  if (process.env.GITHUB_TOKEN?.trim()) return process.env.GITHUB_TOKEN.trim();
  const file = resolve(import.meta.dirname, '../.dev.vars');
  if (!existsSync(file)) return undefined;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*GITHUB_TOKEN\s*=\s*(.+?)\s*$/.exec(line);
    if (match?.[1]) return match[1].replace(/^['"]|['"]$/g, '');
  }
  return undefined;
}

const token = loadToken();

async function ghJson(path: string): Promise<any> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'GitNote-Extraction-Eval',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`GitHub ${res.status} ${path}: ${(await res.text()).slice(0, 120)}`);
  return res.json();
}

function decodeContent(data: any): string {
  if (data?.encoding === 'base64' && typeof data.content === 'string') {
    return Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8');
  }
  return typeof data?.content === 'string' ? data.content : '';
}

function makeClient(): ReadmeDocumentClient {
  return {
    async getReadme(owner, name) {
      try {
        const data = await ghJson(`/repos/${owner}/${name}/readme`);
        const text = decodeContent(data);
        return { path: data.path ?? 'README.md', sha: data.sha ?? null, text, bytes: Buffer.byteLength(text, 'utf8') };
      } catch {
        return null;
      }
    },
    async listRootContents(owner, name, ref) {
      try {
        const data = await ghJson(`/repos/${owner}/${name}/contents${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
        return Array.isArray(data) ? data.map((item: any) => ({ path: item.path, name: item.name, type: item.type })) : [];
      } catch {
        return [];
      }
    },
    async getFile(owner, name, path, ref) {
      try {
        const encoded = path.split('/').map(encodeURIComponent).join('/');
        const data = await ghJson(`/repos/${owner}/${name}/contents/${encoded}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
        if (data?.encoding === 'base64' && typeof data.content === 'string') {
          const text = decodeContent(data);
          return { path: data.path ?? path, sha: data.sha ?? null, text, bytes: Buffer.byteLength(text, 'utf8') };
        }
        if (typeof data?.download_url === 'string') {
          const raw = await fetch(data.download_url, { headers: { 'User-Agent': 'GitNote-Extraction-Eval' }, signal: AbortSignal.timeout(15_000) });
          if (!raw.ok) return null;
          const text = await raw.text();
          return { path: data.path ?? path, sha: data.sha ?? null, text, bytes: Buffer.byteLength(text, 'utf8') };
        }
        return null;
      } catch {
        return null;
      }
    },
  };
}

async function fetchBefore(fullName: string): Promise<any | null> {
  try {
    const res = await fetch(`https://gitnote.pwapi.cn/v1/repos/${fullName}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const body = await res.json() as any;
    return body?.data?.content ?? null;
  } catch {
    return null;
  }
}

const METADATA_RE = /(?:项目简介[:：]|以上信息来自|仓库描述[:：]|\b\d[\d,.]*\s*Stars?\b|\b(?:Stars?|Forks?)\s*[:：]\s*\d|\bMIT\s*许可证\b|\bApache-2\.0\b|最近更新于|维护的.*开源项目)/i;

function cleanList(items: any): { name: string; detail: string }[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => typeof item === 'string' ? { name: item, detail: '' } : { name: String(item?.name ?? ''), detail: String(item?.detail ?? '') })
    .filter((item) => item.name || item.detail);
}

function overlap(a: { name: string; detail: string }[], b: { name: string; detail: string }[]): number {
  const norm = (s: string) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const setB = new Set(b.map((item) => norm(`${item.name}${item.detail}`)));
  return a.filter((item) => {
    const key = norm(`${item.name}${item.detail}`);
    if (!key) return false;
    if (setB.has(key)) return true;
    for (const other of setB) {
      if (key.includes(other) || other.includes(key)) return true;
    }
    return false;
  }).length;
}

async function main() {
  const client = makeClient();
  const results: any[] = [];
  for (const fullName of REPOS) {
    const [owner, name] = fullName.split('/') as [string, string];
    process.stdout.write(`FETCH ${fullName} ... `);
    try {
      const cacheFile = resolve(cacheDir, `${fullName.replace('/', '__')}.json`);
      let repo: any;
      let docs: any;
      let before: any;
      if (existsSync(cacheFile)) {
        const cached = JSON.parse(readFileSync(cacheFile, 'utf8'));
        repo = cached.repo;
        docs = cached.docs;
        before = cached.before;
      } else {
        repo = await ghJson(`/repos/${fullName}`);
        docs = await loadReadmeDocuments(client, owner, name, repo.default_branch ?? 'main');
        before = await fetchBefore(fullName);
        writeFileSync(cacheFile, JSON.stringify({ repo, docs, before }), 'utf8');
      }
      const readmeLanguage = docs.primaryLanguage;
      const extracted = extractProjectContent({
        repo: {
          full_name: repo.full_name,
          description: repo.description ?? null,
          homepage: repo.homepage ?? null,
          language: repo.language ?? null,
          topics: Array.isArray(repo.topics) ? repo.topics : [],
          default_branch: repo.default_branch ?? 'main',
        },
        readmeMarkdown: docs.primary?.text ?? '',
        readmePath: docs.primary?.path ?? null,
        readmeLanguage,
        nativeZhMarkdown: docs.nativeZh?.text ?? null,
        nativeZhPath: docs.nativeZh?.path ?? null,
        categoryHint: before?.category_slug ?? null,
      });
      const beforeHighlights = cleanList(before?.highlights);
      const beforeFeatures = cleanList(before?.features);
      const afterRaw = extracted as any;
      const checks = {
        summary_has_metadata_prefix_or_stats: METADATA_RE.test(extracted.summary),
        before_has_metadata: METADATA_RE.test(String(before?.summary_zh ?? '')),
        title_not_number: !/^\d+$/.test(extracted.title.trim()),
        highlights_features_exact_overlap: overlap(extracted.highlights, extracted.features),
        highlights_nonempty: extracted.highlights.length > 0,
        features_nonempty: extracted.features.length > 0,
        summary_chinese_when_native_zh: !extracted.meta.used_native_zh || /[\u4e00-\u9fff]/.test(extracted.summary),
      };
      const record = {
        full_name: fullName,
        stars: repo.stargazers_count,
        language: repo.language,
        before_model: before?.model_id ?? null,
        before: before ? {
          title: before.title_zh,
          summary: before.summary_zh,
          highlights: beforeHighlights,
          features: beforeFeatures,
        } : null,
        after: {
          title: extracted.title,
          tagline: extracted.tagline,
          summary: extracted.summary,
          highlights: extracted.highlights,
          features: extracted.features,
          confidence: extracted.confidence,
          meta: extracted.meta,
        },
        checks,
      };
      results.push(record);
      console.log(`ok (${extracted.meta.source_language}, nativeZh=${extracted.meta.used_native_zh}, h=${extracted.highlights.length}, f=${extracted.features.length})`);
    } catch (error) {
      console.log(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
      results.push({ full_name: fullName, error: error instanceof Error ? error.message : String(error) });
    }
  }

  writeFileSync(resolve(outDir, 'real-repos-eval.json'), JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), 'utf8');

  const lines: string[] = [];
  lines.push('# 真实 GitHub 仓库提取效果对比（20+ 仓库）');
  lines.push('');
  lines.push(`生成时间：${new Date().toISOString()}`);
  lines.push('');
  lines.push('数据来源：修改前取自生产 API `https://gitnote.pwapi.cn/v1/repos/{owner}/{repo}` 当前已发布内容；修改后为 `backend/packages/engine-core/src/project-extract.ts` 规则引擎对同一仓库当前 GitHub 元数据与 README（优先原生中文）的实际输出。');
  lines.push('');
  lines.push('| # | 仓库 | 原模型 | 原简介混入元数据 | 新简介来源 | 新亮点数 | 新功能数 | 亮点/功能重复 | 新简介（截断 80 字） |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  results.forEach((r, index) => {
    if (r.error) {
      lines.push(`| ${index + 1} | ${r.full_name} | - | - | - | - | - | - | 抓取失败：${String(r.error).replace(/\|/g, '\\|').slice(0, 80)} |`);
      return;
    }
    const summary = String(r.after.summary).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').slice(0, 80);
    lines.push(`| ${index + 1} | ${r.full_name} | ${r.before_model ?? '-'} | ${r.checks.before_has_metadata ? '是' : '否'} | ${r.after.meta.summary_source.kind}${r.after.meta.used_native_zh ? '（原生中文）' : ''} | ${r.after.highlights.length} | ${r.after.features.length} | ${r.checks.highlights_features_exact_overlap} | ${summary} |`);
  });
  lines.push('');
  const okResults = results.filter((r) => !r.error);
  const beforeMeta = okResults.filter((r) => r.checks.before_has_metadata).length;
  const afterMeta = okResults.filter((r) => r.checks.summary_has_metadata_prefix_or_stats).length;
  const duplicateModules = okResults.filter((r) => r.checks.highlights_features_exact_overlap > 0).length;
  const nativeZh = okResults.filter((r) => r.after.meta.used_native_zh).length;
  lines.push(`- 成功抓取并评估：${okResults.length}/${results.length} 个仓库`);
  lines.push(`- 修改前简介包含元数据/Stars/Fork/License/“项目简介：”等噪音：${beforeMeta} 个；修改后：${afterMeta} 个`);
  lines.push(`- 修改后亮点/主要功能存在重复条目的仓库：${duplicateModules} 个`);
  lines.push(`- 修改后识别并使用原生中文 README 的仓库：${nativeZh} 个`);
  lines.push('');
  lines.push('## 逐仓库修改前后对比');
  for (const r of results) {
    lines.push('');
    lines.push(`### ${r.full_name}`);
    if (r.error) {
      lines.push(`- 抓取失败：${r.error}`);
      continue;
    }
    lines.push(`- 修改前模型：\`${r.before_model ?? '无'}\`；简介：${r.before?.summary ?? '无'}`);
    if (r.before) {
      lines.push(`- 修改前亮点：${r.before.highlights.map((x: any) => x.name).join('；') || '无'}`);
      lines.push(`- 修改前主要功能：${r.before.features.map((x: any) => x.name).join('；') || '无'}`);
    }
    lines.push(`- 修改后标题：${r.after.title}`);
    lines.push(`- 修改后简介：${r.after.summary}`);
    lines.push(`- 修改后核心亮点：${r.after.highlights.map((x: any) => `${x.name}${x.detail ? `：${x.detail}` : ''}`).join('；') || '（无，模块将隐藏）'}`);
    lines.push(`- 修改后主要功能：${r.after.features.map((x: any) => `${x.name}${x.detail ? `：${x.detail}` : ''}`).join('；') || '（无，模块将隐藏）'}`);
    lines.push(`- 来源：README=${r.after.meta.source_path ?? '无'}，prompt=${r.after.meta.summary_source.kind}，highlights=${r.after.meta.highlights_source.kind}，features=${r.after.meta.features_source.kind}，原生中文优先=${r.after.meta.used_native_zh}`);
    lines.push(`- 检查：简介含元数据=${r.checks.summary_has_metadata_prefix_or_stats}，亮点/功能重复=${r.checks.highlights_features_exact_overlap}，亮点数=${r.after.highlights.length}，功能数=${r.after.features.length}`);
  }
  writeFileSync(resolve(outDir, 'real-repos-eval.md'), lines.join('\n') + '\n', 'utf8');
  console.log(`Wrote ${outDir}/real-repos-eval.{json,md}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
