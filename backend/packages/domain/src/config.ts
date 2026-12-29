import type { CategoryConfig, ScoringConfig } from './types.ts';

export const CATEGORIES: CategoryConfig[] = [
  { slug: 'ai', nameZh: 'AI', topics: ['ai', 'llm', 'machine-learning', 'agents', 'stable-diffusion'], keywords: ['llm', 'agent', 'inference'], color: '#6D5BD0', sortOrder: 1 },
  { slug: 'android', nameZh: 'Android', topics: ['android', 'jetpack-compose', 'kotlin'], keywords: ['android app', 'compose'], color: '#3DDC84', sortOrder: 2 },
  { slug: 'ios', nameZh: 'iOS', topics: ['ios', 'swift', 'swiftui'], keywords: ['ios app', 'swiftui'], color: '#4A90E2', sortOrder: 3 },
  { slug: 'windows', nameZh: 'Windows', topics: ['windows', 'winui', 'wpf'], keywords: ['windows app', 'winui'], color: '#0078D4', sortOrder: 4 },
  { slug: 'macos', nameZh: 'macOS', topics: ['macos', 'macos-app', 'swift'], keywords: ['macos app'], color: '#8E8E93', sortOrder: 5 },
  { slug: 'linux', nameZh: 'Linux', topics: ['linux', 'gtk', 'qt'], keywords: ['linux app', 'desktop linux'], color: '#F2A900', sortOrder: 6 },
  { slug: 'web', nameZh: 'Web', topics: ['web', 'react', 'vue', 'nextjs'], keywords: ['web app', 'frontend'], color: '#2F74C0', sortOrder: 7 },
  { slug: 'developer-tools', nameZh: '开发工具', topics: ['developer-tools', 'cli', 'ide', 'debugging'], keywords: ['cli', 'devtool', 'editor'], color: '#E8590C', sortOrder: 8 },
  { slug: 'music', nameZh: '音乐', topics: ['music', 'audio', 'music-player'], keywords: ['music player', 'audio'], color: '#E64980', sortOrder: 9 },
  { slug: 'image-processing', nameZh: '图像处理', topics: ['image-processing', 'image-editor', 'photo'], keywords: ['image editor', 'photo'], color: '#AE3EC9', sortOrder: 10 },
  { slug: 'video', nameZh: '视频', topics: ['video', 'video-editor', 'ffmpeg'], keywords: ['video editor', 'media server'], color: '#D6336C', sortOrder: 11 },
  { slug: 'games', nameZh: '游戏', topics: ['game', 'game-engine', 'godot'], keywords: ['game engine', 'game'], color: '#5F3DC4', sortOrder: 12 },
  { slug: 'automation', nameZh: '自动化', topics: ['automation', 'workflow', 'rpa'], keywords: ['automation', 'workflow'], color: '#0CA678', sortOrder: 13 },
  { slug: 'productivity', nameZh: '效率工具', topics: ['productivity', 'note-taking', 'todo'], keywords: ['notes', 'productivity'], color: '#1971C2', sortOrder: 14 },
  { slug: 'database', nameZh: '数据库', topics: ['database', 'sql', 'nosql'], keywords: ['database', 'sql client'], color: '#495057', sortOrder: 15 },
  { slug: 'networking', nameZh: '网络工具', topics: ['networking', 'vpn', 'proxy', 'dns'], keywords: ['vpn', 'proxy', 'dns'], color: '#1098AD', sortOrder: 16 },
  { slug: 'self-hosted', nameZh: '自托管服务', topics: ['self-hosted', 'homelab', 'docker'], keywords: ['self-hosted', 'homelab'], color: '#2B8A3E', sortOrder: 17 },
  { slug: 'design', nameZh: '设计工具', topics: ['design', 'design-tools', 'figma', 'ui-design'], keywords: ['design tool', 'figma', 'ui kit'], color: '#D6336C', sortOrder: 18 },
  { slug: 'data', nameZh: '数据处理', topics: ['data-analysis', 'data-visualization', 'etl', 'data-science'], keywords: ['data analysis', 'visualization', 'etl'], color: '#1971C2', sortOrder: 19 },
  { slug: 'education', nameZh: '教育学习', topics: ['education', 'learning', 'study-tools', 'flashcards'], keywords: ['education', 'learning', 'study'], color: '#F08C00', sortOrder: 20 },
  { slug: 'security', nameZh: '安全工具', topics: ['security', 'privacy', 'encryption', 'cybersecurity'], keywords: ['security', 'privacy', 'encryption'], color: '#C92A2A', sortOrder: 21 },
  { slug: 'infrastructure', nameZh: '基础设施', topics: ['infrastructure', 'devops', 'kubernetes', 'cloud-native'], keywords: ['infrastructure', 'devops', 'kubernetes'], color: '#0B7285', sortOrder: 22 },
  { slug: 'system-tools', nameZh: '系统工具', topics: ['system-tools', 'monitoring', 'terminal', 'file-manager'], keywords: ['system tool', 'monitoring', 'terminal'], color: '#495057', sortOrder: 23 },
];

export const DEFAULT_CATEGORY_SLUG = 'developer-tools';

export const CATEGORY_BY_SLUG: Record<string, CategoryConfig> = Object.fromEntries(
  CATEGORIES.map((category) => [category.slug, category]),
);

export const SCORING_CONFIG_V1: ScoringConfig = {
  version: 1,
  weights: { value: 0.25, activity: 0.2, community: 0.15, completeness: 0.2, growth: 0.1, presentation: 0.1 },
  thresholds: {
    publishQuality: 55,
    publishValue: 50,
    emergingQuality: 48,
    emergingGrowth: 60,
    emergingCompleteness: 40,
    stableQuality: 65,
  },
  formulaNotes: 'Initial v1 weights/thresholds from Phase 1 research; adjust only via new scoring_configs version.',
};

export const CATEGORY_COLOR_MAP: Record<string, string> = Object.fromEntries(
  CATEGORIES.map((category) => [category.nameZh, category.color]),
);

export const LANGUAGE_SEEDS = [
  { slug: 'kotlin', nameZh: 'Kotlin' },
  { slug: 'typescript', nameZh: 'TypeScript' },
  { slug: 'python', nameZh: 'Python' },
  { slug: 'rust', nameZh: 'Rust' },
  { slug: 'go', nameZh: 'Go' },
];

export interface DiscoverySourceSeed {
  id: string;
  sourceType:
    | 'TRENDING_PAGE'
    | 'SEARCH_TOPIC_NEW'
    | 'SEARCH_TOPIC_TOP'
    | 'SEARCH_LANGUAGE_ACTIVE'
    | 'SEARCH_KEYWORD'
    | 'SEARCH_GROWTH'
    | 'TOPIC_SCAN'
    | 'PUBLIC_EVENTS'
    | 'SIMILAR_REPO'
    | 'MANUAL';
  categorySlug: string | null;
  queryTemplate: string;
  params: Record<string, unknown>;
  intervalMinutes: number;
  priority: number;
  hourlyBudget: number;
}

export const BLOCKLIST_KEYWORDS = [
  'porn',
  'nsfw',
  'gambling',
  'casino',
  'drug marketplace',
  'terrorism',
  'child abuse',
];

export function buildDiscoverySourceSeeds(): DiscoverySourceSeed[] {
  const seeds: DiscoverySourceSeed[] = [
    {
      id: 'trending_daily',
      sourceType: 'TRENDING_PAGE',
      categorySlug: null,
      queryTemplate: 'https://github.com/trending?since=daily',
      params: { since: 'daily', max_items: 20 },
      intervalMinutes: 360,
      priority: 2,
      hourlyBudget: 4,
    },
    {
      id: 'trending_weekly',
      sourceType: 'TRENDING_PAGE',
      categorySlug: null,
      queryTemplate: 'https://github.com/trending?since=weekly',
      params: { since: 'weekly', max_items: 20 },
      intervalMinutes: 720,
      priority: 5,
      hourlyBudget: 2,
    },
    {
      id: 'public_events',
      sourceType: 'PUBLIC_EVENTS',
      categorySlug: null,
      queryTemplate: 'https://api.github.com/events',
      params: { per_page: 30, max_pages: 2 },
      intervalMinutes: 360,
      priority: 7,
      hourlyBudget: 4,
    },
  ];
  for (const category of CATEGORIES) {
    const topic = category.topics[0] ?? category.slug;
    seeds.push({
      id: `topic_new_${category.slug}`,
      sourceType: 'SEARCH_TOPIC_NEW',
      categorySlug: category.slug,
      queryTemplate: `topic:${topic} created:>=<7d> stars:>=20 fork:false archived:false`,
      params: { topic, category_slug: category.slug, created_days: 7, min_stars: 20, per_page: 20, max_pages: 2, sort: 'updated' },
      intervalMinutes: 1440,
      priority: category.sortOrder <= 6 ? 1 : 3,
      hourlyBudget: 4,
    });
    seeds.push({
      id: `topic_top_${category.slug}`,
      sourceType: 'SEARCH_TOPIC_TOP',
      categorySlug: category.slug,
      queryTemplate: `topic:${topic} stars:>=300 pushed:>=<30d> fork:false archived:false`,
      params: { topic, category_slug: category.slug, pushed_days: 30, min_stars: 300, per_page: 20, max_pages: 2, sort: 'stars' },
      intervalMinutes: 4320,
      priority: 4,
      hourlyBudget: 2,
    });
    seeds.push({
      id: `rising_${category.slug}`,
      sourceType: 'SEARCH_GROWTH',
      categorySlug: category.slug,
      queryTemplate: `topic:${topic} created:>=<90d> stars:>=30 pushed:>=<7d> fork:false archived:false`,
      params: { topic, category_slug: category.slug, created_days: 90, pushed_days: 7, min_stars: 30, per_page: 20, max_pages: 2, sort: 'updated' },
      intervalMinutes: 4320,
      priority: 3,
      hourlyBudget: 3,
    });
  }
  for (const language of LANGUAGE_SEEDS) {
    seeds.push({
      id: `language_active_${language.slug}`,
      sourceType: 'SEARCH_LANGUAGE_ACTIVE',
      categorySlug: null,
      queryTemplate: `language:${language.slug} pushed:>=<3d> stars:>=50 fork:false archived:false`,
      params: { language: language.slug, pushed_days: 3, min_stars: 50, per_page: 20, max_pages: 2, sort: 'updated' },
      intervalMinutes: 2880,
      priority: 6,
      hourlyBudget: 2,
    });
  }
  return seeds;
}

export interface TopicScanSeed {
  topic: string;
  categorySlug: string;
  priority: number;
  intervalMinutes: number;
  maxPages: number;
}

export function buildTopicScanSeeds(): TopicScanSeed[] {
  const seen = new Set<string>();
  const seeds: TopicScanSeed[] = [];
  for (const category of CATEGORIES) {
    for (const topic of category.topics) {
      const normalized = topic.toLowerCase();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      seeds.push({
        topic: normalized,
        categorySlug: category.slug,
        priority: category.sortOrder <= 8 ? 2 : 6,
        intervalMinutes: 4320,
        maxPages: 2,
      });
    }
  }
  for (const extra of ['open-source', 'selfhosted', 'developer-tools', 'productivity-tools', 'local-first', 'static-site-generator', 'home-assistant', 'command-line-tool']) {
    if (seen.has(extra)) continue;
    seen.add(extra);
    seeds.push({ topic: extra, categorySlug: 'developer-tools', priority: 9, intervalMinutes: 7200, maxPages: 1 });
  }
  return seeds;
}

export const CONTENT_LIMITS = {
  titleZh: 28,
  taglineZh: 40,
  summaryZh: 200,
  summaryMin: 60,
  featureName: 20,
  featureDetail: 48,
  highlightName: 16,
  highlightDetail: 60,
  highlight: 60,
  useCase: 30,
  audience: 20,
  reason: 120,
  evidence: 100,
  readmeContextChars: 5000,
  releaseContextChars: 1200,
  maxTechStack: 8,
};

export const PROMPT_VERSION = 'v2';
export const SCHEMA_VERSION = 'v2';
