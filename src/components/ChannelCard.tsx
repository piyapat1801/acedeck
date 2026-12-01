/* ── ChannelCard — Broadcast Banner Header + Canonical Primary/Backup IDs ── */

import React, { useState, useEffect, useRef } from 'react';
import type { Channel, StreamID, TelemetryResult, Settings } from '../types';
import { getChannelCuration } from '../utils/curator';
import { getChannelBrand, type BannerPattern } from '../utils/channelBrand';
import { buildSingleChannelM3U, downloadM3U, isHLSStream, isInfohashStream } from '../utils/m3u';
import {
  IconPlay, IconProbe, IconPin, IconCopy, IconStar, IconStarFilled,
  IconChevron, IconVLC, IconPromote, IconX, IconCheck,
} from './Icons';

interface ChannelCardProps {
  channelKey: string;
  channel: Channel;
  settings: Settings;
  engineOnline: boolean;
  testingCid: string | null;
  onToggleFavorite: (key: string) => void;
  onTestId: (
    cid: string,
    opts?: { streamUrl?: string; protocol?: string; streamKind?: 'content_id' | 'infohash'; channelKey?: string; cidIndex?: number }
  ) => void;
  onPinPrimary: (channelKey: string, cidIndex: number) => void;
  onPromote: (channelKey: string, cidIndex: number) => void;
  onUpdateBanner?: (channelKey: string, bannerUrl: string | undefined) => void;
}

/** Unique stable key for a stream entry — HLS uses streamUrl, Ace uses cid */
function sidKey(sid: StreamID): string {
  return sid.protocol === 'hls' ? (sid.streamUrl ?? 'hls-unknown') : (sid.cid || 'ace-unknown');
}

export const ChannelCard: React.FC<ChannelCardProps> = ({
  channelKey, channel, settings, engineOnline, testingCid,
  onToggleFavorite, onTestId, onPinPrimary, onPromote, onUpdateBanner,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [editingBanner, setEditingBanner] = useState(false);
  const [bannerDraft, setBannerDraft] = useState(channel.bannerUrl || channel.logoUrl || '');

  const activeLogoSrc = channel.bannerUrl || channel.logoUrl || '';

  // Reset image error state if logo URL changes
  useEffect(() => {
    setImgError(false);
  }, [activeLogoSrc]);

  const primary = channel.ids.find(id => id.isPrimary) || channel.ids[0];
  const backups = channel.ids.filter(id => id !== primary);
  const sourceCount = new Set(channel.ids.flatMap(id => id.sources)).size;
  const { tier } = getChannelCuration(channel);
  const brand = getChannelBrand(channel.canonicalName, channel.manualCategory || channel.category);

  if (!primary) return null;

  const isPrimaryHLS = primary.protocol === 'hls' || (!primary.cid && !!primary.streamUrl);

  const saveBanner = () => {
    const trimmed = bannerDraft.trim();
    if (onUpdateBanner) {
      onUpdateBanner(channelKey, trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : undefined);
    }
    setEditingBanner(false);
  };

  const clearBanner = () => {
    setBannerDraft('');
    if (onUpdateBanner) onUpdateBanner(channelKey, undefined);
    setEditingBanner(false);
  };

  return (
    <div className="bg-panel border border-slate-800 rounded-lg hover:border-slate-700 transition-colors overflow-hidden">
      {/* ── Sleek Broadcast Banner Header (h-14) ── */}
      <div
        className="relative h-14 px-3 flex items-center gap-2.5 border-b border-white/5 overflow-hidden select-none"
        style={{ background: brand.bgGradient }}
      >
        {/* Left Accent Strip */}
        <div
          className="absolute left-0 top-0 bottom-0 w-1"
          style={{ backgroundColor: brand.accentHex }}
        />

        {/* Subtle Broadcast SVG Watermark */}
        <BannerPatternSVG pattern={brand.patternType} accentHex={brand.accentHex} />

        {/* Left: Logo Box or Broadcast Emblem */}
        <div className="relative z-10 w-11 h-9 rounded-md bg-black/40 border border-white/10 p-1 flex items-center justify-center backdrop-blur-sm shrink-0">
          {activeLogoSrc && !imgError ? (
            <img
              src={activeLogoSrc}
              alt={channel.canonicalName}
              loading="lazy"
              referrerPolicy="no-referrer"
              className="max-w-full max-h-full object-contain"
              onError={() => setImgError(true)}
            />
          ) : (
            <span
              className="font-bold text-[11px] tracking-tighter leading-none text-white/95 truncate"
              style={{ textShadow: '0 1px 2px rgba(0,0,0,0.6)' }}
            >
              {brand.label}
            </span>
          )}
        </div>

        {/* Middle: Canonical Name + Category Subtitle */}
        <div className="relative z-10 flex-1 min-w-0">
          <h3 className="font-semibold text-slate-100 text-sm leading-tight truncate drop-shadow-sm">
            {channel.canonicalName}
          </h3>
          <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-slate-300/75">
            <span className="uppercase tracking-wider">{channel.manualCategory || channel.category}</span>
            {sourceCount > 1 && (
              <>
                <span className="opacity-40">•</span>
                <span className="text-sky-300">{sourceCount} sources</span>
              </>
            )}
          </div>
        </div>

        {/* Right: Tier Badge, Protocol Badge, Custom Logo Edit, Favorite Star */}
        <div className="relative z-10 flex items-center gap-1 shrink-0">
          {tier === 'S' && (
            <span
              className="px-1.5 py-px rounded text-[10px] font-bold bg-emerald-950/90 text-amber-300 border border-emerald-500/40"
              title="Tier S — Core Target Network"
            >
              S
            </span>
          )}
          {tier === 'A' && (
            <span
              className="px-1.5 py-px rounded text-[10px] font-bold bg-cyan-950/90 text-cyan-300 border border-cyan-500/40"
              title="Tier A — Quality Secondary Network"
            >
              A
            </span>
          )}
          {isPrimaryHLS ? (
            <span className="px-1.5 py-px rounded text-[9px] font-semibold bg-blue-950/90 text-blue-300 border border-blue-600/40">
              HLS
            </span>
          ) : (
            <span className="px-1.5 py-px rounded text-[9px] font-semibold bg-black/45 text-slate-300 border border-white/10">
              ACE
            </span>
          )}
          {onUpdateBanner && (
            <button
              onClick={() => { setBannerDraft(channel.bannerUrl || ''); setEditingBanner(!editingBanner); }}
              className="p-1 text-white/40 hover:text-white/90 transition-colors"
              title="Custom logo / banner URL"
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </button>
          )}
          <button
            onClick={() => onToggleFavorite(channelKey)}
            className="p-0.5 text-white/50 hover:text-yellow-300 transition-colors"
            title="Favorite"
          >
            {channel.favorite
              ? <IconStarFilled className="w-4 h-4 text-yellow-400 drop-shadow" />
              : <IconStar className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Optional Custom Banner/Logo URL Editor */}
      {editingBanner && (
        <div className="px-3 py-2 bg-canvas border-b border-slate-800 flex items-center gap-1.5">
          <input
            className="input py-1 px-2 text-[11px] font-mono flex-1"
            placeholder="https://…/logo.png (custom logo URL)"
            value={bannerDraft}
            onChange={e => setBannerDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') saveBanner(); if (e.key === 'Escape') setEditingBanner(false); }}
          />
          <button onClick={saveBanner} className="p-1 text-emerald-400 hover:text-emerald-300" title="Save logo URL">
            <IconCheck className="w-3.5 h-3.5" />
          </button>
          {(channel.bannerUrl || bannerDraft) && (
            <button onClick={clearBanner} className="px-1.5 py-0.5 text-[10px] text-slate-400 hover:text-red-400" title="Revert to default">
              Clear
            </button>
          )}
          <button onClick={() => setEditingBanner(false)} className="p-1 text-slate-500 hover:text-slate-300" title="Cancel">
            <IconX className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Primary ID */}
      <div className="px-3 py-2">
        <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-blue-500 inline-block" />
          Primary
          {primary.isPinned && <span className="text-yellow-500">(Pinned)</span>}
        </div>
        <StreamIDRow
          sid={primary}
          settings={settings}
          engineOnline={engineOnline}
          isTesting={testingCid === sidKey(primary)}
          onTest={() =>
            onTestId(sidKey(primary), {
              streamUrl: primary.streamUrl ?? undefined,
              protocol: primary.protocol,
              streamKind: isInfohashStream(primary) ? 'infohash' : 'content_id',
              channelKey,
              cidIndex: channel.ids.indexOf(primary),
            })
          }
          onPin={() => onPinPrimary(channelKey, channel.ids.indexOf(primary))}
          isPrimary
        />
      </div>

      {/* Backups */}
      {backups.length > 0 && (
        <div className="border-t border-slate-800/60">
          <button
            onClick={() => setExpanded(!expanded)}
            className="w-full flex items-center gap-1.5 px-3 py-1.5 text-[10px] uppercase tracking-wider text-slate-500 hover:text-slate-400 transition-colors"
          >
            <IconChevron className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
            Backup ({backups.length})
          </button>
          {expanded && (
            <div className="px-3 pb-2 space-y-1.5">
              {backups.map((sid) => (
                <StreamIDRow
                  key={sidKey(sid)}
                  sid={sid}
                  settings={settings}
                  engineOnline={engineOnline}
                  isTesting={testingCid === sidKey(sid)}
                  onTest={() =>
                    onTestId(sidKey(sid), {
                      streamUrl: sid.streamUrl ?? undefined,
                      protocol: sid.protocol,
                      streamKind: isInfohashStream(sid) ? 'infohash' : 'content_id',
                      channelKey,
                      cidIndex: channel.ids.indexOf(sid),
                    })
                  }
                  onPin={() => onPinPrimary(channelKey, channel.ids.indexOf(sid))}
                  onPromote={() => onPromote(channelKey, channel.ids.indexOf(sid))}
                  isPrimary={false}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* ── Subtle Inline SVG Broadcast Pattern ── */

const BannerPatternSVG: React.FC<{ pattern: BannerPattern; accentHex: string }> = ({ pattern, accentHex }) => {
  if (pattern === 'racing') {
    return (
      <svg className="absolute inset-0 w-full h-full opacity-10 pointer-events-none" preserveAspectRatio="none" viewBox="0 0 200 56">
        <path d="M130 0 L150 0 L132 56 L112 56 Z" fill={accentHex} />
        <path d="M158 0 L170 0 L152 56 L140 56 Z" fill="#ffffff" />
        <path d="M176 0 L182 0 L164 56 L158 56 Z" fill={accentHex} />
      </svg>
    );
  }
  if (pattern === 'bars') {
    return (
      <svg className="absolute inset-0 w-full h-full opacity-10 pointer-events-none" preserveAspectRatio="none" viewBox="0 0 200 56">
        <rect x="135" y="0" width="8" height="56" fill={accentHex} />
        <rect x="148" y="0" width="4" height="56" fill="#ffffff" />
        <rect x="158" y="0" width="18" height="56" fill={accentHex} opacity="0.5" />
      </svg>
    );
  }
  if (pattern === 'diagonal') {
    return (
      <svg className="absolute inset-0 w-full h-full opacity-10 pointer-events-none" preserveAspectRatio="none" viewBox="0 0 200 56">
        <line x1="120" y1="56" x2="165" y2="0" stroke={accentHex} strokeWidth="6" />
        <line x1="142" y1="56" x2="187" y2="0" stroke="#ffffff" strokeWidth="2" />
        <line x1="160" y1="56" x2="205" y2="0" stroke={accentHex} strokeWidth="4" />
      </svg>
    );
  }
  if (pattern === 'dots') {
    return (
      <svg className="absolute inset-0 w-full h-full opacity-10 pointer-events-none" viewBox="0 0 200 56" preserveAspectRatio="xMaxYMid slice">
        {[140, 152, 164, 176, 188].map(cx =>
          [12, 24, 36, 48].map(cy => (
            <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="1.5" fill="#ffffff" />
          ))
        )}
      </svg>
    );
  }
  return (
    <svg className="absolute inset-0 w-full h-full opacity-10 pointer-events-none" preserveAspectRatio="none" viewBox="0 0 200 56">
      <path d="M0 28 H200 M120 0 V56 M160 0 V56" stroke="#ffffff" strokeWidth="0.75" />
    </svg>
  );
};

/* ── Single Stream ID Row ── */

interface StreamIDRowProps {
  sid: StreamID;
  settings: Settings;
  engineOnline: boolean;
  isTesting: boolean;
  onTest: () => void;
  onPin: () => void;
  onPromote?: () => void;
  isPrimary: boolean;
}

const StreamIDRow: React.FC<StreamIDRowProps> = ({
  sid, settings, engineOnline, isTesting, onTest, onPin, onPromote, isPrimary,
}) => {
  const [copied, setCopied] = useState(false);
  const [playErr, setPlayErr] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const errTimerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    return () => {
      clearTimeout(copyTimerRef.current);
      clearTimeout(errTimerRef.current);
    };
  }, []);

  const isHLS = isHLSStream(sid);
  const streamUrl = sid.streamUrl ?? '';
  const isInfohash = isInfohashStream(sid);
  const copyValue = isHLS ? streamUrl : sid.cid;

  const copyId = () => {
    const finish = () => {
      setCopied(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(copyValue).then(finish).catch(() => {
        try {
          const ta = document.createElement('textarea');
          ta.value = copyValue;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          finish();
        } catch {}
      });
    }
  };

  /** Ace: preflight-verified launch in Ace Player HD via Engine API */
  const playAcestream = async () => {
    setPlayErr(null);
    if (engineOnline) {
      setLaunching(true);
      try {
        const res = await fetch('/api/engine/play', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cid: sid.cid,
            streamKind: isInfohash ? 'infohash' : 'content_id',
          }),
        });
        const data = res.ok ? await res.json() : null;
        setLaunching(false);
        if (data?.ok) return;
        if (data?.dead) {
          setPlayErr('Offline');
          clearTimeout(errTimerRef.current);
          errTimerRef.current = setTimeout(() => setPlayErr(null), 3500);
          return;
        }
      } catch {
        setLaunching(false);
      }
    }
    if (isInfohash) {
      openAceInPlayer();
    } else {
      window.open(`acestream://${sid.cid}`, '_blank');
    }
  };

  /** Ace: download 1-click .m3u pointing at local engine */
  const openAceInPlayer = () => {
    const m3u = buildSingleChannelM3U(sid.originalName, sid, settings);
    downloadM3U(m3u, `${sid.originalName.replace(/[^a-zA-Z0-9]/g, '_')}.m3u`);
  };

  /** HLS: download 1-click .m3u pointing directly at the HLS URL */
  const openHLSInPlayer = () => {
    const m3u = buildSingleChannelM3U(sid.originalName, sid, settings);
    downloadM3U(m3u, `${sid.originalName.replace(/[^a-zA-Z0-9]/g, '_')}_hls.m3u`);
  };

  const probe = sid.lastProbe;
  const canTest = isHLS ? true : engineOnline;

  const displayLabel = isHLS
    ? (streamUrl.length > 44 ? '…' + streamUrl.slice(-36) : streamUrl)
    : (sid.cid ? `${sid.cid.substring(0, 8)}…${sid.cid.substring(36)}` : '—');

  return (
    <div className="flex items-center gap-2 group">
      {/* Health Indicator */}
      <HealthPill probe={probe} />

      {/* Protocol badge */}
      {isHLS ? (
        <span className="px-1 py-px rounded text-[9px] bg-blue-950 text-blue-400 font-semibold border border-blue-800/50 shrink-0">
          HLS
        </span>
      ) : (
        <span className="px-1 py-px rounded text-[9px] bg-slate-800 text-slate-500 font-semibold shrink-0">
          ACE
        </span>
      )}

      {/* ID / URL */}
      <code
        className="font-mono text-[11px] text-slate-400 truncate min-w-0 flex-shrink"
        title={isHLS ? streamUrl : sid.cid}
      >
        {displayLabel}
      </code>

      {/* Quality Tags */}
      {sid.qualityTags.map(tag => (
        <span key={tag} className="px-1 py-px rounded text-[9px] bg-slate-800 text-slate-400 font-medium shrink-0">
          {tag}
        </span>
      ))}

      {/* Telemetry Metrics */}
      {probe && probe.rating !== 'untested' && (
        <span className="hidden sm:inline-flex items-center gap-1.5 text-[10px] text-slate-500 font-mono shrink-0">
          {probe.peers >= 0 && <span>{probe.peers}p</span>}
          {probe.avgSpeedKbps > 0 && <span>{probe.avgSpeedKbps}KB/s</span>}
          {probe.startupMs !== null && <span>{(probe.startupMs / 1000).toFixed(1)}s</span>}
          {probe.isMock && <span className="text-yellow-600 font-sans text-[9px]">MOCK</span>}
        </span>
      )}

      {/* Spacer */}
      <div className="flex-1" />

      {/* Actions */}
      <div className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity">
        {isHLS ? (
          <>
            <button
              onClick={openHLSInPlayer}
              className="p-1 hover:text-blue-400 transition-colors"
              title="Play in VLC/PotPlayer (1-click .m3u)"
            >
              <IconPlay className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => window.open(streamUrl, '_blank')}
              className="p-1 hover:text-orange-400 transition-colors"
              title="Open direct .m3u8 URL"
            >
              <IconVLC className="w-3.5 h-3.5" />
            </button>
          </>
        ) : (
          <>
            {playErr && (
              <span className="px-1.5 py-px rounded text-[9px] bg-red-950/90 text-red-300 border border-red-700/50 mr-0.5">
                {playErr}
              </span>
            )}
            <button
              onClick={playAcestream}
              disabled={launching}
              className={`p-1 hover:text-blue-400 transition-colors ${launching ? 'opacity-40 animate-pulse' : ''}`}
              title={launching ? 'Checking stream…' : 'Play in Ace Player HD'}
            >
              <IconPlay className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={openAceInPlayer}
              className="p-1 hover:text-orange-400 transition-colors"
              title="Open in VLC/Player (.m3u)"
            >
              <IconVLC className="w-3.5 h-3.5" />
            </button>
          </>
        )}

        <button
          onClick={onTest}
          disabled={!canTest || isTesting}
          className="p-1 hover:text-cyan-400 transition-colors disabled:opacity-30"
          title={
            isTesting ? 'Testing…' :
            isHLS ? 'Test HLS stream (no engine needed)' :
            engineOnline ? 'Test Now' : 'Engine offline'
          }
        >
          <IconProbe className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} />
        </button>

        {isPrimary ? (
          <button
            onClick={onPin}
            className="p-1 hover:text-yellow-400 transition-colors"
            title={sid.isPinned ? 'Unpin' : 'Pin Primary'}
          >
            <IconPin className={`w-3.5 h-3.5 ${sid.isPinned ? 'text-yellow-400' : ''}`} />
          </button>
        ) : (
          onPromote && (
            <button onClick={onPromote} className="p-1 hover:text-green-400 transition-colors" title="Promote to Primary">
              <IconPromote className="w-3.5 h-3.5" />
            </button>
          )
        )}

        <button
          onClick={copyId}
          className="p-1 hover:text-slate-200 transition-colors"
          title={isHLS ? 'Copy stream URL' : 'Copy Content ID'}
        >
          {copied ? <IconCheck className="w-3.5 h-3.5 text-green-400" /> : <IconCopy className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );
};

/* ── Health Status Pill ── */

const HealthPill: React.FC<{ probe: TelemetryResult | null }> = ({ probe }) => {
  if (!probe || probe.rating === 'untested') {
    return <span className="pill-muted text-[10px]">untested</span>;
  }

  const cls =
    probe.rating === 'smooth' ? 'pill-smooth' :
    probe.rating === 'unstable' ? 'pill-unstable' :
    'pill-dead';

  return (
    <span className={`${cls} text-[10px]`}>
      {probe.rating === 'smooth' && '●'}
      {probe.rating === 'unstable' && '◐'}
      {probe.rating === 'dead' && '✕'}
      {' '}{probe.score}
    </span>
  );
};

export default ChannelCard;
