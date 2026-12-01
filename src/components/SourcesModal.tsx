/* ── SourcesModal — Multi-Source Manager, Raw Paste Importer, Import/Export ── */

import React, { useState, useMemo } from 'react';
import type { Source, AppStore } from '../types';
import { parseRawText } from '../utils/parser';
import { IconX, IconPlus, IconSync, IconTrash, IconExport, IconImport } from './Icons';

interface SourcesModalProps {
  sources: Source[];
  store: AppStore;
  onClose: () => void;
  onAddSource: (source: Source) => void;
  onRemoveSource: (id: string) => void;
  onToggleSource: (id: string) => void;
  onSyncAll: () => void;
  onSyncOne: (id: string) => void;
  onImportPaste: (items: { cid: string; label: string }[]) => void;
  onImportStore: (store: AppStore) => void;
  onExportM3U: () => void;
  onRestorePresets: () => void;
  onPurgeJunk: () => Promise<{ purged: number; remaining: number } | null>;
}

type Tab = 'sources' | 'add' | 'paste' | 'export';

export const SourcesModal: React.FC<SourcesModalProps> = ({
  sources, store, onClose,
  onAddSource, onRemoveSource, onToggleSource,
  onSyncAll, onSyncOne,
  onImportPaste, onImportStore, onExportM3U,
  onRestorePresets, onPurgeJunk,
}) => {
  const [tab, setTab] = useState<Tab>('sources');

  const tabs: { key: Tab; label: string }[] = [
    { key: 'sources', label: 'Sources' },
    { key: 'add', label: '+ Add' },
    { key: 'paste', label: 'Raw Paste' },
    { key: 'export', label: 'Import/Export' },
  ];

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
          <h3 className="text-sm font-semibold">จัดการแหล่งข้อมูล / Sources</h3>
          <button onClick={onClose} className="p-1 hover:text-slate-200"><IconX className="w-4 h-4" /></button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-700 px-4">
          {tabs.map(t => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`px-3 py-2 text-xs font-medium transition-colors ${
                tab === t.key ? 'text-blue-400 border-b-2 border-blue-400' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {tab === 'sources' && (
            <SourcesList
              sources={sources}
              onRemove={onRemoveSource}
              onToggle={onToggleSource}
              onSyncAll={onSyncAll}
              onSyncOne={onSyncOne}
              onRestorePresets={onRestorePresets}
              onPurgeJunk={onPurgeJunk}
            />
          )}
          {tab === 'add' && <AddSourceForm onAdd={(src) => { onAddSource(src); setTab('sources'); }} />}
          {tab === 'paste' && <RawPasteTab onImport={onImportPaste} />}
          {tab === 'export' && (
            <ExportTab
              store={store}
              onImportStore={onImportStore}
              onExportM3U={onExportM3U}
            />
          )}
        </div>
      </div>
    </div>
  );
};

/* ── Sources List ── */

const SourcesList: React.FC<{
  sources: Source[];
  onRemove: (id: string) => void;
  onToggle: (id: string) => void;
  onSyncAll: () => void;
  onSyncOne: (id: string) => void;
  onRestorePresets: () => void;
  onPurgeJunk: () => Promise<{ purged: number; remaining: number } | null>;
}> = ({ sources, onRemove, onToggle, onSyncAll, onSyncOne, onRestorePresets, onPurgeJunk }) => {
  const [purging, setPurging] = useState(false);
  const [purgeMsg, setPurgeMsg] = useState<string | null>(null);

  const handlePurge = async () => {
    setPurging(true);
    setPurgeMsg(null);
    const res = await onPurgeJunk();
    if (res) {
      setPurgeMsg(`ลบช่องขยะออก ${res.purged} ช่อง (เหลือ ${res.remaining} ช่อง)`);
    }
    setPurging(false);
  };

  return (
  <div>
    <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
      <span className="text-xs text-slate-500">{sources.length} source(s)</span>
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          onClick={handlePurge}
          disabled={purging}
          className="btn-ghost py-1 px-2 text-xs border border-slate-700 hover:border-amber-500/50 hover:text-amber-300 transition-colors"
          title="Permanently remove junk-tier channels from store.json"
        >
          🧹 {purging ? 'Cleaning…' : 'Clean Junk Channels'}
        </button>
        <button
          onClick={onRestorePresets}
          className="btn-ghost py-1 px-2 text-xs border border-slate-700 hover:border-blue-500/50 hover:text-blue-400 transition-colors"
          title="Load live-verified source presets"
        >
          ✦ Restore Presets
        </button>
        <button onClick={onSyncAll} className="btn-primary py-1 px-2 text-xs" disabled={sources.filter(s => s.enabled).length === 0}>
          <IconSync className="w-3.5 h-3.5" /> Sync All
        </button>
      </div>
    </div>
    {purgeMsg && (
      <div className="mb-3 px-3 py-1.5 rounded bg-emerald-950/60 border border-emerald-700/40 text-xs text-emerald-300">
        ✓ {purgeMsg}
      </div>
    )}
    {sources.length === 0 ? (
      <div className="text-center py-8 space-y-2">
        <p className="text-sm text-slate-600">ยังไม่มี Source — กด &ldquo;+ Add&rdquo; เพื่อเพิ่ม</p>
        <p className="text-xs text-slate-700">หรือกด <span className="text-blue-500 font-medium">✦ Restore Presets</span> เพื่อโหลด sources ที่ verified แล้ว</p>
      </div>
    ) : (
      <div className="space-y-2">
        {sources.map(src => (
          <div key={src.id} className="flex items-center gap-3 bg-canvas rounded-lg border border-slate-800 px-3 py-2.5">
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={src.enabled}
                onChange={() => onToggle(src.id)}
                className="sr-only peer"
              />
              <div className="w-8 h-4 bg-slate-700 peer-focus:ring-2 peer-focus:ring-blue-500/30 rounded-full peer peer-checked:bg-blue-600 transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:after:translate-x-4" />
            </label>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm text-slate-200 font-medium truncate">{src.name}</span>
                <span className="pill-muted text-[9px] uppercase">{src.type}</span>
              </div>
              <div className="text-[11px] text-slate-500 truncate mt-0.5">{src.url}</div>
              {src.lastSyncAt && (
                <div className="flex items-center gap-2 mt-1 text-[10px] flex-wrap">
                  <span className={
                    src.lastSyncStatus === 'ok' ? 'text-smooth-fg font-medium' :
                    src.lastSyncStatus === 'timeout' ? 'text-unstable-fg font-medium' :
                    'text-dead-fg font-medium'
                  }>
                    {src.lastSyncStatus === 'ok' ? 'OK' :
                     src.lastSyncStatus === 'timeout' ? 'TIMEOUT' : 'ERROR'}
                  </span>
                  {/* Exact error reason */}
                  {src.lastSyncError && src.lastSyncStatus !== 'ok' && (
                    <span className="text-dead-fg/80 font-mono">{src.lastSyncError}</span>
                  )}
                  <span className="text-slate-600">{src.extractedCount} IDs</span>
                  <span className="text-slate-600">{new Date(src.lastSyncAt).toLocaleString('th-TH')}</span>
                </div>
              )}
            </div>
            <button onClick={() => onSyncOne(src.id)} className="btn-ghost py-1 px-1.5" title="Sync this source">
              <IconSync className="w-3.5 h-3.5" />
            </button>
            <button onClick={() => onRemove(src.id)} className="p-1 text-slate-600 hover:text-red-400" title="Remove">
              <IconTrash className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    )}
  </div>
  );
};

/* ── Add Source Form ── */

const SOURCE_TYPES = ['m3u', 'html', 'acestream-api', 'json', 'search'] as const;
type SourceType = typeof SOURCE_TYPES[number];

const TYPE_PLACEHOLDERS: Record<SourceType, string> = {
  'm3u': 'https://iptv-org.github.io/iptv/countries/th.m3u',
  'json': 'https://api.example.com/channels.json',
  'html': 'https://acestreamid.com/',
  'search': 'https://search-ace.stream/?query=sport',
  'acestream-api': 'https://api.acestream.me/all?api_version=1.0&api_key=test_api_key',
};

const TYPE_LABELS: Record<SourceType, string> = {
  'm3u': 'M3U/HLS',
  'json': 'JSON',
  'html': 'HTML',
  'search': 'Search',
  'acestream-api': 'ACE API',
};

const AddSourceForm: React.FC<{ onAdd: (src: Source) => void }> = ({ onAdd }) => {
  const [name, setName] = useState('');
  const [type, setType] = useState<SourceType>('m3u');
  const [url, setUrl] = useState('');

  const submit = () => {
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName || !/^https?:\/\/\S+$/i.test(trimmedUrl)) return;
    onAdd({
      id: `src-${Date.now()}`,
      name: trimmedName,
      type,
      url: trimmedUrl,
      enabled: true,
      lastSyncStatus: null,
      lastSyncAt: null,
      extractedCount: 0,
    });
  };

  return (
    <div className="space-y-3">
      <div>
        <label className="text-xs text-slate-500 mb-1 block">Source Name</label>
        <input className="input" placeholder="My Playlist" value={name} onChange={e => setName(e.target.value)} />
      </div>
      <div>
        <label className="text-xs text-slate-500 mb-1 block">Type</label>
        <div className="flex gap-1.5 flex-wrap">
          {SOURCE_TYPES.map(t => (
            <button
              key={t}
              onClick={() => setType(t)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                type === t ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {TYPE_LABELS[t]}
            </button>
          ))}
        </div>
        {type === 'acestream-api' && (
          <p className="text-[10px] text-slate-600 mt-1.5">
            Queries the Ace Stream public API. Use <code className="text-slate-500">/all</code> for full catalog or <code className="text-slate-500">/search?query=…</code> for keyword search.
          </p>
        )}
        {type === 'm3u' && (
          <p className="text-[10px] text-slate-600 mt-1.5">
            Supports both <code className="text-slate-500">acestream://</code> and direct HLS/HTTP stream URLs — works with iptv-org playlists.
          </p>
        )}
      </div>
      <div>
        <label className="text-xs text-slate-500 mb-1 block">URL</label>
        <input
          className="input font-mono text-xs"
          placeholder={TYPE_PLACEHOLDERS[type]}
          value={url}
          onChange={e => setUrl(e.target.value)}
        />
      </div>
      <div className="flex justify-end">
        <button onClick={submit} disabled={!name.trim() || !url.trim()} className="btn-primary">
          <IconPlus className="w-3.5 h-3.5" /> Add Source
        </button>
      </div>
    </div>
  );
};

/* ── Raw Paste Importer ── */

const RawPasteTab: React.FC<{ onImport: (items: { cid: string; label: string }[]) => void }> = ({ onImport }) => {
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const parsed = useMemo(() => parseRawText(text), [text]);

  React.useEffect(() => {
    setSelected(new Set(parsed.map(p => p.cid)));
  }, [parsed]);

  const toggleItem = (cid: string) => {
    const next = new Set(selected);
    if (next.has(cid)) next.delete(cid);
    else next.add(cid);
    setSelected(next);
  };

  const doImport = () => {
    const items = parsed.filter(p => selected.has(p.cid));
    onImport(items);
    setText('');
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">
        วางข้อความจาก acestreamid.com, search-ace.stream, Telegram, forum ฯลฯ
        ระบบจะดึง Content ID (40-hex) อัตโนมัติ
      </p>
      <textarea
        className="input h-36 font-mono text-xs resize-none"
        placeholder={"Paste text containing Ace Stream IDs here...\n\nExample:\nSky Sports Premier League HD\nabc123def456abc123def456abc123def456abc1\n\nbeIN SPORTS 1\ndef456abc123def456abc123def456abc123def4"}
        value={text}
        onChange={e => setText(e.target.value)}
      />

      {parsed.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs text-slate-500">Found {parsed.length} ID(s)</span>
            <button
              onClick={() => {
                if (selected.size === parsed.length) setSelected(new Set());
                else setSelected(new Set(parsed.map(p => p.cid)));
              }}
              className="text-xs text-blue-400 hover:text-blue-300"
            >
              {selected.size === parsed.length ? 'Deselect all' : 'Select all'}
            </button>
          </div>
          <div className="bg-canvas rounded-md border border-slate-800 max-h-48 overflow-y-auto">
            {parsed.map(item => (
              <label key={item.cid} className="flex items-center gap-2 px-3 py-1.5 border-b border-slate-800/40 hover:bg-panel-hover cursor-pointer">
                <input
                  type="checkbox"
                  checked={selected.has(item.cid)}
                  onChange={() => toggleItem(item.cid)}
                  className="rounded"
                />
                <span className="text-xs text-slate-200 truncate flex-1">{item.label}</span>
                <code className="font-mono text-[10px] text-slate-500 shrink-0">
                  {item.cid.substring(0, 8)}…{item.cid.substring(36)}
                </code>
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="flex justify-end">
        <button onClick={doImport} disabled={selected.size === 0} className="btn-primary">
          <IconImport className="w-3.5 h-3.5" /> Import {selected.size} IDs
        </button>
      </div>
    </div>
  );
};

/* ── Import / Export Tab ── */

const ExportTab: React.FC<{
  store: AppStore;
  onImportStore: (store: AppStore) => void;
  onExportM3U: () => void;
}> = ({ store, onImportStore, onExportM3U }) => {
  const [importError, setImportError] = useState('');

  const exportJSON = () => {
    const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `acedeck-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const importJSON = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (
          data &&
          typeof data === 'object' &&
          data.settings &&
          typeof data.settings === 'object' &&
          Array.isArray(data.sources) &&
          data.channels &&
          typeof data.channels === 'object' &&
          !Array.isArray(data.channels)
        ) {
          onImportStore({
            ...data,
            schedule: Array.isArray(data.schedule) ? data.schedule : [],
          });
          setImportError('');
        } else {
          setImportError('Invalid store format — missing valid settings/sources/channels');
        }
      } catch (err) {
        setImportError(`Parse error: ${err}`);
      }
    };
    input.click();
  };

  const totalChannels = Object.keys(store.channels).length;
  const smoothCount = Object.values(store.channels).filter(ch => {
    const primary = ch.ids.find(id => id.isPrimary) || ch.ids[0];
    return primary?.lastProbe?.rating === 'smooth';
  }).length;

  return (
    <div className="space-y-4">
      {/* Backup */}
      <div className="bg-canvas rounded-lg border border-slate-800 p-4">
        <h4 className="text-sm font-medium text-slate-200 mb-1">Backup / Restore</h4>
        <p className="text-xs text-slate-500 mb-3">Export or import the full AceDeck database (store.json)</p>
        <div className="flex gap-2">
          <button onClick={exportJSON} className="btn-primary text-xs">
            <IconExport className="w-3.5 h-3.5" /> Export JSON Backup
          </button>
          <button onClick={importJSON} className="btn-ghost text-xs">
            <IconImport className="w-3.5 h-3.5" /> Import Backup
          </button>
        </div>
        {importError && <p className="text-xs text-dead-fg mt-2">{importError}</p>}
      </div>

      {/* Export M3U */}
      <div className="bg-canvas rounded-lg border border-slate-800 p-4">
        <h4 className="text-sm font-medium text-slate-200 mb-1">Export Smooth Playlist (.m3u)</h4>
        <p className="text-xs text-slate-500 mb-3">
          Export only verified Smooth Primary IDs as a clean M3U playlist for VLC/Kodi.
          Currently {smoothCount} of {totalChannels} channels rated Smooth.
        </p>
        <button onClick={onExportM3U} disabled={smoothCount === 0} className="btn-primary text-xs">
          <IconExport className="w-3.5 h-3.5" /> Export {smoothCount} Smooth Channels (.m3u)
        </button>
      </div>
    </div>
  );
};

export default SourcesModal;
