// ── AceDeck Smart Channel Curation & Quality Scoring Engine (Server) ──

const HARD_JUNK_RE = /\b(xxx|18\+|adult|erotic|porn|brazzers|hustler|penthouse|playboy|dorcel|redlight|vivid|sex|naughty|babes|strip|casino|gambl\w*|bet365|1xbet|teleshop\w*|shopping|home\s*shop|test\s*card|color\s*bars|offline|no\s*signal|unknown|unnamed|placeholder)\b|^[a-f0-9]{32,40}$/i;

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
  // Thai TV & Sports (Clean Whitelist)
  /(ช่อง\s*3|3\s*hd|ch\s*3\b|channel\s*3\b)/i,
  /(ช่อง\s*7|7\s*hd|ch\s*7\b|channel\s*7\b)/i,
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
  /\bmcot\b|ช่อง\s*9/i,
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

// Non-Latin heavy scripts (Cyrillic, Arabic, Hebrew, CJK, Devanagari, etc.)
const NON_TARGET_SCRIPT_RE = /[\u0400-\u04FF\u0600-\u06FF\u0590-\u05FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0900-\u097F]/;

// Obscure local/religious/news junk patterns when not in Tier S/A
const SOFT_JUNK_RE = /\b(church|gospel|bible|jesus|allah|quran|islam|church|worship|prayer|parliament|senate|municipal|weather|traffic|webcam|cam\s*\d+|cctv|radio|fm\s*\d+|music\s*box|karaoke|promo|barker|info\s*channel)\b/i;

/**
 * Classify a channel into tier: 'S' | 'A' | 'B' | 'junk' and compute curationScore (0–100).
 */
export function curateChannel(channel) {
  const name = (channel?.canonicalName || '').trim();
  const ids = Array.isArray(channel?.ids) ? channel.ids : [];
  const sampleNames = [name, ...ids.slice(0, 3).map(i => i.originalName || '')].filter(Boolean);
  const combined = sampleNames.join(' ');

  // 1. Hard Junk Blacklist
  if (!name || name.length < 2 || HARD_JUNK_RE.test(name) || HARD_JUNK_RE.test(combined)) {
    return { tier: 'junk', curationScore: 0 };
  }

  // Check explicit low availability if all IDs report availability < 0.2
  const availVals = ids.map(i => i.availability).filter(v => typeof v === 'number');
  if (availVals.length > 0 && Math.max(...availVals) < 0.2) {
    return { tier: 'junk', curationScore: 5 };
  }

  // 2. Tier S — Core Target Networks
  let tier = null;
  if (TIER_S_RE.some(re => re.test(name) || re.test(combined))) {
    tier = 'S';
  }
  // 3. Tier A — Quality Secondary Sports & Major International TV
  else if (TIER_A_RE.some(re => re.test(name) || re.test(combined))) {
    tier = 'A';
  }
  // 4. Reject non-target scripts (Cyrillic/Arabic/etc.) and soft junk if not Tier S/A
  else if (NON_TARGET_SCRIPT_RE.test(name) || SOFT_JUNK_RE.test(name)) {
    return { tier: 'junk', curationScore: 5 };
  }
  // 5. Tier B — Readable English/Thai sports channels
  else if (TIER_B_SPORTS_RE.test(name)) {
    tier = 'B';
  }
  // 6. Everything else is noise/junk
  else {
    return { tier: 'junk', curationScore: 10 };
  }

  // Compute composite curationScore (0–100)
  let score = tier === 'S' ? 60 : tier === 'A' ? 42 : 24;

  // Quality tag bonus (+10)
  const hasHiRes = ids.some(id =>
    (id.qualityTags || []).some(t => /^(FHD|1080P|4K|UHD|50FPS|60FPS)$/i.test(t)) ||
    /\b(FHD|1080p|4K|UHD|50fps|60fps)\b/i.test(id.originalName || '')
  );
  if (hasHiRes) score += 10;

  // Multi-source bonus (+15)
  const sourceCount = new Set(ids.flatMap(id => id.sources || [])).size;
  if (sourceCount > 1) score += 15;

  // Backup IDs bonus (+5 each, max +20)
  const backupCount = Math.max(0, ids.length - 1);
  score += Math.min(20, backupCount * 5);

  // Availability bonus (+15 if >= 0.7)
  if (availVals.length > 0 && Math.max(...availVals) >= 0.7) {
    score += 15;
  }

  // Health rating adjustment
  const primary = ids.find(i => i.isPrimary) || ids[0];
  const rating = primary?.lastProbe?.rating;
  if (rating === 'smooth') score += 10;
  else if (rating === 'dead') score = Math.max(0, score - 25);

  return {
    tier,
    curationScore: Math.max(0, Math.min(100, Math.round(score))),
  };
}

/**
 * Apply curation metadata (`tier`, `curationScore`) to every channel in a channels map.
 * Optionally purges `junk` channels when `purgeJunk === true`.
 */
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
