/* ── Canonical Channel Normalizer & Auto-Categorizer ── */

import type { CategoryKey } from '../types';

const NOISE = /\b(HD|FHD|UHD|4K|1080[pi]?|720p|480p|50fps|60fps|backup|donor|uk|es|th|ar)\b|\[.*?\]|\(.*?\)/gi;

export interface NormalizeResult {
  canonical: string;
  tags: string[];
  isBackup: boolean;
}

/** Strip noise tags and normalize to canonical channel name */
export function normalizeChannelName(raw: string): NormalizeResult {
  const isBackup = /\bbackup\b/i.test(raw);
  const tagMatches = raw.match(/\b(HD|FHD|UHD|4K|1080p|720p|480p|50fps|60fps)\b/gi) || [];
  const tags = [...new Set(tagMatches.map(t => t.toUpperCase()))];
  const canonical = raw.replace(NOISE, '').replace(/\s+/g, ' ').trim() || raw;
  return { canonical, tags, isBackup };
}

/** Generate a URL-safe key from canonical name */
export function generateChannelKey(canonical: string): string {
  return canonical
    .toLowerCase()
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/** Deterministic regex categorization — first match wins */
const RULES: [CategoryKey, RegExp][] = [
  ['bein', /\bbein\b/i],
  ['f1', /\b(f1|formula.?1|motogp|motorsport|sky.?sports.?f1|movistar.?f1|dazn.?f1|f1.?tv)\b/i],
  ['football', /\b(premier|epl|sky.?sports.?(main|football|premier)|tnt.?sport|bt.?sport|usa.?network|optus|astro.?supersport|setanta|dazn|movistar.?la.?liga|m\+.?liga|supersport|true.?premier|monomax)\b/i],
  ['thai', /\b(monomax|mono.?29|true.?(premier|sports)|ais.?play|pptv|thairath|one.?31|workpoint|amarin|t-?sports|ช่อง)\b|[\u0E00-\u0E7F]/i],
  ['international', /.*/],
];

export function categorizeChannel(name: string): CategoryKey {
  for (const [cat, re] of RULES) {
    if (re.test(name)) return cat;
  }
  return 'international';
}

/** Get display label for a category */
export function getCategoryLabel(key: CategoryKey): string {
  const labels: Record<CategoryKey, string> = {
    all: 'All / ทั้งหมด',
    favorites: 'Favorites ★',
    football: '⚽ Football / EPL',
    bein: '📺 beIN SPORTS',
    f1: '🏎️ F1 & Motorsport',
    thai: '🇹🇭 ช่องไทย / Thai TV',
    international: '🌍 International',
  };
  return labels[key] || key;
}
