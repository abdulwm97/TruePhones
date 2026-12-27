import React, { useEffect, useState } from 'react';
import {
  Headphones,
  Volume2,
  SlidersHorizontal,
  ShieldCheck,
  Power,
  Layers,
  UserRound,
  Speaker,
  ChevronDown,
  RotateCcw,
  Search,
  PictureInPicture2
} from 'lucide-react';
import type {
  AppTab,
  DSPState,
  EnvironmentPreset,
  HeadphoneProfile,
  MonitorBandSolo,
  MonitorControllerSettings,
  SnapshotSlot
} from '../types/audio';
import { audioEngine } from '../dsp/audioEngine';
import { formatSnapshotSummary } from '../utils/defaults';

interface TopBarProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  state: DSPState;
  currentHeadphone: HeadphoneProfile | undefined;
  currentEnv: EnvironmentPreset;
  snapshots: SnapshotSlot[];
  activeSnapshotIdx: number | null;
  onRecallSnapshot: (idx: number) => void;
  onStoreSnapshot: (idx: number) => void;
  onToggleBypass: () => void;
  onUpdateMonitor: (patch: Partial<MonitorControllerSettings>) => void;
  onResetMonitor: () => void;
  onOpenHeadphonePicker: () => void;
  onOpenQuickSwitcher: () => void;
  onToggleMiniBar: () => void;
  onRoomPillClick: () => void;
}

const TABS: Array<{ id: AppTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'calibration', label: 'Calibration EQ', icon: SlidersHorizontal },
  { id: 'room', label: 'Room & Translation', icon: Speaker },
  { id: 'hrtf', label: 'Personalized HRTF', icon: UserRound },
  { id: 'multichannel', label: 'Surround / 7.1.4', icon: Layers }
];

const FilterCurveIcon: React.FC<{ type: 'low' | 'mid' | 'high' }> = ({ type }) => {
  if (type === 'low') {
    // Low-Pass curve: flat low, rolling down high
    return (
      <svg width="20" height="12" viewBox="0 0 20 12" className="block" aria-hidden="true">
        <path
          d="M1 3.5 L8.5 3.5 C12 3.5 14 6.2 19 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (type === 'mid') {
    // Band-Pass curve: bell/passband in middle
    return (
      <svg width="20" height="12" viewBox="0 0 20 12" className="block" aria-hidden="true">
        <path
          d="M1 10 C4.5 9.2 5.5 3.2 8 3.2 L12 3.2 C14.5 3.2 15.5 9.2 19 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  // High-Pass curve: rolling up low, flat high
  return (
    <svg width="20" height="12" viewBox="0 0 20 12" className="block" aria-hidden="true">
      <path
        d="M1 10 C6 6.2 8 3.5 11.5 3.5 L19 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
};

const BAND_SOLO_OPTIONS: Array<{
  id: Exclude<MonitorBandSolo, 'off'>;
  shortTag: string;
  label: string;
  title: string;
}> = [
  { id: 'low', shortTag: 'LP', label: 'Low-Pass (<250 Hz)', title: 'Low-Pass Solo: < 250 Hz (LR4)' },
  { id: 'mid', shortTag: 'BP', label: 'Band-Pass (250 Hz–4 kHz)', title: 'Band-Pass Solo: 250 Hz – 4 kHz (LR4)' },
  { id: 'high', shortTag: 'HP', label: 'High-Pass (>4 kHz)', title: 'High-Pass Solo: > 4 kHz (LR4)' }
];

export const TopBar = React.memo<TopBarProps>(({
  activeTab,
  onTabChange,
  state,
  currentHeadphone,
  currentEnv,
  snapshots,
  activeSnapshotIdx,
  onRecallSnapshot,
  onStoreSnapshot,
  onToggleBypass,
  onUpdateMonitor,
  onResetMonitor,
  onOpenHeadphonePicker,
  onOpenQuickSwitcher,
  onToggleMiniBar,
  onRoomPillClick
}) => {
  const mon = state.monitor;
  const brirActive = state.room.enabled && state.room.useStudioBRIR && Boolean(state.studioBRIR);
  const anyMonitorCheck =
    mon.mono ||
    mon.singleCenterSpeaker ||
    mon.sideOnly ||
    mon.dim ||
    mon.soloChannel !== 'none' ||
    mon.swapLR ||
    mon.polarityInvert ||
    mon.bandSolo !== 'off';

  const activeChecks: string[] = [];
  if (mon.mono) activeChecks.push('MONO');
  if (mon.singleCenterSpeaker) activeChecks.push('1-SPK');
  if (mon.sideOnly) activeChecks.push('SIDE');
  if (mon.soloChannel === 'left') activeChecks.push('L');
  if (mon.soloChannel === 'right') activeChecks.push('R');
  if (mon.swapLR) activeChecks.push('L↔R');
  if (mon.polarityInvert) activeChecks.push('Ø');
  if (mon.bandSolo === 'low') activeChecks.push('LP');
  else if (mon.bandSolo === 'mid') activeChecks.push('BP');
  else if (mon.bandSolo === 'high') activeChecks.push('HP');
  if (mon.dim) activeChecks.push('DIM');

  return (
    <div className="shrink-0">
      <header className="h-16 bg-studio-900 border-b border-studio-700/80 px-2 2xl:px-4 flex items-center justify-between gap-1.5 2xl:gap-3 shrink-0">
        {/* Brand + Quick Selectors */}
        <div className="flex items-center gap-1.5 2xl:gap-3 min-w-0">
          <div className="flex items-center gap-1.5 2xl:gap-2 pr-1.5 2xl:pr-3 border-r border-studio-700/80 shrink-0">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-400 to-blue-600 flex items-center justify-center shadow-lg shadow-cyan-500/20">
              <Headphones className="w-4 h-4 text-studio-950 stroke-[2.5]" />
            </div>
            <div className="leading-tight">
              <div className="text-sm font-bold tracking-wider text-studio-100">TRUEPHONES</div>
              <div className="text-[10px] font-mono text-cyan-400 tracking-wide">OPEN STUDIO DSP</div>
            </div>
          </div>

          {/* Always-Visible Collapsible Headphone Picker Pill */}
          <button
            onClick={onOpenHeadphonePicker}
            className="flex items-center gap-1.5 2xl:gap-2 px-2 2xl:px-3 py-1.5 rounded-lg bg-studio-850 hover:bg-studio-800 border border-studio-700 hover:border-cyan-500/50 transition text-left min-w-0 max-w-[250px]"
            title="Open headphone picker & AutoEQ importer"
          >
            <Headphones className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-[9px] uppercase tracking-wider text-studio-400 leading-none truncate">
                {currentHeadphone?.brand || 'Profile'}
              </div>
              <div className="text-xs font-medium text-studio-100 truncate">
                {currentHeadphone?.model || 'Select Headphones'}
              </div>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-studio-400 shrink-0" />
          </button>

          {/* Interactive Active Room Pill */}
          <button
            type="button"
            data-testid="header-room-pill"
            onClick={onRoomPillClick}
            title={
              activeTab === 'room'
                ? 'Open Quick-Switcher (Ctrl+K)'
                : 'Jump to Room & Translation (or press Ctrl+K for Quick-Switcher)'
            }
            className="hidden xl:flex items-center gap-1.5 2xl:gap-2 px-2 2xl:px-3 py-1.5 rounded-lg bg-studio-850 hover:bg-studio-800 border border-studio-700/80 hover:border-cyan-500/50 transition text-left shrink-0 whitespace-nowrap"
          >
            <Volume2
              className={`w-3.5 h-3.5 shrink-0 ${
                state.protection.bypassed
                  ? 'text-amber-400'
                  : state.room.enabled
                    ? 'text-emerald-400'
                    : 'text-studio-500'
              }`}
            />
            <div className="whitespace-nowrap">
              <div className="text-[10px] uppercase tracking-wider text-studio-400 leading-none whitespace-nowrap">
                {state.room.enabled
                  ? state.room.useStudioBRIR && state.studioBRIR
                    ? 'Studio BRIR'
                    : currentEnv.category === 'studios'
                      ? 'Studio'
                      : currentEnv.category === 'cars'
                        ? 'Car'
                        : currentEnv.category === 'phones-portable'
                          ? 'Portable'
                          : 'Club / Home'
                  : 'Room Off'}
              </div>
              <div className="text-xs font-medium text-studio-100 whitespace-nowrap">
                {state.room.enabled
                  ? state.room.useStudioBRIR && state.studioBRIR
                    ? 'Measured IR'
                    : currentEnv.shortLabel
                  : 'EQ Only'}
              </div>
            </div>
          </button>
        </div>

        {/* Primary View Tabs */}
        <nav className="flex items-center gap-0.5 2xl:gap-1 bg-studio-950/70 p-0.5 2xl:p-1 rounded-xl border border-studio-800 shrink-0">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                onClick={() => onTabChange(id)}
                className={`flex items-center gap-1 2xl:gap-1.5 px-1.5 2xl:px-3 py-1.5 rounded-lg text-[11px] 2xl:text-xs font-medium whitespace-nowrap transition ${
                  active
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                    : 'text-studio-400 hover:text-studio-100 border border-transparent hover:bg-studio-800/60'
                }`}
              >
                <Icon className="w-3.5 h-3.5 md:hidden 2xl:block shrink-0" />
                <span className="hidden md:inline">{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right Controls: Quick-Switcher, Mini-Bar, Snapshots, Headroom, Bypass */}
        <div className="flex items-center gap-1 2xl:gap-2 shrink-0">
          {/* Quick-Switcher Trigger (Ctrl+K) */}
          <button
            type="button"
            data-testid="quick-switcher-btn"
            onClick={onOpenQuickSwitcher}
            title="Quick-Switcher — search all 41 rooms & speakers (Ctrl+K)"
            aria-label="Open Quick-Switcher"
            className="w-7 h-7 rounded-lg flex items-center justify-center bg-studio-850 hover:bg-studio-800 border border-studio-700/80 hover:border-cyan-500/50 text-studio-300 hover:text-cyan-300 transition shrink-0"
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          {/* Compact / Mini-Bar Mode Toggle */}
          <button
            type="button"
            data-testid="minibar-toggle-btn"
            onClick={onToggleMiniBar}
            title="Compact / Mini-Bar Mode (float above DAW)"
            aria-label="Enter Mini-Bar Mode"
            className="w-7 h-7 rounded-lg flex items-center justify-center bg-studio-850 hover:bg-studio-800 border border-studio-700/80 hover:border-cyan-500/50 text-studio-300 hover:text-cyan-300 transition shrink-0"
          >
            <PictureInPicture2 className="w-3.5 h-3.5" />
          </button>

          {/* A/B/C/D Snapshots */}
          <div
            className="hidden sm:flex items-center gap-0.5 bg-studio-950/80 p-0.5 rounded-lg border border-studio-700/70"
            title="Click to recall snapshot (1–4) · Shift+Click / Right-Click to store"
          >
            {snapshots.map((snap, idx) => {
              const isActive = activeSnapshotIdx === idx;
              const summary = formatSnapshotSummary(snap.state);
              const slotTitle = snap.populated
                ? `Slot ${snap.label}: ${summary} (Key: ${idx + 1}) — Click to recall · Shift+Click / Right-Click to overwrite`
                : `Slot ${snap.label}: Empty (Key: ${idx + 1}) — Click or Right-Click to store current setup`;
              return (
                <button
                  key={snap.label}
                  title={slotTitle}
                  onClick={(e) => {
                    if (e.shiftKey || !snap.populated) onStoreSnapshot(idx);
                    else onRecallSnapshot(idx);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onStoreSnapshot(idx);
                  }}
                  className={`w-6 2xl:w-7 h-7 rounded-md text-xs font-mono font-semibold transition relative ${
                    isActive
                      ? 'bg-cyan-500 text-studio-950'
                      : snap.populated
                        ? 'text-cyan-300 hover:bg-studio-800'
                        : 'text-studio-500 hover:text-studio-300 hover:bg-studio-850'
                  }`}
                >
                  {snap.label}
                  {snap.populated && !isActive && (
                    <span className="w-1 h-1 rounded-full bg-cyan-400 absolute bottom-1 right-1" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Auto-Headroom + Limiter Badge (isolated meter subscription) */}
          <HeadroomBadge />

          {/* Loudness-Matched Bypass Toggle */}
          <button
            onClick={onToggleBypass}
            title="Toggle global bypass (B)"
            className={`flex items-center gap-1.5 2xl:gap-2 px-2 2xl:px-3 py-1.5 rounded-lg text-xs font-semibold border whitespace-nowrap transition ${
              state.protection.bypassed
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/60 shadow-lg shadow-amber-500/15'
                : 'bg-studio-850 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/10'
            }`}
          >
            <Power className="w-3.5 h-3.5 shrink-0" />
            <div className="leading-none text-left">
              <div>{state.protection.bypassed ? 'BYPASSED' : 'ACTIVE'}</div>
              <div className="text-[9px] font-mono opacity-80 mt-0.5">
                {state.protection.loudnessMatchedBypass ? 'LUFS MATCHED' : 'RAW LEVEL'}
              </div>
            </div>
          </button>
        </div>
      </header>

      {/* Pro Monitor Controller Strip (Global across all tabs) */}
      <div
        role="toolbar"
        aria-label="Pro Monitor Controller"
        className="h-9 bg-studio-950/95 border-b border-studio-800 px-2.5 2xl:px-4 flex items-center justify-between gap-2 overflow-x-auto"
      >
        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden lg:inline text-[9px] font-mono uppercase tracking-widest text-studio-500 pr-1">
            Monitor
          </span>

          {/* Routing Group: MONO / 1-SPK / SIDE / L / R */}
          <div className="flex items-center gap-0.5 bg-studio-900/90 p-0.5 rounded-md border border-studio-800">
            <MonBtn
              active={mon.mono}
              label="MONO"
              title="Sum output to Mono (M)"
              onClick={() => onUpdateMonitor({ mono: !mon.mono })}
            />
            <MonBtn
              active={!brirActive && mon.singleCenterSpeaker}
              disabled={brirActive}
              label="1-SPK"
              title={
                brirActive
                  ? '1-SPK disabled while baked Studio BRIR is active'
                  : 'Single Virtual Center Speaker (0°)'
              }
              onClick={() =>
                onUpdateMonitor({ singleCenterSpeaker: !mon.singleCenterSpeaker })
              }
            />
            <MonBtn
              active={mon.sideOnly}
              label="SIDE"
              title="Listen to Side (L − R) signal only (S)"
              onClick={() => onUpdateMonitor({ sideOnly: !mon.sideOnly })}
            />
            <MonBtn
              active={mon.soloChannel === 'left'}
              label="L"
              title="Solo Left channel"
              onClick={() =>
                onUpdateMonitor({ soloChannel: mon.soloChannel === 'left' ? 'none' : 'left' })
              }
            />
            <MonBtn
              active={mon.soloChannel === 'right'}
              label="R"
              title="Solo Right channel"
              onClick={() =>
                onUpdateMonitor({ soloChannel: mon.soloChannel === 'right' ? 'none' : 'right' })
              }
            />
          </div>

          <span className="w-px h-4 bg-studio-800" />

          {/* Phase & Utility Group: Swap / Polarity / DIM */}
          <div className="flex items-center gap-0.5 bg-studio-900/90 p-0.5 rounded-md border border-studio-800">
            <MonBtn
              active={mon.swapLR}
              label="L↔R"
              title="Swap Left and Right channels"
              onClick={() => onUpdateMonitor({ swapLR: !mon.swapLR })}
            />
            <MonBtn
              active={mon.polarityInvert}
              label="Ø"
              title="Invert output polarity (180° phase flip)"
              onClick={() => onUpdateMonitor({ polarityInvert: !mon.polarityInvert })}
            />
            <MonBtn
              active={mon.dim}
              label="DIM -20dB"
              title="Dim output by -20 dB (D)"
              onClick={() => onUpdateMonitor({ dim: !mon.dim })}
            />
          </div>

          <span className="w-px h-4 bg-studio-800" />

          {/* LR4 3-Band Solo Group (Industry-Standard SVG Filter Curve Icons) */}
          <div className="flex items-center gap-0.5 bg-studio-900/90 p-0.5 rounded-md border border-studio-800">
            {BAND_SOLO_OPTIONS.map((b) => {
              const active = mon.bandSolo === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  data-testid={`band-solo-${b.id}`}
                  aria-label={b.label}
                  aria-pressed={active}
                  title={b.title}
                  onClick={() =>
                    onUpdateMonitor({ bandSolo: active ? 'off' : b.id })
                  }
                  className={`px-2 py-1 rounded flex items-center justify-center transition ${
                    active
                      ? 'bg-amber-500 text-studio-950 shadow-sm shadow-amber-500/30'
                      : 'text-studio-400 hover:text-studio-100 hover:bg-studio-850'
                  }`}
                >
                  <FilterCurveIcon type={b.id} />
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Single Clickable Diagnostic Amber Reset Pill or Clean Stereo badge */}
        <div className="flex items-center gap-2 shrink-0">
          {anyMonitorCheck ? (
            <button
              type="button"
              data-testid="monitor-reset-pill"
              onClick={onResetMonitor}
              title="Click to reset all diagnostic monitor overrides back to clean stereo"
              className="inline-flex items-center gap-1.5 text-[10px] font-mono font-semibold text-amber-200 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/55 rounded-full px-2.5 py-0.5 whitespace-nowrap transition cursor-pointer shadow-sm shadow-amber-500/15"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
              <span>{activeChecks.join(' · ')}</span>
              <span className="text-amber-300/90 inline-flex items-center gap-0.5 pl-1 border-l border-amber-500/35">
                <RotateCcw className="w-2.5 h-2.5" /> Reset
              </span>
            </button>
          ) : (
            <span className="hidden md:inline text-[10px] font-mono text-studio-500 whitespace-nowrap">
              CLEAN STEREO
            </span>
          )}
        </div>
      </div>
    </div>
  );
});

const HeadroomBadge = React.memo(() => {
  const [headroomDb, setHeadroomDb] = useState(() => audioEngine.getLatestMeters().headroomDb);

  useEffect(() => {
    return audioEngine.subscribeMeters((m) => {
      setHeadroomDb((prev) => (Math.abs(m.headroomDb - prev) >= 0.05 ? m.headroomDb : prev));
    });
  }, []);

  return (
    <div
      className="hidden 2xl:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px] font-mono tabular-nums text-emerald-300"
      title="Automatic headroom pre-attenuation + 2ms lookahead true-peak limiter"
    >
      <ShieldCheck className="w-3.5 h-3.5" />
      <span>{headroomDb.toFixed(1)} dB</span>
    </div>
  );
});

interface MonBtnProps {
  active: boolean;
  disabled?: boolean;
  label: string;
  title: string;
  onClick: () => void;
}

const MonBtn: React.FC<MonBtnProps> = ({ active, disabled = false, label, title, onClick }) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    aria-pressed={active}
    title={title}
    className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold whitespace-nowrap transition disabled:opacity-35 disabled:cursor-not-allowed ${
      active
        ? 'bg-amber-500 text-studio-950 shadow-sm shadow-amber-500/30'
        : 'text-studio-400 hover:text-studio-100 hover:bg-studio-850'
    }`}
  >
    {label}
  </button>
);
