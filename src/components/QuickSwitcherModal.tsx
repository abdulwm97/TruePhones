import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X, Building2, Car, Smartphone, Speaker, CornerDownLeft } from 'lucide-react';
import { buildAllQuickSwitchTargets, type QuickSwitchTarget } from '../utils/defaults';

interface QuickSwitcherModalProps {
  open: boolean;
  activeEnvId: string;
  activeSpeakerId: string;
  activeVenueMode: string;
  onClose: () => void;
  onSelect: (target: QuickSwitchTarget) => void;
}

const CATEGORY_ICON: Record<QuickSwitchTarget['category'], React.ComponentType<{ className?: string }>> = {
  studios: Building2,
  cars: Car,
  'phones-portable': Smartphone,
  'club-home': Speaker
};

export const QuickSwitcherModal: React.FC<QuickSwitcherModalProps> = ({
  open,
  activeEnvId,
  activeSpeakerId,
  activeVenueMode,
  onClose,
  onSelect
}) => {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const allTargets = useMemo(() => buildAllQuickSwitchTargets(), []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allTargets;
    const tokens = q.split(/\s+/).filter(Boolean);
    return allTargets.filter((t) => tokens.every((tok) => t.searchText.includes(tok)));
  }, [allTargets, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setCursor(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const item = listRef.current?.querySelector(`[data-qs-idx="${cursor}"]`) as HTMLElement | null;
    item?.scrollIntoView({ block: 'nearest' });
  }, [cursor, open]);

  if (!open) return null;

  const isCurrent = (t: QuickSwitchTarget) => {
    if (t.envId !== activeEnvId) return false;
    if (t.category === 'studios') return t.speakerId === activeSpeakerId;
    return t.venueMode === activeVenueMode;
  };

  return (
    <div
      data-testid="quick-switcher-modal"
      className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-start justify-center pt-[10vh] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-studio-900 border border-studio-700 rounded-2xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col max-h-[72vh]">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-studio-800">
          <Search className="w-4 h-4 text-cyan-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Jump to any room or speaker (${allTargets.length} targets)...`}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCursor((c) => (filtered.length ? (c + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((c) => (filtered.length ? (c - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === 'Enter' && filtered[cursor]) {
                e.preventDefault();
                onSelect(filtered[cursor]);
                onClose();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            className="flex-1 bg-transparent text-sm text-studio-100 placeholder:text-studio-500 outline-none"
          />
          <span className="hidden sm:inline text-[10px] font-mono text-studio-500 px-1.5 py-0.5 rounded bg-studio-950 border border-studio-800">
            ESC
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Quick-Switcher"
            className="text-studio-400 hover:text-white transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={listRef} className="overflow-y-auto p-2 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-studio-500 font-mono">
              No matching room or speaker for &quot;{query}&quot;
            </div>
          ) : (
            filtered.map((target, idx) => {
              const Icon = CATEGORY_ICON[target.category];
              const selected = idx === cursor;
              const current = isCurrent(target);
              return (
                <button
                  key={target.id}
                  type="button"
                  data-qs-idx={idx}
                  data-testid="quick-switcher-item"
                  onMouseEnter={() => setCursor(idx)}
                  onClick={() => {
                    onSelect(target);
                    onClose();
                  }}
                  className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-3 text-left transition ${
                    selected
                      ? 'bg-cyan-500/20 border border-cyan-500/50 text-white'
                      : 'border border-transparent text-studio-200 hover:bg-studio-850'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        selected || current ? 'text-cyan-300' : 'text-studio-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate flex items-center gap-1.5">
                        <span className="truncate">{target.envName}</span>
                        {target.speakerLabel && (
                          <span className="text-[10px] font-mono px-1.5 py-0 rounded bg-studio-950/90 border border-studio-700 text-cyan-300 shrink-0">
                            {target.speakerLabel}
                          </span>
                        )}
                        {current && (
                          <span className="text-[9px] font-mono uppercase px-1 rounded bg-emerald-500/20 text-emerald-300 shrink-0">
                            Active
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-studio-400 font-mono">
                        {target.categoryLabel} · RT60 {target.rt60Sec.toFixed(2)}s
                      </div>
                    </div>
                  </div>
                  {selected && <CornerDownLeft className="w-3.5 h-3.5 text-cyan-300 shrink-0" />}
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-1.5 border-t border-studio-800 bg-studio-950/70 flex items-center justify-between text-[10px] font-mono text-studio-500">
          <span>
            {filtered.length} / {allTargets.length} targets
          </span>
          <span>↑↓ Navigate · Enter Jump · Ctrl+K Toggle</span>
        </div>
      </div>
    </div>
  );
};
