// ── Shared Channel Normalization, Categorization & Curation Rules ──
// Single source of truth used by both server/ and src/ (Node 16+ & Vite/Browser).

const NOISE_RE = /\b(HD|FHD|UHD|4K|1080[pi]?|720p|480p|50fps|60fps|backup|donor|uk|es|th|ar)\b|\[.*?\]|\(.*?\)/gi;
const QUALITY_TAG_RE = /\b(HD|FHD|UHD|4K|1080p|720p|480p|50fps|60fps)\b/gi;

const HARD_JUNK_RE = /(?:^|\W)18\+(?=\W|$)|\b(xxx|adult|erotic|porn|brazzers|hustler|penthouse|playboy|dorcel|redlight|vivid|sex|naughty|babes|strip|casino|gambl\w*|bet365|1xbet|teleshop\w*|shopping|home\s*shop|test\s*card|color\s*bars|offline|no\s*signal|unknown|unnamed|placeholder)\b|^[a-f0-9]{32,40}$/i;

const TIER_S_RE = [
  // Premier League / European Football
  /\bsky\s*sports?\s*(main\s*event|premier\s*league|football|arena|mix|pl)\b/i,
  /\btnt\s*sports?\s*([1-4]|ultimate)?\b/i,
  /\bbt\s*sports?\s*([1-4]|espn)?\b/i,
  /\busa\s*network\b/i,
  /\boptus\s*sport/i,
  /\bastro\s*super\s*sport/i,
  /\bsuper\s*sport\s*(premier\s*league|football|grandstand|variety|la\s*liga|action)/i,
  /\bsetanta\s*sports?/i,
  /\bdazn\s*([1-4]|laliga|la\s*liga|uk|es|de|f1|bar)?\b/i,
  /\b(movistar|m\+?\.?)\s*(la\s*liga|liga\s*de\s*campeones|champions|deportes|f1)\b/i,
  /\btrue\s*premier\s*football/i,
  /\bmonomax\b/i,
  // beIN SPORTS (All)
  /\bbein\s*sports?/i,
  // Formula 1 & Motorsport
  /\bsky\s*sports?\s*f1\b/i,
  /\bf1\s*tv\b|\bformula\s*1\b/i,
  /\beurosport\s*[12]?\b/i,
  /\bmotogp\b/i,
  /\bservus\s*tv\b/i,
  /\borf\s*(1|2|sport)\b/i,
  /\bsrf\s*(1|2|zwei|info)\b/i,
  /\brtl\b(?!.*shopping)/i,
  // Thai TV & Sports (Clean Whitelist — word boundaries prevent "23 HD" matching "3 HD")
  /(ช่อง\s*3(?:\b|[^\d])|\b3\s*hd\b|\bch\s*3\b|\bchannel\s*3\b)/i,
  /(ช่อง\s*7(?:\b|[^\d])|\b7\s*hd\b|\bch\s*7\b|\bchannel\s*7\b)/i,
  /\bone\s*31\b|ช่อง\s*one/i,
  /\bmono\s*29\b/i,
  /\bpptv(\s*hd)?(\s*36)?\b/i,
  /\bthairath\b|ไทยรัฐ/i,
  /\bworkpoint\b|เวิร์คพอยท์/i,
  /\bamarin\b|อมรินทร์/i,
  /\bthai\s*pbs\b|ไทยพีบีเอส/i,
  /\btrue\s*4u\b/i,
  /\bgmm\s*25\b/i,
  /\bnation\s*tv\b/i,
  /\bt-?sports?\b/i,
  /\btrue\s*sports?\b/i,
  /\bais\s*play\b/i,
  /\bnbt\b/i,
  /\bmcot\b|ช่อง\s*9(?:\b|[^\d])/i,
];

const TIER_A_RE = [
  /\bespn\s*([1-4]|deportes|plus|\+|u|news)?\b/i,
  /\bfox\s*sports?\s*([12]|deportes|plus)?\b/i,
  /\bcbs\s*sports?/i,
  /\bnbc\s*sports?/i,
  /\btsn\s*[1-5]?\b/i,
  /\bsport\s*tv\s*[1-6]\b/i,
  /\bcanal\+?\s*sport/i,
  /\beleven\s*sports?/i,
  /\bviaplay\b/i,
  /\bmatch!?\s*(premier|arena|futbol|football|tv)\b/i,
  /\bokko\s*sport/i,
  /\bnfl\s*(network|redzone)\b/i,
  /\bnba\s*tv\b/i,
  /\bufc\b/i,
  /\bwwe\b/i,
  /\bhbo\b/i,
  /\bdiscovery\b/i,
  /\bnational\s*geographic\b|\bnat\s*geo\b/i,
  /\bbbc\s*(one|two|news|world|earth|sport|1|2)\b/i,
  /\bcnn\b/i,
  /\bsky\s*sports?\b/i,
];

const TIER_B_SPORTS_RE = /\b(sport|sports|football|soccer|racing|motorsport|tennis|golf|fight|boxing|nba|nfl|nhl|mlb|cricket|rugby|volley|liga|league|cup|arena|stadium)\b|กีฬา/i;

const NON_TARGET_SCRIPT_RE = /[\u0400-\u04FF\u0600-\u06FF\u0590-\u05FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0900-\u097F]/;

const SOFT_JUNK_RE = /\b(church|gospel|bible|jesus|allah|quran|islam|worship|prayer|parliament|senate|municipal|weather|traffic|webcam|cam\s*\d+|cctv|radio|fm\s*\d+|music\s*box|karaoke|promo|barker|info\s*channel)\b/i;

const CATEGORY_RULES = [
  ['bein', /\bbein\b/i],
  ['f1', /\b(f1|formula.?1|motogp|motorsport|sky.?sports.?f1|movistar.?f1|dazn.?f1|f1.?tv)\b/i],
  ['thai', /\b(monomax|mono.?29|true.?(premier|sports|4u)|ais.?play|pptv|thairath|one.?31|workpoint|amarin|t-?sports|3\s*hd|ch\s*3\b|ch\s*7\b|7\s*hd|gmm|nation|thai\s*pbs|mcot|nbt)\b|[\u0E00-\u0E7F]/i],
  ['football', /\b(premier|epl|sky.?sports.?(main|football|premier)|tnt.?sport|bt.?sport|usa.?network|optus|astro.?supersport|setanta|dazn|movistar.?la.?liga|m\+.?liga|supersport)\b/i],
  ['international', /.*/],
];

/** Strip noise tags and normalize to canonical channel name */
export function normalizeChannelName(raw) {
  const input = String(raw || '').trim();
  const isBackup = /\bbackup\b/i.test(input);
  const tagMatches = input.match(QUALITY_TAG_RE) || [];
  const tags = [...new Set(tagMatches.map(t => t.toUpperCase()))];
  const canonical = input.replace(NOISE_RE, '').replace(/\s+/g, ' ').trim() || input;
  return { canonical, tags, isBackup };
}

/** Deterministic non-empty Unicode-safe channel key (prevents Cyrillic/CJK/Arabic collapsing into "") */
export function generateChannelKey(canonical, fallbackSeed = '') {
  const slug = String(canonical || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/(^-|-$)/g, '');

  if (slug) return slug;

  const seed = String(fallbackSeed || canonical || 'unknown');
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return `ch-${Math.abs(hash).toString(36)}`;
}

/** Deterministic regex categorization — first match wins */
export function categorizeChannel(name) {
  const text = String(name || '');
  for (const [cat, re] of CATEGORY_RULES) {
    if (re.test(text)) return cat;
  }
  return 'international';
}

/** Classify a channel into tier: 'S' | 'A' | 'B' | 'junk' and compute curationScore (0–100). */
export function curateChannel(channel) {
  const name = (channel?.canonicalName || '').trim();
  const ids = Array.isArray(channel?.ids) ? channel.ids : [];
  const sampleNames = [name, ...ids.slice(0, 3).map(i => i.originalName || '')].filter(Boolean);
  const combined = sampleNames.join(' ');

  if (!name || name.length < 2 || HARD_JUNK_RE.test(name) || HARD_JUNK_RE.test(combined)) {
    return { tier: 'junk', curationScore: 0 };
  }

  const availVals = ids.map(i => i.availability).filter(v => typeof v === 'number');
  if (availVals.length > 0 && Math.max(...availVals) < 0.2) {
    return { tier: 'junk', curationScore: 5 };
  }

  let tier;
  if (TIER_S_RE.some(re => re.test(name) || re.test(combined))) {
    tier = 'S';
  } else if (TIER_A_RE.some(re => re.test(name) || re.test(combined))) {
    tier = 'A';
  } else if (NON_TARGET_SCRIPT_RE.test(name) || SOFT_JUNK_RE.test(name)) {
    return { tier: 'junk', curationScore: 5 };
  } else if (TIER_B_SPORTS_RE.test(name)) {
    tier = 'B';
  } else {
    return { tier: 'junk', curationScore: 10 };
  }

  let score = tier === 'S' ? 60 : tier === 'A' ? 42 : 24;

  const hasHiRes = ids.some(id =>
    (id.qualityTags || []).some(t => /^(FHD|1080P|4K|UHD|50FPS|60FPS)$/i.test(t)) ||
    /\b(FHD|1080p|4K|UHD|50fps|60fps)\b/i.test(id.originalName || '')
  );
  if (hasHiRes) score += 10;

  const sourceCount = new Set(ids.flatMap(id => id.sources || [])).size;
  if (sourceCount > 1) score += 15;

  const backupCount = Math.max(0, ids.length - 1);
  score += Math.min(20, backupCount * 5);

  if (availVals.length > 0 && Math.max(...availVals) >= 0.7) {
    score += 15;
  }

  const primary = ids.find(i => i.isPrimary) || ids[0];
  const rating = primary?.lastProbe?.rating;
  if (rating === 'smooth') score += 10;
  else if (rating === 'dead') score = Math.max(0, score - 25);

  return {
    tier,
    curationScore: Math.max(0, Math.min(100, Math.round(score))),
  };
}

/** Apply curation metadata (`tier`, `curationScore`) to every channel in a channels map. */
export function curateChannelMap(channels, { purgeJunk = false } = {}) {
  const out = {};
  const stats = { total: 0, S: 0, A: 0, B: 0, junk: 0, purged: 0 };

  for (const [key, ch] of Object.entries(channels || {})) {
    stats.total++;
    const { tier, curationScore } = curateChannel(ch);
    stats[tier]++;

    if (purgeJunk && tier === 'junk') {
      stats.purged++;
      continue;
    }

    out[key] = {
      ...ch,
      tier,
      curationScore,
    };
  }

  return { channels: out, stats };
}
