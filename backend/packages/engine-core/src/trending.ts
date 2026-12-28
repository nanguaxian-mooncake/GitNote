import type { TrendingRepo } from '../../domain/src/types.ts';

const RESERVED_OWNERS = new Set([
  'sponsors',
  'explore',
  'topics',
  'trending',
  'collections',
  'events',
  'marketplace',
  'apps',
  'orgs',
  'enterprise',
  'pricing',
  'login',
  'signup',
  'join',
  'settings',
  'notifications',
  'new',
  'features',
  'security',
  'customer-stories',
  'readme',
  'about',
  'team',
  'github',
  'site',
  'contact',
  'search',
  'pulls',
  'issues',
  'codespaces',
  'copilot',
]);

export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function parseTrendingHtml(html: string, since = 'daily'): TrendingRepo[] {
  const repos: TrendingRepo[] = [];
  const seen = new Set<string>();
  const blocks = html.match(/<article\b[\s\S]*?<\/article>/g) ?? [];
  for (const block of blocks) {
    const heading = block.match(/<h[12][^>]*>[\s\S]*?<a[^>]*href="\/([^"/?#]+)\/([^"/?#]+)"[^>]*>/i)
      ?? block.match(/<a[^>]*href="\/([^"/?#]+)\/([^"/?#]+)"[^>]*class="[^"]*"?/i);
    if (!heading) continue;
    const owner = heading[1];
    const name = heading[2].replace(/\.git$/, '');
    if (!owner || !name || RESERVED_OWNERS.has(owner.toLowerCase())) continue;
    const fullName = `${owner}/${name}`;
    if (seen.has(fullName.toLowerCase())) continue;
    seen.add(fullName.toLowerCase());

    const descMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const langMatch = block.match(/itemprop="programmingLanguage"[^>]*>([^<]+)</i);
    const starsMatch = block.match(/([\d,]+)\s+stars\s+(today|this week|this month)/i);
    repos.push({
      owner,
      name,
      full_name: fullName,
      html_url: `https://github.com/${fullName}`,
      description: descMatch ? stripTags(descMatch[1]) || null : null,
      language: langMatch ? decodeHtmlEntities(langMatch[1]).trim() : null,
      stars_today: starsMatch ? `${starsMatch[1]} stars ${starsMatch[2].toLowerCase()}` : null,
    });
  }
  return repos;
}

export function trendingUrl(since: 'daily' | 'weekly' | 'monthly' = 'daily', language?: string): string {
  const params = new URLSearchParams({ since });
  if (language) params.set('language', language);
  return `https://github.com/trending?${params.toString()}`;
}
