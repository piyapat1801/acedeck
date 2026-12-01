/* ── AceDeck Deterministic Broadcast Brand Banner System ── */

export type BannerPattern = 'grid' | 'racing' | 'diagonal' | 'bars' | 'dots';

export interface ChannelBrand {
  label: string;
  accentHex: string;
  bgGradient: string;
  badgeBg: string;
  patternType: BannerPattern;
}

/**
 * Deterministic network-branded visual theme for sleek Broadcast Banners.
 * Never depends on external images — always renders crisp, high-contrast headers.
 */
export function getChannelBrand(channelName: string, category: string): ChannelBrand {
  const n = (channelName || '').toLowerCase();

  // Formula 1 / Motorsport
  if (/\b(sky\s*sports?\s*f1|f1\s*tv|formula\s*1|dazn\s*f1|movistar\s*f1|motogp|motorsport)\b/i.test(n) || category === 'f1') {
    const label = /\bsky\b/i.test(n) ? 'SKY F1' : /\bmotogp\b/i.test(n) ? 'MOTO' : /\beurosport\b/i.test(n) ? 'EURO' : 'F1';
    return {
      label,
      accentHex: '#E10600',
      bgGradient: 'linear-gradient(135deg, #18181B 0%, #2A1012 65%, #3B0B0D 100%)',
      badgeBg: 'bg-red-950/80 text-red-300 border-red-700/50',
      patternType: 'racing',
    };
  }

  // Sky Sports
  if (/\bsky\s*sports?\b/i.test(n)) {
    return {
      label: 'SKY',
      accentHex: '#E11D48',
      bgGradient: 'linear-gradient(135deg, #0B1E3B 0%, #102A54 60%, #2B1028 100%)',
      badgeBg: 'bg-blue-950/80 text-sky-300 border-sky-600/40',
      patternType: 'bars',
    };
  }

  // beIN SPORTS
  if (/\bbein\b/i.test(n) || category === 'bein') {
    return {
      label: 'beIN',
      accentHex: '#7C3AED',
      bgGradient: 'linear-gradient(135deg, #1E0B3E 0%, #2E1065 65%, #3B1278 100%)',
      badgeBg: 'bg-purple-950/80 text-purple-300 border-purple-600/50',
      patternType: 'diagonal',
    };
  }

  // TNT Sports / BT Sport
  if (/\b(tnt\s*sports?|bt\s*sports?)\b/i.test(n)) {
    return {
      label: /\bbt\b/i.test(n) ? 'BT' : 'TNT',
      accentHex: '#D946EF',
      bgGradient: 'linear-gradient(135deg, #1C0A22 0%, #2A0E2E 65%, #3D1245 100%)',
      badgeBg: 'bg-fuchsia-950/80 text-fuchsia-300 border-fuchsia-600/40',
      patternType: 'diagonal',
    };
  }

  // DAZN
  if (/\bdazn\b/i.test(n)) {
    return {
      label: 'DAZN',
      accentHex: '#CAFF00',
      bgGradient: 'linear-gradient(135deg, #0D0D0F 0%, #161813 70%, #222912 100%)',
      badgeBg: 'bg-lime-950/80 text-lime-300 border-lime-500/40',
      patternType: 'grid',
    };
  }

  // Movistar / M+ / LaLiga
  if (/\b(movistar|m\+\.?|laliga|la\s*liga)\b/i.test(n)) {
    return {
      label: 'M+',
      accentHex: '#0EA5E9',
      bgGradient: 'linear-gradient(135deg, #0A1926 0%, #0C2233 65%, #0F3147 100%)',
      badgeBg: 'bg-sky-950/80 text-sky-300 border-sky-600/40',
      patternType: 'grid',
    };
  }

  // Monomax / Mono 29
  if (/\bmono(max|\s*29)\b/i.test(n)) {
    return {
      label: 'MONO',
      accentHex: '#F97316',
      bgGradient: 'linear-gradient(135deg, #181412 0%, #291B12 65%, #3D220F 100%)',
      badgeBg: 'bg-orange-950/80 text-orange-300 border-orange-600/40',
      patternType: 'diagonal',
    };
  }

  // Eurosport
  if (/\beurosport\b/i.test(n)) {
    return {
      label: 'EURO',
      accentHex: '#3B82F6',
      bgGradient: 'linear-gradient(135deg, #0C152B 0%, #14234A 65%, #1E2E5C 100%)',
      badgeBg: 'bg-blue-950/80 text-blue-300 border-blue-600/40',
      patternType: 'dots',
    };
  }

  // ESPN / Fox Sports / Setanta / SuperSport
  if (/\bespn\b/i.test(n)) {
    return {
      label: 'ESPN',
      accentHex: '#EF4444',
      bgGradient: 'linear-gradient(135deg, #1C0D0E 0%, #2D1113 65%, #3F1417 100%)',
      badgeBg: 'bg-red-950/80 text-red-300 border-red-600/40',
      patternType: 'bars',
    };
  }

  if (/\b(setanta|supersport|optus|astro)\b/i.test(n)) {
    const label = /\bsetanta\b/i.test(n) ? 'SET' : /\boptus\b/i.test(n) ? 'OPT' : 'SS';
    return {
      label,
      accentHex: '#F59E0B',
      bgGradient: 'linear-gradient(135deg, #151822 0%, #202430 65%, #2E2514 100%)',
      badgeBg: 'bg-amber-950/80 text-amber-300 border-amber-600/40',
      patternType: 'bars',
    };
  }

  // Thai TV & Sports
  if (category === 'thai' || /[\u0E00-\u0E7F]|\b(true|pptv|thairath|workpoint|amarin|one\s*31|gmm|thai\s*pbs|nation|3hd|7hd|mcot|t-?sports)\b/i.test(n)) {
    let label = 'TH';
    if (/(ช่อง\s*3|3\s*hd|ch\s*3)/i.test(n)) label = 'CH3';
    else if (/(ช่อง\s*7|7\s*hd|ch\s*7)/i.test(n)) label = 'CH7';
    else if (/\bone\s*31\b/i.test(n)) label = 'ONE';
    else if (/\bpptv\b/i.test(n)) label = 'PPTV';
    else if (/\btrue/i.test(n)) label = 'TRUE';
    else if (/\bworkpoint\b/i.test(n)) label = 'WP';
    else if (/\bthairath\b|ไทยรัฐ/i.test(n)) label = 'TR';
    else if (/\bamarin\b|อมรินทร์/i.test(n)) label = 'AMR';

    return {
      label,
      accentHex: '#10B981',
      bgGradient: 'linear-gradient(135deg, #121A1B 0%, #152524 65%, #1A312B 100%)',
      badgeBg: 'bg-emerald-950/80 text-emerald-300 border-emerald-600/40',
      patternType: 'dots',
    };
  }

  // Default fallback monogram (first 2–3 uppercase initials)
  const initials = (channelName || 'TV')
    .replace(/[^a-zA-Z0-9\u0E00-\u0E7F\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0])
    .join('')
    .toUpperCase() || 'TV';

  const catAccent =
    category === 'football' ? '#22C55E' :
    category === 'international' ? '#60A5FA' :
    '#64748B';

  return {
    label: initials.slice(0, 4),
    accentHex: catAccent,
    bgGradient: 'linear-gradient(135deg, #111827 0%, #131A26 65%, #1B2433 100%)',
    badgeBg: 'bg-slate-800/80 text-slate-300 border-slate-700',
    patternType: 'grid',
  };
}
