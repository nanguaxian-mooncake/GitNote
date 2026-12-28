// Phase 0 probe: unauthenticated GitHub API / HTML behavior. No tokens are used.
// Keeps request count small and spaces Search API calls to respect the 10 req/min unauthenticated limit.
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const UA = "GitNote-Phase0-Probe/0.1 (+https://example.invalid/gitnote-phase0)";
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "results.json");
const results = { startedAt: new Date().toISOString(), steps: {} };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function timed(name, fn) {
  const start = performance.now();
  try {
    const data = await fn();
    results.steps[name] = { ok: true, ms: Math.round(performance.now() - start), ...data };
  } catch (error) {
    results.steps[name] = { ok: false, ms: Math.round(performance.now() - start), error: String(error?.message ?? error) };
  }
}

function rateInfo(response) {
  const h = response.headers;
  return {
    status: response.status,
    rateLimit: {
      limit: h.get("x-ratelimit-limit"),
      remaining: h.get("x-ratelimit-remaining"),
      reset: h.get("x-ratelimit-reset"),
      resource: h.get("x-ratelimit-resource"),
      retryAfter: h.get("retry-after"),
    },
  };
}

async function githubApi(pathname, accept = "application/vnd.github+json") {
  const response = await fetch(`https://api.github.com${pathname}`, {
    headers: { Accept: accept, "User-Agent": UA, "X-GitHub-Api-Version": "2022-11-28" },
  });
  const rate = rateInfo(response);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status} ${text.slice(0, 300)} ${JSON.stringify(rate.rateLimit)}`);
  }
  const body = await response.json();
  return { rate, body };
}

function extractReadmeImages(markdown, baseRawUrl) {
  const images = [];
  // Markdown: ![alt](url "title")
  for (const match of markdown.matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    images.push({ kind: "markdown", alt: match[1], url: match[2] });
  }
  // HTML: <img ... src="...">
  for (const match of markdown.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    images.push({ kind: "html", url: match[1] });
  }
  // HTML: srcset / picture/source
  for (const match of markdown.matchAll(/<(?:source|img)\b[^>]*?\bsrcset\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    images.push({ kind: "srcset", url: match[1].split(",")[0].trim().split(/\s+/)[0] });
  }
  return images.map((image) => {
    let resolved = image.url;
    if (resolved.startsWith("./")) resolved = resolved.slice(2);
    if (!/^[a-z][a-z0-9+.-]*:/i.test(resolved)) {
      resolved = new URL(resolved, baseRawUrl).toString();
    }
    const host = (() => {
      try {
        return new URL(resolved).hostname;
      } catch {
        return "invalid";
      }
    })();
    const lower = resolved.toLowerCase();
    const looksLikeBadge = /(shields\.io|badgen\.net|badge|travis-ci|codecov|coveralls|opencollective|star-history|contrib\.rocks|komarev|visitor|hits|awesome)|\.svg($|\?)/.test(lower);
    return { ...image, resolved, host, looksLikeBadge };
  });
}

await timed("rate_limit", async () => {
  const { rate, body } = await githubApi("/rate_limit");
  const core = body.resources.core;
  const search = body.resources.search;
  return { rate, core: { limit: core.limit, remaining: core.remaining, reset: core.reset }, search: { limit: search.limit, remaining: search.remaining, reset: search.reset } };
});

const searchQuery = "stars:>5000 fork:false archived:false language:kotlin created:>2025-01-01 pushed:>=2026-01-01";
let topRepo = null;
await timed("search_qualifiers", async () => {
  const params = new URLSearchParams({ q: searchQuery, sort: "stars", order: "desc", per_page: "5" });
  const { rate, body } = await githubApi(`/search/repositories?${params}`);
  const items = body.items ?? [];
  topRepo = items[0] ?? null;
  return {
    rate,
    query: searchQuery,
    totalCount: body.total_count,
    incompleteResults: body.incomplete_results,
    count: items.length,
    top: items.map((item) => ({
      full_name: item.full_name,
      stars: item.stargazers_count,
      forks: item.forks_count,
      archived: item.archived,
      fork: item.fork,
      language: item.language,
      created_at: item.created_at,
      pushed_at: item.pushed_at,
      topics: item.topics,
      license: item.license?.spdx_id ?? null,
      default_branch: item.default_branch,
    })),
  };
});

await sleep(7000);

await timed("search_topic", async () => {
  const q = "topic:ai stars:>2000 fork:false archived:false pushed:>=2026-08-01";
  const params = new URLSearchParams({ q, sort: "stars", order: "desc", per_page: "3" });
  const { rate, body } = await githubApi(`/search/repositories?${params}`);
  return {
    rate,
    query: q,
    totalCount: body.total_count,
    incompleteResults: body.incomplete_results,
    top: (body.items ?? []).map((item) => ({
      full_name: item.full_name,
      stars: item.stargazers_count,
      topics: item.topics,
      archived: item.archived,
      fork: item.fork,
      pushed_at: item.pushed_at,
    })),
  };
});

const probeRepo = topRepo?.full_name ?? "excalidraw/excalidraw";

await timed("repo_detail", async () => {
  const { rate, body } = await githubApi(`/repos/${probeRepo}`);
  return {
    rate,
    full_name: body.full_name,
    stars: body.stargazers_count,
    forks: body.forks_count,
    subscribers: body.subscribers_count,
    open_issues: body.open_issues_count,
    watchers: body.watchers_count,
    license: body.license?.spdx_id ?? null,
    topics: body.topics,
    description: body.description,
    homepage: body.homepage,
    default_branch: body.default_branch,
    created_at: body.created_at,
    updated_at: body.updated_at,
    pushed_at: body.pushed_at,
    archived: body.archived,
    has_issues: body.has_issues,
    size_kb: body.size,
  };
});

await timed("readme_images_primary", async () => {
  const { rate, body } = await githubApi(`/repos/${probeRepo}/readme`);
  const markdown = Buffer.from(body.content, body.encoding).toString("utf8");
  const images = extractReadmeImages(markdown, body.download_url ?? `https://raw.githubusercontent.com/${probeRepo}/${body.name ?? "main"}/README.md`);
  return {
    rate,
    path: body.path,
    size_bytes: body.size,
    sha: body.sha,
    content_bytes_decoded: Buffer.byteLength(markdown, "utf8"),
    imageCount: images.length,
    distinctHosts: [...new Set(images.map((image) => image.host))],
    candidates: images.filter((image) => !image.looksLikeBadge).slice(0, 10),
    badgeCount: images.filter((image) => image.looksLikeBadge).length,
  };
});

await timed("readme_images_secondary", async () => {
  const { rate, body } = await githubApi(`/repos/excalidraw/excalidraw/readme`);
  const markdown = Buffer.from(body.content, body.encoding).toString("utf8");
  const images = extractReadmeImages(markdown, body.download_url ?? "https://raw.githubusercontent.com/excalidraw/excalidraw/master/README.md");
  return {
    rate,
    path: body.path,
    size_bytes: body.size,
    imageCount: images.length,
    distinctHosts: [...new Set(images.map((image) => image.host))],
    candidates: images.filter((image) => !image.looksLikeBadge).slice(0, 6),
    badgeCount: images.filter((image) => image.looksLikeBadge).length,
  };
});

await timed("repo_page_og_image", async () => {
  const start = performance.now();
  const response = await fetch(`https://github.com/${probeRepo}`, { headers: { "User-Agent": UA } });
  const html = await response.text();
  const ogImage = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i)?.[1]
    ?? html.match(/<meta\s+content=["']([^"']+)["']\s+property=["']og:image["']/i)?.[1]
    ?? null;
  const ogTitle = html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i)?.[1] ?? null;
  return {
    status: response.status,
    ms: Math.round(performance.now() - start),
    htmlBytes: html.length,
    ogImage,
    ogTitle,
  };
});

await timed("opengraph_asset", async () => {
  const url = `https://opengraph.githubassets.com/1/${probeRepo}`;
  const response = await fetch(url, { method: "GET", headers: { "User-Agent": UA } });
  const buffer = await response.arrayBuffer();
  return {
    url,
    status: response.status,
    contentType: response.headers.get("content-type"),
    bytes: buffer.byteLength,
    cacheControl: response.headers.get("cache-control"),
  };
});

await timed("trending_html", async () => {
  const url = "https://github.com/trending?since=daily";
  const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" } });
  const html = await response.text();
  const articles = html.match(/<article\b[^>]*class="[^"]*Box-row[^"]*"[^>]*>/g) ?? [];
  const links = [...html.matchAll(/<h2[^>]*>[\s\S]*?<a[^>]*href="\/([^"?#]+\/[^"?#]+)"/g)].map((match) => match[1]);
  const stars = [...html.matchAll(/href="\/[^"]+\/stargazers"[^>]*>([\s\S]*?)<\/a>/g)].map((match) => match[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim());
  return {
    url,
    status: response.status,
    htmlBytes: html.length,
    articleCount: articles.length,
    repos: [...new Set(links)].slice(0, 10),
    starsSample: stars.slice(0, 5),
  };
});

await timed("raw_readme_alt", async () => {
  const url = `https://raw.githubusercontent.com/${probeRepo}/HEAD/README.md`;
  const response = await fetch(url, { headers: { "User-Agent": UA } });
  const text = await response.text();
  return {
    url,
    status: response.status,
    contentType: response.headers.get("content-type"),
    bytes: Buffer.byteLength(text, "utf8"),
    etag: response.headers.get("etag"),
    cacheControl: response.headers.get("cache-control"),
  };
});

results.finishedAt = new Date().toISOString();
await writeFile(OUT, JSON.stringify(results, null, 2), "utf8");
for (const [name, step] of Object.entries(results.steps)) {
  const { ok, ms, ...rest } = step;
  console.log(`\n== ${name} ok=${ok} ms=${ms}`);
  console.log(JSON.stringify(rest, null, 2).slice(0, 1800));
}
console.log(`\nWritten: ${OUT}`);
