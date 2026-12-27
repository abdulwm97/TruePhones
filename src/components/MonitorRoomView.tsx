import React, { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Car,
  Smartphone,
  Speaker,
  ShieldCheck,
  Sparkles,
  Waves,
  Upload,
  Trash2,
  Radio,
  Star,
  X,
  SlidersHorizontal,
  RotateCcw
} from 'lucide-react';
import type {
  CrossfeedMode,
  CustomHRIR,
  DSPState,
  EnvironmentCategory,
  EnvironmentPreset,
  FavoriteCombo,
  StudioSpeakerProfile,
  VenueMode
} from '../types/audio';
import {
  ADVANCED_DSP_STORAGE_KEY,
  getFavoriteLabel,
  loadFavorites,
  makeFavoriteId,
  saveFavorites
} from '../utils/defaults';
import { generateSyntheticStudioBRIR, parseWavBRIRAsync } from '../dsp/sofaParser';
import { audioEngine } from '../dsp/audioEngine';
import { openBinaryFileDialog } from '../utils/platform';
import { ToggleSwitch } from './ToggleSwitch';
import { StudioSlider } from './StudioSlider';
import { VisualStudioStage } from './VisualStudioStage';

interface MonitorRoomViewProps {
  state: DSPState;
  environments: EnvironmentPreset[];
  studioSpeakers: StudioSpeakerProfile[];
  onSelectEnvironment: (env: EnvironmentPreset) => void;
  onSelectSpeaker: (speaker: StudioSpeakerProfile) => void;
  onSelectVenueMode: (mode: VenueMode) => void;
  onSelectFavorite: (fav: FavoriteCombo) => void;
  onSetSpeakerTrim: (trimKey: string, trimDb: number) => void;
  onUpdateRoom: (patch: Partial<DSPState['room']>) => void;
  onUpdateProtection: (patch: Partial<DSPState['protection']>) => void;
  onSetStudioBRIR: (brir: CustomHRIR | null) => void;
}

const CATEGORY_TABS: Array<{
  id: EnvironmentCategory;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'studios', label: 'Studios', icon: Building2 },
  { id: 'cars', label: 'Cars', icon: Car },
  { id: 'phones-portable', label: 'Phones & Portable', icon: Smartphone },
  { id: 'club-home', label: 'Club & Home', icon: Radio }
];

const CROSSFEED_PRESETS = [
  { id: 'produce', label: 'Produce', amount: 0.33, bleedDb: '-14.0 dB', hint: 'Barely-there fatigue relief' },
  { id: 'master', label: 'Master', amount: 0.50, bleedDb: '-10.1 dB', hint: 'Subtle, transparent center anchor' },
  { id: 'mix-open', label: 'Mix Open', amount: 0.65, bleedDb: '-7.5 dB', hint: '±30° nearfield sweet spot for open-backs' },
  { id: 'mix-closed', label: 'Mix Closed', amount: 0.79, bleedDb: '-5.5 dB', hint: 'Breaks closed-back / IEM isolation' },
  { id: 'vintage', label: 'Vintage', amount: 0.95, bleedDb: '-3.5 dB', hint: 'Tames hard-panned classic mixes' }
] as const;

function getEnvIcon(env: EnvironmentPreset) {
  if (env.category === 'cars') return Car;
  if (env.category === 'phones-portable') return Smartphone;
  if (env.category === 'club-home') return Speaker;
  return Building2;
}

function buildDownsampledPath(taps: number[], width: number, height: number, maxPts = 120): string {
  if (!taps.length) return '';
  const step = Math.max(1, Math.floor(taps.length / maxPts));
  let peak = 0;
  for (let i = 0; i < taps.length; i += Math.max(1, Math.floor(step / 2))) {
    const a = Math.abs(taps[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 1e-6 ? 1 / peak : 1;
  const pts: string[] = [];
  for (let i = 0; i < taps.length; i += step) {
    let best = 0;
    const end = Math.min(taps.length, i + step);
    for (let j = i; j < end; j++) {
      if (Math.abs(taps[j]) > Math.abs(best)) best = taps[j];
    }
    const x = (i / Math.max(1, taps.length - 1)) * width;
    const y = height / 2 - best * scale * (height * 0.42);
    pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

export const MonitorRoomView = React.memo<MonitorRoomViewProps>(({
  state,
  environments,
  studioSpeakers,
  onSelectEnvironment,
  onSelectSpeaker,
  onSelectVenueMode,
  onSelectFavorite,
  onSetSpeakerTrim,
  onUpdateRoom,
  onUpdateProtection,
  onSetStudioBRIR
}) => {
  const [brirError, setBrirError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [dragFavId, setDragFavId] = useState<string | null>(null);
  const [favorites, setFavorites] = useState<FavoriteCombo[]>(() => loadFavorites());
  const [showAdvancedDsp, setShowAdvancedDsp] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(ADVANCED_DSP_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    saveFavorites(favorites);
  }, [favorites]);

  useEffect(() => {
    try {
      window.localStorage.setItem(ADVANCED_DSP_STORAGE_KEY, showAdvancedDsp ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
  }, [showAdvancedDsp]);

  const activeEnv = environments.find((e) => e.id === state.room.environmentId) || environments[0];
  const activeSpeaker =
    studioSpeakers.find((s) => s.id === state.room.studioSpeakerId) || studioSpeakers[0];
  const [activeCategory, setActiveCategory] = useState<EnvironmentCategory>(activeEnv.category);

  // Sync visible category tab when active environment changes externally (e.g. snapshot recall)
  useEffect(() => {
    setActiveCategory(activeEnv.category);
  }, [activeEnv.category]);

  const categoryEnvs = useMemo(
    () => environments.filter((e) => e.category === activeCategory),
    [environments, activeCategory]
  );

  const roomOn = state.room.enabled;
  const brirActive = roomOn && state.room.useStudioBRIR && Boolean(state.studioBRIR);
  const algoRoomActive = roomOn && !brirActive;

  const brirPaths = useMemo(() => {
    if (!state.studioBRIR) return { l: '', r: '' };
    return {
      l: buildDownsampledPath(state.studioBRIR.leftTaps, 160, 26),
      r: buildDownsampledPath(state.studioBRIR.rightTaps, 160, 26)
    };
  }, [state.studioBRIR]);

  const loadBrirFromBuffer = async (name: string, buffer: ArrayBuffer) => {
    setBrirError(null);
    const res = await parseWavBRIRAsync(name, buffer, audioEngine.getSampleRate());
    if (res.hrir) {
      onSetStudioBRIR(res.hrir);
    } else {
      setBrirError(res.error);
    }
  };

  const handleBrowseBRIR = async () => {
    const file = await openBinaryFileDialog('.wav');
    if (!file) return;
    await loadBrirFromBuffer(file.name, file.buffer);
  };

  const handleDropBRIR = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.wav')) {
      setBrirError('Please drop a .wav BRIR file (1ch, 2ch stereo, or 4ch true-stereo).');
      return;
    }
    const buf = await file.arrayBuffer();
    await loadBrirFromBuffer(file.name, buf);
  };

  // Symmetrical single-row grid for 3, 4, 5, and 6 environment cards
  const gridColsClass =
    categoryEnvs.length === 3
      ? 'grid grid-cols-1 md:grid-cols-3 gap-2.5'
      : categoryEnvs.length === 5
        ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2'
        : categoryEnvs.length >= 6
          ? 'grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-2'
          : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5';
  const compactCard = categoryEnvs.length >= 5;

  const activeSubLabel = !roomOn
    ? 'Bypassed (EQ Only)'
    : brirActive && state.studioBRIR
      ? state.studioBRIR.name
      : `${activeEnv.name}${
          activeEnv.category === 'studios'
            ? ` · ${activeSpeaker.shortLabel}`
            : state.room.venueMode === 'secondary' && activeEnv.altMode
              ? ` · ${activeEnv.altMode.label}`
              : ''
        }`;

  const activeFavId = makeFavoriteId(
    activeEnv.id,
    activeEnv.category === 'studios' ? activeSpeaker.id : undefined,
    state.room.venueMode
  );
  const isCurrentPinned = favorites.some((f) => f.id === activeFavId);
  const canPinMore = favorites.length < 6;

  const handleTogglePinCurrent = () => {
    if (isCurrentPinned) {
      setFavorites((prev) => prev.filter((f) => f.id !== activeFavId));
    } else if (canPinMore) {
      const next: FavoriteCombo = {
        id: activeFavId,
        environmentId: activeEnv.id,
        studioSpeakerId: activeEnv.category === 'studios' ? activeSpeaker.id : undefined,
        venueMode: activeEnv.category === 'studios' ? 'primary' : state.room.venueMode
      };
      setFavorites((prev) => [...prev, next].slice(0, 6));
    }
  };

  const handleRemoveFavorite = (id: string) => {
    setFavorites((prev) => prev.filter((f) => f.id !== id));
  };

  const handleReorderFavorite = (sourceId: string, targetId: string) => {
    if (!sourceId || sourceId === targetId) return;
    setFavorites((prev) => {
      const fromIdx = prev.findIndex((f) => f.id === sourceId);
      const toIdx = prev.findIndex((f) => f.id === targetId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy;
    });
  };

  const tiltDb = state.room.outputTiltDb ?? 0;
  const expectedWidth =
    activeEnv.category === 'studios'
      ? activeSpeaker.stereoWidth
      : state.room.venueMode === 'secondary' && activeEnv.altMode
        ? activeEnv.altMode.stereoWidth
        : activeEnv.stereoWidth;
  const hasCustomRoomDsp =
    Math.abs(state.room.roomAmbience - 0.85) > 0.015 ||
    Math.abs(state.room.earlyReflections - 0.9) > 0.015 ||
    Math.abs((state.room.roomTone ?? 1.0) - 1.0) > 0.015 ||
    Math.abs(state.room.stereoWidth - expectedWidth) > 0.015 ||
    Math.abs(state.room.airPreservation - activeEnv.defaultAirPreservation) > 0.015 ||
    Math.abs(state.room.airCrossoverHz - 8000) > 50 ||
    Math.abs(tiltDb) > 0.05;

  const handleResetToAuthentic = () => {
    onUpdateRoom({
      roomAmbience: 0.85,
      earlyReflections: 0.9,
      roomTone: 1.0,
      stereoWidth: expectedWidth,
      airPreservation: activeEnv.defaultAirPreservation,
      airCrossoverHz: 8000,
      outputTiltDb: 0
    });
  };

  return (
    <div
      data-testid="room-scroll-container"
      className="h-full overflow-y-auto px-5 py-1.5"
    >
      <div className="max-w-[1440px] mx-auto w-full space-y-1.5">
        {/* Merged Row 1: Category Tabs (left) + Active Status Pill, Focus Mode & Enable Virtual Room (right) */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Environment Categories"
            className="inline-flex items-center gap-1 bg-studio-900 border border-studio-800 p-0.5 rounded-xl"
          >
            {CATEGORY_TABS.map(({ id, label, icon: Icon }) => {
              const count = environments.filter((e) => e.category === id).length;
              const active = activeCategory === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveCategory(id)}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition ${
                    active
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/50 shadow-sm'
                      : 'text-studio-400 border border-transparent hover:text-studio-100 hover:bg-studio-850'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{label}</span>
                  <span className="text-[10px] font-mono opacity-75">({count})</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <div
              className={`hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-mono max-w-[290px] truncate ${
                !roomOn
                  ? 'bg-amber-500/10 border-amber-500/35 text-amber-300'
                  : brirActive
                    ? 'bg-purple-500/10 border-purple-500/35 text-purple-300'
                    : 'bg-studio-900 border-studio-800 text-cyan-300'
              }`}
              title={activeSubLabel}
            >
              <span className="truncate">{activeSubLabel}</span>
            </div>

            <button
              type="button"
              data-testid="advanced-dsp-toggle"
              aria-pressed={showAdvancedDsp}
              onClick={() => setShowAdvancedDsp((v) => !v)}
              title={
                hasCustomRoomDsp
                  ? 'Toggle Advanced DSP rack & Studio BRIR loader (custom overrides active)'
                  : 'Toggle Advanced DSP rack & Studio BRIR loader (default: authentic room)'
              }
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs font-medium whitespace-nowrap transition ${
                showAdvancedDsp
                  ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50 shadow-sm'
                  : 'bg-studio-900 text-studio-300 border-studio-700 hover:text-white hover:border-studio-500'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>Advanced DSP</span>
              {hasCustomRoomDsp && (
                <span
                  data-testid="custom-dsp-dot"
                  className="w-1.5 h-1.5 rounded-full bg-cyan-400 shrink-0"
                  title="Custom DSP overrides active"
                />
              )}
            </button>

            <div className="flex items-center gap-2.5 bg-studio-900 border border-studio-700 rounded-xl px-3 py-1">
              <span className="text-xs font-medium text-studio-100 whitespace-nowrap">
                Enable Virtual Room
              </span>
              <ToggleSwitch
                checked={roomOn}
                onChange={(val) => onUpdateRoom({ enabled: val })}
                label="Enable Virtual Room"
              />
            </div>
          </div>
        </div>

        {/* Row 2: Slim Cross-Category Quick-Jump Favorites Strip (FAVE) */}
        <div
          data-testid="favorites-bar"
          className="min-h-[28px] py-0.5 px-2 bg-studio-900/90 border border-studio-800 rounded-xl flex items-center justify-between gap-2 overflow-x-auto"
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto">
            <span className="text-[9px] font-mono font-semibold uppercase tracking-widest text-studio-500 pl-0.5 pr-1 shrink-0">
              FAVE
            </span>
            {favorites.length === 0 ? (
              <span className="text-[10px] font-mono text-studio-500 whitespace-nowrap">
                Click the star to pin up to 6 room + speaker combos
              </span>
            ) : (
              favorites.map((fav) => {
                const isActive = roomOn && !brirActive && fav.id === activeFavId;
                const label = getFavoriteLabel(fav);
                return (
                  <div
                    key={fav.id}
                    draggable
                    onDragStart={(e) => {
                      setDragFavId(fav.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', fav.id);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const srcId = dragFavId || e.dataTransfer.getData('text/plain');
                      handleReorderFavorite(srcId, fav.id);
                      setDragFavId(null);
                    }}
                    onDragEnd={() => setDragFavId(null)}
                    className={`inline-flex items-center rounded-md border text-[10px] font-medium shrink-0 cursor-grab active:cursor-grabbing transition ${
                      dragFavId === fav.id
                        ? 'opacity-45 border-cyan-400'
                        : isActive
                          ? 'bg-cyan-500/20 border-cyan-500/55 text-cyan-200'
                          : 'bg-studio-950/75 border-studio-800 text-studio-300 hover:border-studio-600 hover:text-white'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid="favorite-pill"
                      onClick={() => onSelectFavorite(fav)}
                      className="px-2 py-0.5 whitespace-nowrap"
                      title={`Jump to ${label}`}
                    >
                      {label}
                    </button>
                    <button
                      type="button"
                      aria-label={`Unpin ${label}`}
                      onClick={() => handleRemoveFavorite(fav.id)}
                      className="pr-1.5 pl-0.5 py-0.5 text-studio-500 hover:text-rose-400 transition"
                      title={`Unpin ${label}`}
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <button
            type="button"
            data-testid="favorite-pin-btn"
            aria-pressed={isCurrentPinned}
            disabled={!isCurrentPinned && !canPinMore}
            onClick={handleTogglePinCurrent}
            title={
              isCurrentPinned
                ? 'Unpin current room + speaker from Favorites'
                : canPinMore
                  ? 'Pin current room + speaker to Favorites'
                  : 'Favorites full (6 max) — unpin one first'
            }
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono shrink-0 whitespace-nowrap transition disabled:opacity-40 ${
              isCurrentPinned
                ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300'
                : 'bg-studio-950/75 border-studio-800 text-studio-400 hover:text-cyan-300 hover:border-cyan-500/40'
            }`}
          >
            <Star className={`w-3 h-3 ${isCurrentPinned ? 'fill-cyan-400 text-cyan-400' : ''}`} />
            <span>{isCurrentPinned ? 'Pinned' : 'Pin'}</span>
          </button>
        </div>

        {/* Interactive 21:9 Photorealistic Multi-Speaker Stage (height-capped inside dark cinema frame) */}
        <VisualStudioStage
          environments={environments}
          activeEnv={activeEnv}
          studioSpeakers={studioSpeakers}
          activeSpeaker={activeSpeaker}
          room={state.room}
          bypassed={state.protection.bypassed}
          studioBRIR={state.studioBRIR}
          expandedStage={!showAdvancedDsp}
          speakerTrims={state.room.speakerTrims || {}}
          onSelectSpeaker={onSelectSpeaker}
          onSelectVenueMode={onSelectVenueMode}
          onSetSpeakerTrim={onSetSpeakerTrim}
        />

        {/* Compact Symmetrical Active-Category Room Cards */}
        <section>
          <div
            className={`${gridColsClass} transition-opacity duration-200 ${
              algoRoomActive ? 'opacity-100' : 'opacity-45 saturate-50'
            }`}
          >
            {categoryEnvs.map((env) => {
              const Icon = getEnvIcon(env);
              const active = algoRoomActive && env.id === state.room.environmentId;
              return (
                <button
                  key={env.id}
                  type="button"
                  onClick={() => onSelectEnvironment(env)}
                  className={`text-left ${compactCard ? 'p-2' : 'p-2.5'} rounded-xl border transition min-w-0 ${
                    active
                      ? 'bg-cyan-500/15 border-cyan-500/60 shadow-lg shadow-cyan-500/10'
                      : 'bg-studio-900/90 border-studio-800 hover:border-studio-600 hover:bg-studio-850'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-cyan-300' : 'text-studio-400'}`} />
                      <span className="text-xs font-semibold text-studio-100 truncate">
                        {env.shortLabel}
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-studio-400 shrink-0">
                      {env.rt60Sec.toFixed(2)}s
                    </span>
                  </div>
                  <div className="text-[11px] font-medium text-studio-200 truncate mt-0.5">
                    {env.name}
                  </div>
                  <div className="text-[10px] text-studio-400 leading-tight line-clamp-1 mt-0.5">
                    {env.description}
                  </div>
                  <div className="flex items-center gap-1 mt-1 text-[9px] font-mono text-studio-500 leading-none whitespace-nowrap overflow-hidden">
                    {env.category === 'studios' ? (
                      <>
                        <span>
                          {env.roomSizeMeters.width}×{env.roomSizeMeters.length}×{env.roomSizeMeters.height}m
                        </span>
                        <span>•</span>
                        <span className="text-cyan-400/80">Switchable Speakers</span>
                      </>
                    ) : (
                      <>
                        <span>
                          {env.lowCutHz} Hz–
                          {env.highCutHz >= 10000 ? `${(env.highCutHz / 1000).toFixed(0)}k` : env.highCutHz}
                        </span>
                        {env.monoSum && (
                          <>
                            <span>•</span>
                            <span className="text-amber-400">MONO</span>
                          </>
                        )}
                        {env.monoLowHz && (
                          <>
                            <span>•</span>
                            <span className="text-cyan-300">MONO &lt;{env.monoLowHz}Hz</span>
                          </>
                        )}
                        {env.microDriverDrive > 0 && (
                          <>
                            <span>•</span>
                            <span className="text-studio-400">MICRO-DYN</span>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Single-Line Slim Studio BRIR Convolution Bar (Drag & Drop .wav; collapsed by default in Reality view) */}
        {showAdvancedDsp && (
        <section
          data-testid="studio-brir-bar"
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDropBRIR}
          className={`bg-studio-900 border rounded-xl min-h-[38px] px-3 py-1 flex flex-wrap items-center justify-between gap-2 transition ${
            dragActive
              ? 'border-purple-400 bg-purple-500/10'
              : brirActive
                ? 'border-purple-500/50'
                : 'border-studio-800'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Waves className="w-3.5 h-3.5 text-purple-400 shrink-0" />
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-purple-300 whitespace-nowrap shrink-0">
              Studio BRIR (UPOLS FFT)
            </h3>
            <span className="text-studio-700 shrink-0">|</span>
            {brirError ? (
              <span className="text-[10px] font-mono text-rose-300 truncate">{brirError}</span>
            ) : state.studioBRIR ? (
              <div className="flex items-center gap-2 min-w-0">
                <svg
                  viewBox="0 0 160 26"
                  preserveAspectRatio="none"
                  className="hidden xl:block w-20 h-6 bg-studio-950 rounded border border-studio-800 shrink-0"
                >
                  <line x1="0" y1="13" x2="160" y2="13" stroke="#1e293b" strokeWidth="1" />
                  <path d={brirPaths.l} fill="none" stroke="#22d3ee" strokeWidth="1.2" />
                  <path d={brirPaths.r} fill="none" stroke="#c084fc" strokeWidth="1.1" opacity="0.85" />
                </svg>
                <span className="text-[10px] font-mono text-studio-200 truncate">
                  <span className="text-purple-300 font-semibold">{state.studioBRIR.name}</span>
                  {' · '}
                  {state.studioBRIR.channels === 4
                    ? '4ch True-Stereo (LL/LR/RL/RR)'
                    : state.studioBRIR.channels === 1
                      ? '1ch Mono'
                      : '2ch Stereo'}
                  {' · '}
                  {state.studioBRIR.leftTaps.length.toLocaleString()}t (
                  {(state.studioBRIR.leftTaps.length / state.studioBRIR.sampleRate).toFixed(2)}s)
                </span>
              </div>
            ) : (
              <span className="text-[10px] font-mono text-studio-500 truncate">
                Drop 2ch/4ch studio BRIR .wav (up to 65,536 taps) — or load demo
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {state.studioBRIR && (
              <>
                <div className="hidden lg:flex items-center gap-1.5 text-[10px] text-studio-300">
                  <span className="text-studio-400">Wet</span>
                  <input
                    type="range"
                    aria-label="BRIR Wet / Dry Mix"
                    min={0}
                    max={1}
                    step={0.01}
                    value={state.room.brirWetMix}
                    disabled={!state.room.useStudioBRIR || !roomOn}
                    onChange={(e) => onUpdateRoom({ brirWetMix: parseFloat(e.target.value) })}
                    className="studio-slider w-16"
                  />
                  <span className="font-mono w-7 text-right">
                    {Math.round(state.room.brirWetMix * 100)}%
                  </span>
                </div>
                <div
                  data-testid="brir-df-cue"
                  title="Enable Force Diffuse Field for BRIR when auditioning diffuse-field-equalized BRIRs (e.g. ASH Listening Set) so Harman's bass shelf is cancelled and replaced with Diffuse Field calibration."
                  className="hidden md:flex items-center gap-1.5 text-[10px] text-amber-200 bg-amber-500/10 border border-amber-500/35 rounded-md px-1.5 py-0.5 whitespace-nowrap"
                >
                  <span className="font-mono text-[9px] uppercase tracking-wider text-amber-300">
                    DF-EQ?
                  </span>
                  <span className="text-studio-200">Force Diffuse Field</span>
                  <span data-testid="brir-force-df-toggle" className="inline-flex">
                    <ToggleSwitch
                      size="sm"
                      checked={Boolean(state.room.brirForceDiffuseField)}
                      onChange={(val) => onUpdateRoom({ brirForceDiffuseField: val })}
                      label="Force Diffuse Field for BRIR"
                    />
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-studio-200 whitespace-nowrap">
                  <span>Apply Speaker / Device Tone</span>
                  <ToggleSwitch
                    size="sm"
                    checked={state.room.brirApplySpeakerTone}
                    onChange={(val) => onUpdateRoom({ brirApplySpeakerTone: val })}
                    label="Apply Speaker / Device Tone"
                  />
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-studio-200 whitespace-nowrap">
                  <span>Use</span>
                  <ToggleSwitch
                    size="sm"
                    checked={state.room.useStudioBRIR}
                    onChange={(val) => onUpdateRoom({ useStudioBRIR: val })}
                    label="Use Studio BRIR"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => onSetStudioBRIR(null)}
                  className="text-studio-500 hover:text-rose-400 transition p-1"
                  title="Remove loaded Studio BRIR"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleBrowseBRIR}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-purple-500/20 text-purple-200 border border-purple-500/40 hover:bg-purple-500/30 transition whitespace-nowrap"
            >
              <Upload className="w-3 h-3" /> Load BRIR .wav
            </button>
            <button
              type="button"
              onClick={() =>
                onSetStudioBRIR(
                  generateSyntheticStudioBRIR(
                    'Demo True-Stereo Control Room (0.45s)',
                    audioEngine.getSampleRate()
                  )
                )
              }
              className="px-2.5 py-1 rounded-lg text-[11px] bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-200 transition whitespace-nowrap"
            >
              Load Demo True-Stereo BRIR
            </button>
          </div>
        </section>
        )}

        {/* Compact 3-Column Precision Acoustic Tuning Rack (collapsed by default in Reality view) */}
        {showAdvancedDsp && (
        <section
          data-testid="room-dsp-rack"
          className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 [@media(min-height:960px)]:gap-3"
        >
          {/* Room & Stereo + Always-Active Global Output Tilt */}
          <div className="bg-studio-900 border border-studio-800 rounded-xl p-2.5 space-y-2 flex flex-col justify-between">
            <div className="space-y-1.5">
              <div
                className={`space-y-1.5 transition-opacity duration-200 ${
                  algoRoomActive ? 'opacity-100' : 'opacity-45 saturate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-studio-300 truncate">
                    Room &amp; Stereo Stage
                  </h3>
                  <button
                    type="button"
                    data-testid="reset-authentic-btn"
                    disabled={!hasCustomRoomDsp}
                    onClick={handleResetToAuthentic}
                    title="Reset room ambience, reflections, tone, stereo width, air, and tilt back to calibrated defaults"
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono border shrink-0 whitespace-nowrap transition disabled:opacity-40 disabled:cursor-default ${
                      hasCustomRoomDsp
                        ? 'bg-cyan-500/15 border-cyan-500/45 text-cyan-300 hover:bg-cyan-500/25'
                        : 'bg-studio-950/60 border-studio-800 text-studio-500'
                    }`}
                  >
                    <RotateCcw className="w-2.5 h-2.5" /> Reset to Authentic
                  </button>
                </div>
                <StudioSlider
                  compact
                  label="Room Ambience (FDN)"
                  value={state.room.roomAmbience}
                  defaultValue={0.85}
                  min={0}
                  max={1.5}
                  step={0.01}
                  fineStep={0.01}
                  disabled={!algoRoomActive}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => onUpdateRoom({ roomAmbience: v })}
                />
                <StudioSlider
                  compact
                  label="Early Reflections"
                  value={state.room.earlyReflections}
                  defaultValue={0.9}
                  min={0}
                  max={1.5}
                  step={0.01}
                  fineStep={0.01}
                  disabled={!algoRoomActive}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => onUpdateRoom({ earlyReflections: v })}
                />
                <StudioSlider
                  compact
                  label="Stereo Width"
                  value={state.room.stereoWidth}
                  defaultValue={activeEnv.stereoWidth}
                  min={0}
                  max={1.5}
                  step={0.01}
                  fineStep={0.01}
                  disabled={!algoRoomActive}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => onUpdateRoom({ stereoWidth: v })}
                />
              </div>

              <div
                className={`transition-opacity duration-200 ${
                  algoRoomActive || (brirActive && state.room.brirApplySpeakerTone)
                    ? 'opacity-100'
                    : 'opacity-45 saturate-50'
                }`}
              >
                <StudioSlider
                  compact
                  label={brirActive ? 'Room Tone (post-BRIR EQ)' : 'Room Tone'}
                  ariaLabel="Room Tone"
                  hint={
                    brirActive && !state.room.brirApplySpeakerTone
                      ? 'Enable Speaker Tone in BRIR bar to apply Room Tone post-BRIR EQ'
                      : 'Scales room/speaker EQ coloration independently from FDN reverb & Early Reflections'
                  }
                  value={state.room.roomTone ?? 1.0}
                  defaultValue={1.0}
                  min={0}
                  max={1}
                  step={0.01}
                  fineStep={0.01}
                  disabled={!algoRoomActive && !(brirActive && state.room.brirApplySpeakerTone)}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => onUpdateRoom({ roomTone: v })}
                />
                {brirActive && !state.room.brirApplySpeakerTone && (
                  <div className="text-[9px] font-mono text-studio-500 leading-none mt-0.5">
                    Enable Speaker Tone in BRIR bar to apply
                  </div>
                )}
              </div>
            </div>

            <div className="border-t border-studio-800/80 pt-2 space-y-1">
              <StudioSlider
                compact
                label={brirActive ? 'Global Output Tilt (post-BRIR EQ)' : 'Global Output Tilt'}
                ariaLabel="Global Output Tilt"
                value={tiltDb}
                defaultValue={0}
                min={-3}
                max={3}
                step={0.1}
                fineStep={0.1}
                valueClassName="text-cyan-300"
                formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB/oct`}
                onChange={(v) => onUpdateRoom({ outputTiltDb: v })}
              />
              <div className="flex justify-between text-[9px] font-mono text-studio-500 leading-none">
                <span>Warm</span>
                <span>1 kHz pivot · dbl-click reset</span>
                <span>Bright</span>
              </div>
            </div>
          </div>

          {/* Phase-Safe Clarity & HF Air Preservation (Bypassed when baked Studio BRIR is active) */}
          <div
            data-testid="clarity-air-card"
            className={`bg-studio-900 border rounded-xl p-2.5 space-y-1.5 transition-all duration-200 ${
              brirActive ? 'border-purple-500/35' : 'border-cyan-500/30'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className={`w-3.5 h-3.5 ${brirActive ? 'text-purple-400' : 'text-cyan-400'}`} />
                <h3
                  className={`text-xs font-semibold uppercase tracking-wider ${
                    brirActive ? 'text-purple-300' : 'text-cyan-300'
                  }`}
                >
                  Phase-Safe Clarity &amp; Air
                </h3>
              </div>
              {brirActive ? (
                <span
                  data-testid="brir-clarity-bypass-badge"
                  className="text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/40"
                >
                  Bypassed by BRIR
                </span>
              ) : (
                <span className="text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/35">
                  Always Active
                </span>
              )}
            </div>

            <div className={`space-y-1.5 transition-opacity duration-200 ${brirActive ? 'opacity-40 saturate-50' : 'opacity-100'}`}>
              <div>
                <span className="text-[10px] text-studio-400 block mb-1">Crossfeed Mode</span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1">
                  {(
                    [
                      ['phase-safe', 'Phase-Safe'],
                      ['ms-contour', 'M/S Contour'],
                      ['natural', 'Natural'],
                      ['off', 'Off']
                    ] as Array<[CrossfeedMode, string]>
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      disabled={brirActive}
                      onClick={() => onUpdateRoom({ crossfeedMode: m })}
                      className={`py-1 rounded-lg text-[11px] font-medium border transition disabled:cursor-not-allowed ${
                        state.room.crossfeedMode === m
                          ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50'
                          : 'bg-studio-850 text-studio-400 border-studio-700 hover:text-studio-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="grid grid-cols-5 gap-1">
                  {CROSSFEED_PRESETS.map((p) => {
                    const active =
                      state.room.crossfeedMode !== 'off' &&
                      Math.abs(state.room.crossfeedAmount - p.amount) < 0.005;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        disabled={brirActive}
                        onClick={() =>
                          onUpdateRoom({
                            crossfeedAmount: p.amount,
                            ...(state.room.crossfeedMode === 'off'
                              ? { crossfeedMode: 'phase-safe' as CrossfeedMode }
                              : {})
                          })
                        }
                        title={`${p.label} (${Math.round(p.amount * 100)}% · ${p.bleedDb} @ 200 Hz) — ${p.hint}`}
                        className={`px-1 py-0.5 rounded text-[10px] font-medium border truncate transition disabled:cursor-not-allowed ${
                          active
                            ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50'
                            : 'bg-studio-950/70 text-studio-400 border-studio-800 hover:border-studio-600 hover:text-studio-200'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>

                <StudioSlider
                  compact
                  label="Crossfeed Amount"
                  value={state.room.crossfeedAmount}
                  defaultValue={0.5}
                  min={0}
                  max={1}
                  step={0.01}
                  fineStep={0.01}
                  disabled={brirActive}
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => onUpdateRoom({ crossfeedAmount: v })}
                />
              </div>
            </div>

            <div
              className={`border-t border-studio-800/80 pt-2 space-y-1.5 transition-opacity duration-200 ${
                algoRoomActive ? 'opacity-100' : 'opacity-40 saturate-50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-studio-400">
                  HF Air Preservation
                </span>
                {!algoRoomActive && (
                  <span className="text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-studio-850 text-studio-400 border border-studio-700">
                    {brirActive ? 'BRIR Active' : 'Room Only'}
                  </span>
                )}
              </div>

              <StudioSlider
                compact
                label="HF Air Preservation"
                value={state.room.airPreservation}
                defaultValue={activeEnv.defaultAirPreservation}
                min={0}
                max={1}
                step={0.01}
                fineStep={0.01}
                disabled={!algoRoomActive}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={(v) => onUpdateRoom({ airPreservation: v })}
              />

              <StudioSlider
                compact
                label="Air Crossover"
                value={state.room.airCrossoverHz}
                defaultValue={8000}
                min={4000}
                max={14000}
                step={250}
                fineStep={50}
                disabled={!algoRoomActive}
                formatValue={(v) => `${(v / 1000).toFixed(1)} kHz`}
                onChange={(v) => onUpdateRoom({ airCrossoverHz: v })}
              />
            </div>
          </div>

          {/* Protection & Zero-Clipping Gain Staging (always full brightness) */}
          <div className="bg-studio-900 border border-studio-700 rounded-xl p-2.5 space-y-1.5">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-studio-200">
                Headroom &amp; Clipping Protection
              </h3>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="text-[11px] text-studio-100 leading-tight">
                Auto-Headroom Pre-Attenuation
              </div>
              <ToggleSwitch
                size="sm"
                checked={state.protection.autoHeadroom}
                onChange={(val) => onUpdateProtection({ autoHeadroom: val })}
                label="Auto-Headroom Pre-Attenuation"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="text-[11px] text-studio-100 leading-tight">
                2 ms Lookahead Peak Limiter
              </div>
              <ToggleSwitch
                size="sm"
                checked={state.protection.limiterEnabled}
                onChange={(val) => onUpdateProtection({ limiterEnabled: val })}
                label="2 ms Lookahead Peak Limiter"
              />
            </div>

            <div>
              <span className="text-[10px] text-studio-400 block mb-1">True-Peak Ceiling</span>
              <div className="grid grid-cols-4 gap-1">
                {[-0.1, -0.3, -1.0, -2.0].map((c) => (
                  <button
                    key={c}
                    onClick={() => onUpdateProtection({ limiterCeilingDb: c })}
                    className={`py-0.5 rounded-lg text-[11px] font-mono tabular-nums border transition ${
                      Math.abs(state.protection.limiterCeilingDb - c) < 0.05
                        ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50'
                        : 'bg-studio-850 text-studio-400 border-studio-700 hover:text-studio-200'
                    }`}
                  >
                    {c.toFixed(1)}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="text-[11px] text-studio-100 leading-tight">
                Loudness-Matched Bypass (K-weighted)
              </div>
              <ToggleSwitch
                size="sm"
                checked={state.protection.loudnessMatchedBypass}
                onChange={(val) => onUpdateProtection({ loudnessMatchedBypass: val })}
                label="Loudness-Matched Bypass"
              />
            </div>

            <div className="pt-0.5">
              <StudioSlider
                compact
                label="Output Trim"
                value={state.protection.outputTrimDb}
                defaultValue={0}
                min={-12}
                max={6}
                step={0.1}
                fineStep={0.1}
                formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => onUpdateProtection({ outputTrimDb: v })}
              />
            </div>
          </div>
        </section>
        )}
      </div>
    </div>
  );
});
