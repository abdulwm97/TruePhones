import React, { useMemo, useState } from 'react';
import { Search, Upload, ClipboardPaste, X, Headphones, Info } from 'lucide-react';
import type { HeadphoneProfile, HeadphoneType } from '../types/audio';

interface HeadphonePickerDrawerProps {
  open: boolean;
  onClose: () => void;
  selectedId: string;
  catalog: HeadphoneProfile[];
  customProfiles: HeadphoneProfile[];
  onSelect: (profile: HeadphoneProfile) => void;
  onImportFile: () => void;
  onOpenPaste: () => void;
}

export const HeadphonePickerDrawer = React.memo<HeadphonePickerDrawerProps>(({
  open,
  onClose,
  selectedId,
  catalog,
  customProfiles,
  onSelect,
  onImportFile,
  onOpenPaste
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | HeadphoneType>('all');

  const allProfiles = useMemo(
    () => [...customProfiles, ...catalog],
    [customProfiles, catalog]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allProfiles.filter((p) => {
      if (typeFilter !== 'all' && p.type !== typeFilter) return false;
      if (!q) return true;
      return `${p.brand} ${p.model} ${p.source || ''}`.toLowerCase().includes(q);
    });
  }, [allProfiles, search, typeFilter]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
        onClick={onClose}
      />

      {/* Slide-over drawer */}
      <aside className="relative z-10 w-full max-w-sm bg-studio-900 border-r border-studio-700 h-full flex flex-col shadow-2xl">
        <div className="p-4 border-b border-studio-800 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Headphones className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-studio-100">
                Headphones ({allProfiles.length})
              </h2>
            </div>
            <button
              onClick={onClose}
              className="p-1 rounded-md text-studio-400 hover:text-white hover:bg-studio-800"
              aria-label="Close headphone picker"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex gap-1.5">
            <button
              onClick={() => {
                onClose();
                onImportFile();
              }}
              className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 border border-cyan-500/35 transition"
            >
              <Upload className="w-3.5 h-3.5" /> Import AutoEQ .txt
            </button>
            <button
              onClick={() => {
                onClose();
                onOpenPaste();
              }}
              className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-studio-800 text-studio-200 hover:bg-studio-700 border border-studio-700 transition"
              title="Paste AutoEQ / Oratory1990 text"
            >
              <ClipboardPaste className="w-3.5 h-3.5" /> Paste
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-studio-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search brand or model…"
              className="w-full bg-studio-950 border border-studio-700 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-studio-100 placeholder-studio-500 outline-none focus:border-cyan-500/60"
            />
          </div>

          <div className="flex gap-1">
            {(['all', 'open-back', 'closed-back', 'iem'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTypeFilter(t)}
                className={`flex-1 py-1 rounded text-[10px] font-medium uppercase tracking-wide transition ${
                  typeFilter === t
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                    : 'bg-studio-850 text-studio-400 border border-transparent hover:text-studio-200'
                }`}
              >
                {t === 'all' ? 'All' : t === 'open-back' ? 'Open' : t === 'closed-back' ? 'Closed' : 'IEM'}
              </button>
            ))}
          </div>

          <div className="flex items-start gap-1.5 text-[10px] text-studio-400 bg-studio-950/70 border border-studio-800 rounded-lg p-2 leading-snug">
            <Info className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Every built-in profile is a genuine measured <b className="text-emerald-300">AutoEQ / Oratory1990</b> curve (MIT). Need another model? Import any <b className="text-cyan-300">.txt / .json</b> profile above.
            </span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filtered.map((hp) => {
            const active = hp.id === selectedId;
            return (
              <button
                key={hp.id}
                onClick={() => {
                  onSelect(hp);
                  onClose();
                }}
                className={`w-full text-left px-3 py-2 rounded-lg border transition ${
                  active
                    ? 'bg-cyan-500/15 border-cyan-500/40 text-studio-100'
                    : 'bg-transparent border-transparent hover:bg-studio-850 text-studio-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-studio-400 truncate">
                    {hp.brand}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {hp.isCustom ? (
                      <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 uppercase">
                        Imported
                      </span>
                    ) : hp.source === 'AutoEQ / Oratory1990' ? (
                      <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 uppercase">
                        Measured
                      </span>
                    ) : (
                      <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-studio-800 text-studio-400 uppercase">
                        Flat
                      </span>
                    )}
                    <span
                      className={`text-[9px] font-mono px-1.5 py-0.5 rounded uppercase ${
                        hp.type === 'open-back'
                          ? 'bg-cyan-500/10 text-cyan-300'
                          : hp.type === 'iem'
                            ? 'bg-purple-500/15 text-purple-300'
                            : 'bg-blue-500/15 text-blue-300'
                      }`}
                    >
                      {hp.type === 'open-back' ? 'Open' : hp.type === 'iem' ? 'IEM' : 'Closed'}
                    </span>
                  </div>
                </div>
                <div className="text-xs font-medium mt-0.5 truncate">{hp.model}</div>
              </button>
            );
          })}
          {filtered.length === 0 && (
            <div className="text-xs text-studio-500 text-center py-8 px-3">
              No matches found. Use Import AutoEQ .txt above to add any headphone model.
            </div>
          )}
        </div>
      </aside>
    </div>
  );
});
