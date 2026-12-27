import React, { useEffect, useRef, useState } from 'react';
import { Radio, Waves, PowerOff } from 'lucide-react';
import type {
  CustomHRIR,
  DSPState,
  EnvironmentPreset,
  StudioSpeakerProfile,
  VenueMode
} from '../types/audio';
import { STAGE_CONFIGS, type SpeakerArchId, type StageSpeakerGroup } from '../data/stageConfig';
import { computeEffectiveCrossfeed, getCrossfeedGeometryScale } from '../utils/defaults';

interface VisualStudioStageProps {
  environments: EnvironmentPreset[];
  activeEnv: EnvironmentPreset;
  studioSpeakers: StudioSpeakerProfile[];
  activeSpeaker: StudioSpeakerProfile;
  room: DSPState['room'];
  bypassed: boolean;
  studioBRIR: CustomHRIR | null;
  expandedStage?: boolean;
  speakerTrims: Record<string, number>;
  onSelectSpeaker: (speaker: StudioSpeakerProfile) => void;
  onSelectVenueMode: (mode: VenueMode) => void;
  onSetSpeakerTrim: (trimKey: string, trimDb: number) => void;
}

const IMAGE_EXTS = ['webp', 'jpeg', 'jpg'] as const;

export const VisualStudioStage = React.memo<VisualStudioStageProps>(({
  environments,
  activeEnv,
  studioSpeakers,
  activeSpeaker,
  room,
  bypassed,
  studioBRIR,
  expandedStage = false,
  speakerTrims,
  onSelectSpeaker,
  onSelectVenueMode,
  onSetSpeakerTrim
}) => {
  const [extIndexMap, setExtIndexMap] = useState<Record<string, number>>({});
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
  const [trimPopoverGroupId, setTrimPopoverGroupId] = useState<string | null>(null);
  const dockWrapRef = useRef<HTMLDivElement | null>(null);

  const stageCfg = STAGE_CONFIGS[activeEnv.id];
  const isStudioEnv = activeEnv.category === 'studios';
  const hasInteractiveGroups = Boolean(stageCfg && stageCfg.groups.length > 0);
  const roomOn = room.enabled && !bypassed;
  const brirActive = roomOn && room.useStudioBRIR && Boolean(studioBRIR);
  const useAltMode = !isStudioEnv && room.venueMode === 'secondary' && Boolean(activeEnv.altMode);
  const activeAlt = useAltMode ? activeEnv.altMode : null;

  // Reset transient hover/trim popover state whenever the active room changes
  useEffect(() => {
    setHoveredGroupId(null);
    setTrimPopoverGroupId(null);
  }, [activeEnv.id]);

  // Close speaker trim popover on Escape or outside click
  useEffect(() => {
    if (!trimPopoverGroupId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTrimPopoverGroupId(null);
    };
    const onPointerDown = (e: MouseEvent) => {
      if (dockWrapRef.current && !dockWrapRef.current.contains(e.target as Node)) {
        setTrimPopoverGroupId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [trimPopoverGroupId]);

  // Active speaker group is 100% driven by real DSP state
  const activeGroupId = (() => {
    if (!stageCfg || stageCfg.groups.length === 0) return '';
    if (isStudioEnv) {
      const exact = stageCfg.groups.find((g) => g.speakerId === activeSpeaker.id);
      if (exact) return exact.id;
    } else {
      const modeMatch = stageCfg.groups.find((g) => g.venueMode === room.venueMode);
      if (modeMatch) return modeMatch.id;
    }
    return stageCfg.defaultGroupId;
  })();

  const activeGroup: StageSpeakerGroup | undefined = stageCfg?.groups.find(
    (g) => g.id === activeGroupId
  );

  const handleSelectGroup = (group: StageSpeakerGroup) => {
    if (isStudioEnv && group.speakerId) {
      const sp = studioSpeakers.find((s) => s.id === group.speakerId);
      if (sp) onSelectSpeaker(sp);
    } else if (group.venueMode) {
      onSelectVenueMode(group.venueMode);
    }
  };

  const handleImgError = (imageBase: string) => {
    setExtIndexMap((prev) => {
      const cur = prev[imageBase] ?? 0;
      if (cur < IMAGE_EXTS.length - 1) {
        return { ...prev, [imageBase]: cur + 1 };
      }
      return { ...prev, [imageBase]: IMAGE_EXTS.length };
    });
  };

  const displayRt60 = activeAlt ? activeAlt.rt60Sec : activeEnv.rt60Sec;
  const displayLowHz = isStudioEnv
    ? activeSpeaker.lowCutHz
    : activeAlt
      ? activeAlt.lowCutHz
      : activeEnv.lowCutHz;
  const displayHighHz = isStudioEnv
    ? activeSpeaker.highCutHz
    : activeAlt
      ? activeAlt.highCutHz
      : activeEnv.highCutHz;
  const displayDrive = isStudioEnv
    ? 0
    : activeAlt
      ? activeAlt.microDriverDrive
      : activeEnv.microDriverDrive;
  const displayMonoLow = isStudioEnv
    ? 0
    : activeAlt
      ? (activeAlt.monoLowHz ?? 0)
      : (activeEnv.monoLowHz ?? 0);

  const isMonoSystem = Boolean(activeEnv.monoSum || (isStudioEnv && activeSpeaker.monoSum));
  const geoScale = getCrossfeedGeometryScale(activeEnv.id, activeSpeaker.id, room.venueMode);
  const effCrossfeed = computeEffectiveCrossfeed(room.crossfeedAmount, geoScale, room.crossfeedMode);
  const xfeedPillValue = brirActive
    ? 'BRIR'
    : !roomOn
      ? room.crossfeedMode === 'off'
        ? 'OFF'
        : `${Math.round(room.crossfeedAmount * 100)}%`
      : room.crossfeedMode === 'off'
        ? 'OFF'
        : isMonoSystem
          ? 'MONO'
          : geoScale === 0
            ? '0%'
            : `${Math.round(effCrossfeed * 100)}%`;

  return (
    <div
      className="relative w-full rounded-2xl overflow-hidden border border-studio-700/80 bg-studio-950 shadow-2xl select-none flex items-center justify-center"
      aria-label={`Visual Studio Stage: ${activeEnv.name}`}
    >
      {/* Subtle Full-Width Blurred Ambient Wings */}
      {environments.map((env) => {
        const cfg = STAGE_CONFIGS[env.id];
        if (!cfg) return null;
        const isActive = env.id === activeEnv.id;
        const extIdx = extIndexMap[cfg.imageBase] ?? 0;
        const hasImage = extIdx < IMAGE_EXTS.length;
        const src = hasImage ? `./rooms/${cfg.imageBase}.${IMAGE_EXTS[extIdx]}` : '';
        if (!hasImage) return null;

        return (
          <img
            key={`ambient-${env.id}`}
            src={src}
            alt=""
            aria-hidden="true"
            draggable={false}
            className={`absolute inset-0 w-full h-full object-cover blur-2xl scale-110 pointer-events-none transition-opacity duration-300 ease-in-out ${
              isActive
                ? !roomOn
                  ? 'opacity-10 grayscale'
                  : 'opacity-25'
                : 'opacity-0'
            }`}
          />
        );
      })}
      <div className="absolute inset-0 bg-gradient-to-r from-studio-950/90 via-studio-950/20 to-studio-950/90 pointer-events-none" />
      <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-black/35 pointer-events-none" />

      {/* Pixel-Locked 21:9 Foreground Stage (viewport-aware height cap, exact 21:9 ratio) */}
      <div
        data-testid="visual-stage-frame"
        style={{
          maxWidth: expandedStage
            ? 'calc(clamp(300px, 100vh - 340px, 560px) * 21 / 9)'
            : 'calc(clamp(215px, 100vh - 698px, 440px) * 21 / 9)'
        }}
        className="relative z-10 w-full aspect-[21/9] mx-auto overflow-hidden shadow-[0_0_40px_rgba(0,0,0,0.65)] transition-[max-width] duration-300 ease-out"
      >
        {/* Crossfading 21:9 Photorealistic Environment Backdrops */}
        {environments.map((env) => {
          const cfg = STAGE_CONFIGS[env.id];
          if (!cfg) return null;
          const isActive = env.id === activeEnv.id;
          const extIdx = extIndexMap[cfg.imageBase] ?? 0;
          const hasImage = extIdx < IMAGE_EXTS.length;
          const src = hasImage ? `./rooms/${cfg.imageBase}.${IMAGE_EXTS[extIdx]}` : '';

          return (
            <div
              key={env.id}
              className={`absolute inset-0 transition-opacity duration-300 ease-in-out ${
                isActive ? 'opacity-100 z-10' : 'opacity-0 pointer-events-none z-0'
              }`}
            >
              {hasImage && (
                <img
                  src={src}
                  alt={cfg.stageTitle}
                  draggable={false}
                  onError={() => handleImgError(cfg.imageBase)}
                  className={`w-full h-full object-cover transition-all duration-300 ${
                    !roomOn
                      ? 'grayscale brightness-50 contrast-90'
                      : brirActive
                        ? 'brightness-[0.6] saturate-75'
                        : 'brightness-95 contrast-[1.03]'
                  }`}
                />
              )}
            </div>
          );
        })}

        {/* Single Non-Stacking Feathered SVG Spotlight Cutout Mask (0.35 scrim keeps moody rooms legible) */}
        {hasInteractiveGroups && stageCfg && roomOn && !brirActive ? (
          <svg
            key={`spot-${activeEnv.id}`}
            viewBox="0 0 210 90"
            preserveAspectRatio="none"
            aria-hidden="true"
            data-testid="spotlight-svg-scrim"
            className="absolute inset-0 z-10 w-full h-full pointer-events-none"
          >
            <defs>
              <filter id={`spot-blur-${activeEnv.id}`} x="-15%" y="-15%" width="130%" height="130%">
                <feGaussianBlur stdDeviation="2.6" />
              </filter>
              <mask id={`spot-mask-${activeEnv.id}`}>
                <rect x="0" y="0" width="210" height="90" fill="#ffffff" />
                {stageCfg.groups.map((group) => {
                  const isSelected = group.id === activeGroupId;
                  return (
                    <g
                      key={group.id}
                      data-spotlight-group={group.id}
                      data-spotlight-active={isSelected ? 'true' : 'false'}
                      filter={`url(#spot-blur-${activeEnv.id})`}
                      className="transition-opacity duration-300 ease-in-out"
                      style={{ opacity: isSelected ? 1 : 0 }}
                    >
                      {group.boxes.map((box, bIdx) => {
                        const [x, y, w, h] = box.rect;
                        const rx = x * 2.1 - 1.5;
                        const ry = y * 0.9 - 1.5;
                        const rw = w * 2.1 + 3;
                        const rh = h * 0.9 + 3;
                        return (
                          <rect
                            key={bIdx}
                            x={rx}
                            y={ry}
                            width={rw}
                            height={rh}
                            rx="3"
                            fill="#000000"
                          />
                        );
                      })}
                    </g>
                  );
                })}
              </mask>
            </defs>
            <rect
              x="0"
              y="0"
              width="210"
              height="90"
              fill="rgba(3, 7, 16, 0.35)"
              mask={`url(#spot-mask-${activeEnv.id})`}
            />
          </svg>
        ) : null}
        <div className="absolute inset-0 z-10 bg-gradient-to-t from-black/25 via-transparent to-black/10 pointer-events-none" />

        {/* Interactive Percentage-Based Speaker Hitboxes (Studios & Dual-Mode Venues only) */}
        {hasInteractiveGroups && stageCfg && roomOn && !brirActive && (
          <div className="absolute inset-0 z-20">
            {stageCfg.groups.map((group) => {
              const isSelected = group.id === activeGroupId;
              const isHovered = group.id === hoveredGroupId;

              return group.boxes.map((box, bIdx) => {
                const [x, y, w, h] = box.rect;
                const isAmber = (box.accent || group.accent) === 'amber';

                const activeClasses = isAmber
                  ? 'ring-2 ring-amber-400/85 shadow-[0_0_24px_rgba(251,191,36,0.5)] bg-amber-400/5'
                  : 'ring-2 ring-cyan-400/85 shadow-[0_0_24px_rgba(34,211,238,0.45)] bg-cyan-400/5';

                const hoverClasses = isAmber
                  ? 'border border-dashed border-amber-300/85 bg-amber-400/5'
                  : 'border border-dashed border-white/80 bg-white/5';

                // Show tooltip on center box or first left box so multi-speaker group tooltips never double-stack
                const showTooltip = isHovered && bIdx === 0;
                const cornerColor = isAmber ? 'border-amber-300' : 'border-cyan-300';

                return (
                  <button
                    key={`${stageCfg.envId}-${group.id}-${bIdx}`}
                    type="button"
                    data-speaker-group={group.id}
                    data-speaker-active={isSelected ? 'true' : 'false'}
                    aria-label={`Select ${group.label}${box.side && box.side !== 'center' ? ` (${box.side})` : ''}`}
                    aria-pressed={isSelected}
                    onMouseEnter={() => setHoveredGroupId(group.id)}
                    onMouseLeave={() => setHoveredGroupId((cur) => (cur === group.id ? null : cur))}
                    onFocus={() => setHoveredGroupId(group.id)}
                    onBlur={() => setHoveredGroupId((cur) => (cur === group.id ? null : cur))}
                    onClick={() => handleSelectGroup(group)}
                    style={{
                      left: `${x}%`,
                      top: `${y}%`,
                      width: `${w}%`,
                      height: `${h}%`
                    }}
                    className={`absolute rounded-lg cursor-pointer transition-all duration-300 focus:outline-none ${
                      isSelected
                        ? activeClasses
                        : isHovered
                          ? hoverClasses
                          : 'border border-transparent hover:border-white/50'
                    }`}
                  >
                    {isSelected && (
                      <>
                        <span className={`pointer-events-none absolute -top-px -left-px w-2 h-2 border-t-2 border-l-2 rounded-tl-md ${cornerColor}`} />
                        <span className={`pointer-events-none absolute -top-px -right-px w-2 h-2 border-t-2 border-r-2 rounded-tr-md ${cornerColor}`} />
                        <span className={`pointer-events-none absolute -bottom-px -left-px w-2 h-2 border-b-2 border-l-2 rounded-bl-md ${cornerColor}`} />
                        <span className={`pointer-events-none absolute -bottom-px -right-px w-2 h-2 border-b-2 border-r-2 rounded-br-md ${cornerColor}`} />
                      </>
                    )}
                    {showTooltip && (
                      <span
                        className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-40 whitespace-nowrap rounded-md bg-slate-950/90 backdrop-blur-sm border border-white/15 px-2.5 py-1 text-[11px] font-medium text-white shadow-xl ${
                          y < 14 ? 'top-full mt-2' : 'bottom-full mb-2'
                        }`}
                      >
                        {group.label}
                      </span>
                    )}
                  </button>
                );
              });
            })}
          </div>
        )}
      </div>

      {/* Studio BRIR Convolution Overlay */}
      {brirActive && studioBRIR && (
        <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
          <div className="bg-studio-950/80 backdrop-blur-md border border-purple-400/50 rounded-2xl px-4 py-2.5 shadow-2xl shadow-purple-500/15 flex items-center gap-3">
            <Waves className="w-4 h-4 text-purple-300 shrink-0 animate-pulse" />
            <div>
              <div className="text-[10px] font-mono uppercase tracking-widest text-purple-300">
                Studio BRIR Convolution Active
              </div>
              <div className="text-xs sm:text-sm font-semibold text-studio-100">{studioBRIR.name}</div>
              <div className="text-[10px] font-mono text-studio-300 mt-0.5">
                {studioBRIR.channels === 4 ? '4ch True-Stereo (LL/LR/RL/RR)' : '2ch Stereo'} ·{' '}
                {studioBRIR.leftTaps.length.toLocaleString()} taps ·{' '}
                {(studioBRIR.leftTaps.length / studioBRIR.sampleRate).toFixed(2)}s
                {room.brirApplySpeakerTone
                  ? ` · + ${isStudioEnv ? activeSpeaker.shortLabel : activeAlt?.label || activeEnv.shortLabel} Tone`
                  : ''}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bypassed / EQ Only Overlay */}
      {!roomOn && (
        <div className="absolute inset-0 z-20 bg-studio-950/45 backdrop-blur-[1px] flex items-center justify-center pointer-events-none">
          <div className="bg-studio-950/85 border border-amber-500/45 rounded-xl px-3.5 py-1.5 flex items-center gap-2 text-amber-300 shadow-lg">
            <PowerOff className="w-3.5 h-3.5 shrink-0" />
            <span className="text-[11px] font-mono font-semibold tracking-wider uppercase">
              {bypassed ? 'System Bypassed' : 'Bypassed · EQ Only'}
            </span>
          </div>
        </div>
      )}

      {/* Top-Left Room HUD (sits in the dark cinema wing on wide screens; zero layout shift) */}
      <div className="absolute top-2.5 left-3 z-30 pointer-events-none">
        <div className="bg-slate-950/80 backdrop-blur-md border border-white/15 rounded-xl px-2.5 py-1.5 shadow-lg flex items-center gap-2.5">
          {hasInteractiveGroups && activeGroup?.archId && roomOn && !brirActive && (
            <div
              data-testid="active-speaker-diagram"
              data-speaker-arch={activeGroup.archId}
              className="shrink-0 w-[44px] h-[38px] rounded-lg bg-slate-900/90 border border-white/10 flex items-center justify-center transition-opacity duration-300"
            >
              <SpeakerArchitectureGlyph archId={activeGroup.archId} />
            </div>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Radio
                className={`w-3 h-3 shrink-0 ${
                  brirActive
                    ? 'text-purple-400'
                    : roomOn
                      ? 'text-cyan-400'
                      : 'text-amber-400'
                }`}
              />
              <span className="text-[9px] font-mono uppercase tracking-wider text-slate-300 truncate">
                {brirActive
                  ? 'Measured BRIR'
                  : roomOn
                    ? isStudioEnv
                      ? activeEnv.name
                      : 'Translation Check'
                    : 'Room Disabled'}
              </span>
            </div>
            <div className="text-sm font-semibold text-white leading-tight mt-0.5 truncate">
              {stageCfg?.stageTitle || activeEnv.name}
            </div>
            <div className="text-[10px] font-mono text-slate-300/90 truncate">
              {hasInteractiveGroups && activeGroup
                ? activeGroup.label
                : activeEnv.shortLabel}
              {hasInteractiveGroups && activeGroup?.archSubtitle
                ? ` · ${activeGroup.archSubtitle}`
                : isStudioEnv
                  ? ` · ${activeEnv.roomSizeMeters.width}×${activeEnv.roomSizeMeters.length}×${activeEnv.roomSizeMeters.height}m`
                  : `${activeEnv.monoSum ? ' · MONO' : ''}${displayMonoLow > 0 ? ` · MONO <${displayMonoLow}Hz` : ''}`}
            </div>
          </div>
        </div>
      </div>

      {/* Top-Right Acoustic Telemetry Pills (sits in the dark cinema wing on wide screens) */}
      <div className="hidden sm:flex absolute top-2.5 right-3 z-30 items-center gap-1.5 flex-wrap justify-end max-w-[230px] 2xl:max-w-[320px] pointer-events-none">
        <TelemetryPill label="RT60" value={`${displayRt60.toFixed(2)}s`} />
        <TelemetryPill
          label="BW"
          value={`${displayLowHz}–${displayHighHz >= 10000 ? `${(displayHighHz / 1000).toFixed(0)}k` : displayHighHz}`}
        />
        <TelemetryPill label="AIR" value={`${Math.round(room.airPreservation * 100)}%`} />
        <TelemetryPill label="XFEED" value={xfeedPillValue} />
        {!isStudioEnv && displayDrive > 0 && (
          <TelemetryPill label="DYN" value={`${Math.round(displayDrive * 100)}%`} />
        )}
      </div>

      {/* Centered Frosted-Glass Speaker Select Dock (Hidden on single-system environments) */}
      {hasInteractiveGroups && stageCfg && (() => {
        const popoverGroup = trimPopoverGroupId
          ? stageCfg.groups.find((g) => g.id === trimPopoverGroupId)
          : undefined;
        const popoverTrimKey = popoverGroup ? `${activeEnv.id}:${popoverGroup.id}` : '';
        const popoverTrimDb = popoverGroup ? speakerTrims[popoverTrimKey] ?? 0 : 0;

        return (
          <div
            ref={dockWrapRef}
            className="absolute bottom-2 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center max-w-[95%]"
          >
            {/* Floating Per-Speaker Level Trim Popover */}
            {popoverGroup && (
              <div
                role="dialog"
                aria-label={`${popoverGroup.label} Level Trim`}
                className="mb-2 bg-slate-950/95 backdrop-blur-md border border-cyan-500/45 rounded-xl px-3 py-2 shadow-2xl w-56 space-y-1.5 z-40"
              >
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span className="text-slate-200 font-semibold truncate">
                    {popoverGroup.dockLabel} Trim
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-cyan-300 font-semibold tabular-nums">
                      {popoverTrimDb >= 0 ? '+' : ''}
                      {popoverTrimDb.toFixed(1)} dB
                    </span>
                    <button
                      type="button"
                      onClick={() => onSetSpeakerTrim(popoverTrimKey, 0)}
                      className="text-[9px] px-1.5 py-0.5 rounded bg-studio-850 hover:bg-studio-800 border border-studio-700 text-slate-300 hover:text-white"
                      title="Reset speaker trim to 0.0 dB"
                    >
                      Reset
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  aria-label={`${popoverGroup.dockLabel} Gain Trim`}
                  min={-3}
                  max={3}
                  step={0.1}
                  value={popoverTrimDb}
                  onDoubleClick={() => onSetSpeakerTrim(popoverTrimKey, 0)}
                  onChange={(e) => onSetSpeakerTrim(popoverTrimKey, parseFloat(e.target.value))}
                  className="studio-slider w-full"
                />
                <div className="flex justify-between text-[9px] font-mono text-slate-500">
                  <span>-3.0 dB</span>
                  <span>dbl-click reset</span>
                  <span>+3.0 dB</span>
                </div>
              </div>
            )}

            <div
              role="group"
              aria-label="SPEAKER SELECT"
              className="bg-slate-950/85 backdrop-blur-md border border-white/15 px-3 py-1 rounded-full shadow-2xl flex items-center gap-2 overflow-x-auto"
            >
              <span className="hidden sm:inline text-[9px] font-mono uppercase tracking-wider text-slate-400 pr-1 whitespace-nowrap">
                SPEAKER SELECT
              </span>
              <span className="hidden sm:inline w-px h-3 bg-white/15 shrink-0" />
              <div className="flex items-center gap-1 shrink-0">
                {stageCfg.groups.map((group) => {
                  const selected = group.id === activeGroupId;
                  const isAmber = group.accent === 'amber';
                  const trimKey = `${activeEnv.id}:${group.id}`;
                  const trimDb = speakerTrims[trimKey] ?? 0;
                  const hasTrim = Math.abs(trimDb) >= 0.05;
                  return (
                    <div key={group.id} className="inline-flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        aria-pressed={selected}
                        title={`${group.label} - Right-click for ±3.0 dB trim`}
                        onClick={() => handleSelectGroup(group)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setTrimPopoverGroupId((cur) => (cur === group.id ? null : group.id));
                        }}
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap transition ${
                          selected
                            ? isAmber
                              ? 'bg-amber-400/20 text-amber-200 border border-amber-400/60 shadow-[0_0_12px_rgba(251,191,36,0.3)]'
                              : 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/60 shadow-[0_0_12px_rgba(34,211,238,0.3)]'
                            : 'text-slate-300 border border-transparent hover:text-white hover:bg-white/10'
                        }`}
                      >
                        {group.dockLabel}
                      </button>
                      {(selected || hasTrim) && (
                        <button
                          type="button"
                          onClick={() =>
                            setTrimPopoverGroupId((cur) => (cur === group.id ? null : group.id))
                          }
                          onDoubleClick={() => onSetSpeakerTrim(trimKey, 0)}
                          title={`Adjust ${group.dockLabel} trim (-3.0 to +3.0 dB, double-click to reset)`}
                          className={`px-1 py-0.5 rounded text-[9px] font-mono leading-none border transition ${
                            hasTrim
                              ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                              : 'bg-white/5 border-white/15 text-slate-400 hover:text-white hover:border-white/35'
                          }`}
                        >
                          {hasTrim ? `${trimDb > 0 ? '+' : ''}${trimDb.toFixed(1)}` : '±'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
});

const SpeakerArchitectureGlyph: React.FC<{ archId: SpeakerArchId }> = ({ archId }) => {
  switch (archId) {
    case 'flush-mains':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="2" y="7" width="38" height="22" rx="2.5" fill="#0f172a" stroke="#22d3ee" strokeWidth="1.2" />
          <circle cx="10.5" cy="18" r="6.2" fill="#1e293b" stroke="#64748b" strokeWidth="1" />
          <circle cx="10.5" cy="18" r="2.1" fill="#334155" />
          <circle cx="31.5" cy="18" r="6.2" fill="#1e293b" stroke="#64748b" strokeWidth="1" />
          <circle cx="31.5" cy="18" r="2.1" fill="#334155" />
          <polygon points="18,12 24,12 23,16 19,16" fill="#22d3ee" opacity="0.85" />
          <rect x="18" y="18.5" width="6" height="5" rx="1" fill="#334155" stroke="#22d3ee" strokeWidth="0.7" />
        </svg>
      );
    case 'midfields':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="12" y="2" width="18" height="32" rx="2.2" fill="#0f172a" stroke="#22d3ee" strokeWidth="1.2" />
          <circle cx="21" cy="7.5" r="2.2" fill="#22d3ee" opacity="0.85" />
          <circle cx="21" cy="14.5" r="3.4" fill="#1e293b" stroke="#94a3b8" strokeWidth="0.9" />
          <circle cx="21" cy="14.5" r="1.2" fill="#475569" />
          <circle cx="21" cy="25.5" r="5.6" fill="#1e293b" stroke="#64748b" strokeWidth="1" />
          <circle cx="21" cy="25.5" r="2" fill="#334155" />
        </svg>
      );
    case 'mastering-towers':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="14" y="11" width="14" height="23" rx="2.5" fill="#0f172a" stroke="#22d3ee" strokeWidth="1.2" />
          <path d="M16 11 C16 6.2 26 6.2 26 11 Z" fill="#1e293b" stroke="#94a3b8" strokeWidth="0.9" />
          <circle cx="21" cy="4.2" r="2.2" fill="#22d3ee" opacity="0.9" />
          <circle cx="21" cy="16.5" r="2.9" fill="#334155" stroke="#cbd5e1" strokeWidth="0.8" />
          <circle cx="21" cy="23.2" r="3.4" fill="#1e293b" stroke="#64748b" strokeWidth="0.9" />
          <circle cx="21" cy="30" r="3.4" fill="#1e293b" stroke="#64748b" strokeWidth="0.9" />
        </svg>
      );
    case 'nearfields':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="12.5" y="4" width="17" height="28" rx="4" fill="#0f172a" stroke="#22d3ee" strokeWidth="1.2" />
          <ellipse cx="21" cy="11" rx="4.5" ry="3.2" fill="#1e293b" stroke="#22d3ee" strokeWidth="0.8" />
          <circle cx="21" cy="11" r="1.4" fill="#67e8f9" />
          <circle cx="21" cy="23" r="5.3" fill="#1e293b" stroke="#64748b" strokeWidth="1" />
          <circle cx="21" cy="23" r="1.8" fill="#334155" />
        </svg>
      );
    case 'white-cone':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="4" y="8" width="34" height="20" rx="2" fill="#0f172a" stroke="#22d3ee" strokeWidth="1.2" />
          <circle cx="14.5" cy="18" r="6.8" fill="#f1f5f9" stroke="#94a3b8" strokeWidth="1" />
          <circle cx="14.5" cy="18" r="2.1" fill="#0f172a" />
          <circle cx="29.5" cy="18" r="3.2" fill="#1e293b" stroke="#64748b" strokeWidth="0.9" />
          <circle cx="29.5" cy="18" r="1.2" fill="#e2e8f0" />
        </svg>
      );
    case 'mono-cube':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="9" y="6" width="24" height="24" rx="2.2" fill="#0f172a" stroke="#fbbf24" strokeWidth="1.3" />
          <circle cx="21" cy="18" r="7.5" fill="#1e293b" stroke="#fbbf24" strokeWidth="1" opacity="0.9" />
          <circle cx="21" cy="18" r="2.6" fill="#334155" stroke="#fcd34d" strokeWidth="0.7" />
        </svg>
      );
    case 'dancefloor-pa':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="13" y="2.5" width="16" height="4.5" rx="1" fill="#0f172a" stroke="#22d3ee" strokeWidth="1" />
          <rect x="13" y="8" width="16" height="4.5" rx="1" fill="#0f172a" stroke="#22d3ee" strokeWidth="1" />
          <rect x="13" y="13.5" width="16" height="4.5" rx="1" fill="#0f172a" stroke="#22d3ee" strokeWidth="1" />
          <rect x="8" y="20.5" width="26" height="13" rx="2" fill="#0f172a" stroke="#fbbf24" strokeWidth="1.1" />
          <circle cx="15" cy="27" r="4.1" fill="#1e293b" stroke="#fbbf24" strokeWidth="0.8" />
          <circle cx="27" cy="27" r="4.1" fill="#1e293b" stroke="#fbbf24" strokeWidth="0.8" />
        </svg>
      );
    case 'dj-booth':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <polygon points="8,29 14,9 30,9 34,29" fill="#0f172a" stroke="#fbbf24" strokeWidth="1.2" />
          <circle cx="22" cy="15" r="2.5" fill="#fbbf24" opacity="0.85" />
          <circle cx="21.5" cy="23.2" r="4.3" fill="#1e293b" stroke="#94a3b8" strokeWidth="0.9" />
        </svg>
      );
    case 'tv-soundbar':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="2" y="13" width="38" height="10" rx="3" fill="#0f172a" stroke="#22d3ee" strokeWidth="1.2" />
          <circle cx="8" cy="18" r="2.1" fill="#1e293b" stroke="#64748b" strokeWidth="0.8" />
          <circle cx="14.5" cy="18" r="2.1" fill="#1e293b" stroke="#64748b" strokeWidth="0.8" />
          <circle cx="21" cy="18" r="2.4" fill="#22d3ee" opacity="0.85" />
          <circle cx="27.5" cy="18" r="2.1" fill="#1e293b" stroke="#64748b" strokeWidth="0.8" />
          <circle cx="34" cy="18" r="2.1" fill="#1e293b" stroke="#64748b" strokeWidth="0.8" />
        </svg>
      );
    case 'hifi-bookshelves':
      return (
        <svg viewBox="0 0 42 36" className="w-[40px] h-[34px]" aria-hidden="true">
          <rect x="5" y="6" width="14" height="24" rx="2" fill="#0f172a" stroke="#22d3ee" strokeWidth="1.2" />
          <circle cx="12" cy="12" r="2.1" fill="#22d3ee" opacity="0.85" />
          <circle cx="12" cy="22" r="4.5" fill="#1e293b" stroke="#64748b" strokeWidth="0.9" />
          <rect x="23" y="16" width="15" height="14" rx="2" fill="#0f172a" stroke="#fbbf24" strokeWidth="1.1" />
          <circle cx="30.5" cy="23" r="4.8" fill="#1e293b" stroke="#fbbf24" strokeWidth="0.8" />
        </svg>
      );
  }
};

const TelemetryPill: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="bg-slate-950/75 backdrop-blur-md border border-white/15 rounded-lg px-2 py-1 text-[10px] font-mono shadow">
    <span className="text-slate-400 mr-1">{label}</span>
    <span className="text-cyan-200 font-semibold">{value}</span>
  </div>
);
