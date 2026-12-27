import React from 'react';
import { Headphones, Maximize2, Power, Search } from 'lucide-react';
import type {
  DSPState,
  EnvironmentPreset,
  MonitorControllerSettings,
  SnapshotSlot,
  StudioSpeakerProfile,
  VenueMode
} from '../types/audio';
import { STAGE_CONFIGS } from '../data/stageConfig';
import { formatSnapshotSummary } from '../utils/defaults';

interface MiniBarViewProps {
  state: DSPState;
  currentEnv: EnvironmentPreset;
  studioSpeakers: StudioSpeakerProfile[];
  snapshots: SnapshotSlot[];
  activeSnapshotIdx: number | null;
  onOpenQuickSwitcher: () => void;
  onSelectSpeaker: (speaker: StudioSpeakerProfile) => void;
  onSelectVenueMode: (mode: VenueMode) => void;
  onRecallSnapshot: (idx: number) => void;
  onStoreSnapshot: (idx: number) => void;
  onUpdateMonitor: (patch: Partial<MonitorControllerSettings>) => void;
  onToggleBypass: () => void;
  onExitMiniBar: () => void;
}

export const MiniBarView: React.FC<MiniBarViewProps> = ({
  state,
  currentEnv,
  studioSpeakers,
  snapshots,
  activeSnapshotIdx,
  onOpenQuickSwitcher,
  onSelectSpeaker,
  onSelectVenueMode,
  onRecallSnapshot,
  onStoreSnapshot,
  onUpdateMonitor,
  onToggleBypass,
  onExitMiniBar
}) => {
  const stageCfg = STAGE_CONFIGS[currentEnv.id];
  const isStudio = currentEnv.category === 'studios';
  const groups = stageCfg?.groups || [];
  const activeGroupId = isStudio
    ? groups.find((g) => g.speakerId === state.room.studioSpeakerId)?.id
    : groups.find((g) => g.venueMode === state.room.venueMode)?.id;

  return (
    <div
      data-testid="mini-bar-view"
      className="h-screen w-screen bg-studio-900 text-studio-100 flex items-center justify-between gap-2 px-3 overflow-x-auto border-b border-studio-700"
    >
      {/* Left: Brand + Clickable Room Pill */}
      <div className="flex items-center gap-2 shrink-0">
        <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-cyan-400 to-blue-600 flex items-center justify-center shrink-0">
          <Headphones className="w-3.5 h-3.5 text-studio-950 stroke-[2.5]" />
        </div>
        <button
          type="button"
          onClick={onOpenQuickSwitcher}
          title="Quick-Switcher (Ctrl+K)"
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-studio-850 hover:bg-studio-800 border border-studio-700 text-xs font-medium text-studio-100 whitespace-nowrap transition"
        >
          <Search className="w-3 h-3 text-cyan-400" />
          <span>{state.room.enabled ? currentEnv.shortLabel : 'EQ Only'}</span>
        </button>
      </div>

      {/* Speaker / Mode Switcher */}
      {groups.length > 0 && (
        <div className="flex items-center gap-1 bg-studio-950/80 p-0.5 rounded-lg border border-studio-800 shrink-0">
          {groups.map((g) => {
            const active = g.id === activeGroupId;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => {
                  if (isStudio && g.speakerId) {
                    const sp = studioSpeakers.find((s) => s.id === g.speakerId);
                    if (sp) onSelectSpeaker(sp);
                  } else if (g.venueMode) {
                    onSelectVenueMode(g.venueMode);
                  }
                }}
                className={`px-2 py-1 rounded text-[10px] font-medium whitespace-nowrap transition ${
                  active
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/50'
                    : 'text-studio-400 border border-transparent hover:text-white'
                }`}
              >
                {g.dockLabel}
              </button>
            );
          })}
        </div>
      )}

      {/* A/B/C/D Snapshots */}
      <div className="flex items-center gap-0.5 bg-studio-950/80 p-0.5 rounded-lg border border-studio-700/70 shrink-0">
        {snapshots.map((snap, idx) => {
          const isActive = activeSnapshotIdx === idx;
          const summary = formatSnapshotSummary(snap.state);
          return (
            <button
              key={snap.label}
              type="button"
              title={
                snap.populated
                  ? `Slot ${snap.label}: ${summary} (${idx + 1})`
                  : `Slot ${snap.label}: Empty - Click to store`
              }
              onClick={(e) => {
                if (e.shiftKey || !snap.populated) onStoreSnapshot(idx);
                else onRecallSnapshot(idx);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                onStoreSnapshot(idx);
              }}
              className={`w-6 h-6 rounded text-[11px] font-mono font-semibold transition ${
                isActive
                  ? 'bg-cyan-500 text-studio-950'
                  : snap.populated
                    ? 'text-cyan-300 hover:bg-studio-800'
                    : 'text-studio-500 hover:text-studio-300'
              }`}
            >
              {snap.label}
            </button>
          );
        })}
      </div>

      {/* Right: Mono, Dim, Bypass, Expand */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => onUpdateMonitor({ mono: !state.monitor.mono })}
          title="Mono Sum (M)"
          className={`px-2 py-1 rounded text-[10px] font-mono font-bold border transition ${
            state.monitor.mono
              ? 'bg-amber-500 text-studio-950 border-amber-400'
              : 'bg-studio-850 text-studio-300 border-studio-700 hover:text-white'
          }`}
        >
          MONO
        </button>
        <button
          type="button"
          onClick={() => onUpdateMonitor({ dim: !state.monitor.dim })}
          title="Dim -20 dB (D)"
          className={`px-2 py-1 rounded text-[10px] font-mono font-bold border transition ${
            state.monitor.dim
              ? 'bg-amber-500 text-studio-950 border-amber-400'
              : 'bg-studio-850 text-studio-300 border-studio-700 hover:text-white'
          }`}
        >
          DIM
        </button>
        <button
          type="button"
          onClick={onToggleBypass}
          title="Global Bypass (B)"
          className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border transition ${
            state.protection.bypassed
              ? 'bg-amber-500/20 text-amber-300 border-amber-500/60'
              : 'bg-studio-850 text-emerald-300 border-emerald-500/40'
          }`}
        >
          <Power className="w-3 h-3" />
          <span>{state.protection.bypassed ? 'BYP' : 'ON'}</span>
        </button>
        <button
          type="button"
          data-testid="minibar-expand-btn"
          onClick={onExitMiniBar}
          title="Exit Mini-Bar Mode"
          className="p-1.5 rounded-lg bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-200 hover:text-cyan-300 transition"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
