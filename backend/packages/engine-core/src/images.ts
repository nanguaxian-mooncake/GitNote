function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const PALETTE = [
  ['#3B5BDB', '#9C36B5'],
  ['#0B7285', '#2F9E44'],
  ['#C2255C', '#F08C00'],
  ['#5F3DC4', '#1098AD'],
  ['#2B8A3E', '#66A80F'],
  ['#862E9C', '#E64980'],
  ['#1864AB', '#5C940D'],
  ['#A61E4D', '#364FC7'],
];

const LANGUAGE_COLORS: Record<string, string> = {
  Kotlin: '#7F52FF',
  TypeScript: '#3178C6',
  JavaScript: '#F7DF1E',
  Python: '#3776AB',
  Rust: '#DEA584',
  Go: '#00ADD8',
  Swift: '#FA7343',
  Dart: '#0175C2',
  Java: '#B07219',
  'C++': '#F34B7D',
  C: '#555555',
  Shell: '#89E051',
  HTML: '#E34C26',
  Vue: '#41B883',
};

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function buildGeneratedCoverSvg(options: { repoName: string; fullName: string; language?: string | null; category?: string | null }): string {
  const name = options.repoName || options.fullName;
  const [a, b] = PALETTE[hashString(options.fullName) % PALETTE.length] ?? PALETTE[0];
  const langColor = (options.language && LANGUAGE_COLORS[options.language]) || '#FFFFFF';
  const title = xmlEscape(name.length > 24 ? `${name.slice(0, 23)}…` : name);
  const owner = xmlEscape(options.fullName.split('/')[0] ?? '');
  const lang = xmlEscape(options.language ?? 'Open Source');
  const category = xmlEscape(options.category ?? '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${xmlEscape(name)}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${a}"/>
      <stop offset="1" stop-color="${b}"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#g)"/>
  <circle cx="1040" cy="110" r="180" fill="#ffffff" fill-opacity="0.08"/>
  <circle cx="140" cy="560" r="140" fill="#000000" fill-opacity="0.08"/>
  <text x="72" y="132" font-family="system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="34" fill="#ffffff" fill-opacity="0.82">${owner}</text>
  <text x="72" y="270" font-family="system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="84" font-weight="700" fill="#ffffff">${title}</text>
  <rect x="72" y="392" width="${Math.min(560, 120 + lang.length * 26)}" height="64" rx="32" fill="#ffffff" fill-opacity="0.16"/>
  <circle cx="112" cy="424" r="12" fill="${langColor}"/>
  <text x="138" y="435" font-family="system-ui, -apple-system, sans-serif" font-size="30" fill="#ffffff">${lang}</text>
  ${category ? `<text x="72" y="540" font-family="system-ui, -apple-system, 'PingFang SC', sans-serif" font-size="28" fill="#ffffff" fill-opacity="0.78">${category}</text>` : ''}
</svg>`;
}

export const GENERATED_COVER_WIDTH = 1200;
export const GENERATED_COVER_HEIGHT = 630;
export const GENERATED_COVER_ASPECT = GENERATED_COVER_WIDTH / GENERATED_COVER_HEIGHT;
