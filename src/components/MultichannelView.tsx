import React, { useEffect, useRef, useState } from 'react';
import { Radio, VolumeX, Headphones, RotateCcw } from 'lucide-react';
import type {
  DSPState,
  SpeakerLayout,
  SpeakerLayoutId,
  SpeakerOverride
} from '../types/audio';
import { audioEngine } from '../dsp/audioEngine';
import { ToggleSwitch } from './ToggleSwitch';
import { StudioSlider } from './StudioSlider';

interface MultichannelViewProps {
  state: DSPState;
  layouts: Record<SpeakerLayoutId, SpeakerLayout>;
  onUpdateMultichannel: (patch: Partial<DSPState['multichannel']>) => void;
}

const RADAR_SIZE = 400;
const CENTER = RADAR_SIZE / 2;

export const MultichannelView = React.memo<MultichannelViewProps>(({
  state,
  layouts,
  onUpdateMultichannel
}) => {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [pingingId, setPingingId] = useState<string | null>(null);
  const [inputChannels, setInputChannels] = useState(() => audioEngine.getLatestMeters().inputChannels);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pingTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const unsub = audioEngine.subscribeMeters((m) => {
      setInputChannels((prev) => (m.inputChannels !== prev ? m.inputChannels : prev));
    });
    return () => {
      unsub();
      if (pingTimerRef.current !== null) window.clearTimeout(pingTimerRef.current);
    };
  }, []);

  const layout = layouts[state.multichannel.layoutId];
  const anySolo = layout.speakers.some((s) => state.multichannel.speakerOverrides[s.id]?.solo);
  const hasLfe = layout.speakers.some((s) => s.isLfe);

  const getOverride = (id: string, sp: SpeakerLayout['speakers'][number]): SpeakerOverride => {
    const existing = state.multichannel.speakerOverrides[id];
    return {
      azimuthDeg: existing?.azimuthDeg ?? sp.azimuthDeg,
      distanceMeters: existing?.distanceMeters ?? sp.distanceMeters,
      gainDb: existing?.gainDb ?? sp.defaultGainDb,
      muted: existing?.muted ?? false,
      solo: existing?.solo ?? false
    };
  };

  const updateOverride = (spId: string, sp: SpeakerLayout['speakers'][number], patch: Partial<SpeakerOverride>) => {
    const cur = getOverride(spId, sp);
    onUpdateMultichannel({
      speakerOverrides: {
        ...state.multichannel.speakerOverrides,
        [spId]: { ...cur, ...patch }
      }
    });
  };

  const handleRadarMove = (e: React.PointerEvent) => {
    if (!draggingId || !svgRef.current) return;
    const sp = layout.speakers.find((s) => s.id === draggingId);
    if (!sp) return;
    const rect = svgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * RADAR_SIZE;
    const y = ((e.clientY - rect.top) / rect.height) * RADAR_SIZE;
    const dx = x - CENTER;
    const dy = y - CENTER;
    const az = Math.round(((Math.atan2(dx, -dy) * 180) / Math.PI));
    const pxDist = Math.sqrt(dx * dx + dy * dy);
    const distMeters = Math.round(Math.max(0.8, Math.min(4.5, (pxDist / 150) * 2.5)) * 10) / 10;
    updateOverride(sp.id, sp, { azimuthDeg: az, distanceMeters: distMeters });
  };

  const handlePing = async (sp: SpeakerLayout['speakers'][number], index: number) => {
    setPingingId(sp.id);
    await audioEngine.pingSpeaker(index, 0.45);
    if (pingTimerRef.current !== null) window.clearTimeout(pingTimerRef.current);
    pingTimerRef.current = window.setTimeout(
      () => setPingingId((p) => (p === sp.id ? null : p)),
      480
    );
  };

  return (
    <div className="h-full overflow-y-auto px-5 py-4">
      <div className="max-w-[1440px] mx-auto w-full space-y-5">
      {/* Header + Layout Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-studio-100">
            Multichannel &amp; Spatial Array Monitoring
          </h1>
          <p className="text-xs text-studio-400">
            {layout.description}{' '}
            {inputChannels > 2 ? (
              <span className="text-emerald-400 font-mono">
                • Native {inputChannels}-ch input detected
              </span>
            ) : (
              <span className="text-studio-500 font-mono">
                • Stereo input ({state.multichannel.upmixStereo ? 'Smart Upmix Active' : 'Direct L/R + Ping'})
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-1 bg-studio-900 border border-studio-700 p-1 rounded-xl">
          {(['2.0', '5.1', '7.1', '7.1.4'] as SpeakerLayoutId[]).map((id) => (
            <button
              key={id}
              onClick={() => onUpdateMultichannel({ layoutId: id, speakerOverrides: {} })}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-mono font-semibold transition ${
                state.multichannel.layoutId === id
                  ? 'bg-cyan-500 text-studio-950 shadow'
                  : 'text-studio-300 hover:text-white hover:bg-studio-800'
              }`}
            >
              {id}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Interactive Speaker Radar */}
        <div className="lg:col-span-6 bg-studio-900 border border-studio-800 rounded-xl p-4 flex flex-col items-center">
          <div className="w-full flex items-center justify-between text-[11px] text-studio-400 mb-2">
            <span>Drag any speaker to reposition · Click to Ping</span>
            <button
              onClick={() => onUpdateMultichannel({ speakerOverrides: {} })}
              className="flex items-center gap-1 hover:text-cyan-300"
            >
              <RotateCcw className="w-3 h-3" /> Reset Positions
            </button>
          </div>

          <svg
            ref={svgRef}
            viewBox={`0 0 ${RADAR_SIZE} ${RADAR_SIZE}`}
            className="w-full max-w-[400px] h-auto touch-none select-none"
            onPointerMove={handleRadarMove}
            onPointerUp={() => setDraggingId(null)}
            onPointerLeave={() => setDraggingId(null)}
          >
            {/* Room Rings */}
            <circle cx={CENTER} cy={CENTER} r="158" fill="#0b0f16" stroke="#1e293b" strokeWidth="1.5" />
            <circle cx={CENTER} cy={CENTER} r="128" fill="none" stroke="#253247" strokeWidth="1" />
            <circle
              cx={CENTER}
              cy={CENTER}
              r="86"
              fill="none"
              stroke={layout.id === '7.1.4' ? '#7c3aed' : '#1a2332'}
              strokeWidth="1.2"
              strokeDasharray="5 5"
              opacity={layout.id === '7.1.4' ? 0.75 : 0.4}
            />
            <line x1={CENTER} y1="30" x2={CENTER} y2="370" stroke="#161e2b" />
            <line x1="30" y1={CENTER} x2="370" y2={CENTER} stroke="#161e2b" />

            {/* Labels */}
            <text x={CENTER} y="24" fill="#64748b" fontSize="10" textAnchor="middle" fontFamily="monospace">
              FRONT 0°
            </text>
            <text x={CENTER} y="388" fill="#64748b" fontSize="10" textAnchor="middle" fontFamily="monospace">
              REAR 180°
            </text>
            {layout.id === '7.1.4' && (
              <text x={CENTER} y="108" fill="#a78bfa" fontSize="9" textAnchor="middle" fontFamily="monospace">
                HEIGHT RING (+40° EL)
              </text>
            )}

            {/* Listener head */}
            <polygon points={`${CENTER},${CENTER - 24} ${CENTER - 8},${CENTER - 10} ${CENTER + 8},${CENTER - 10}`} fill="#22d3ee" />
            <circle cx={CENTER} cy={CENTER + 2} r="18" fill="#1e293b" stroke="#475569" strokeWidth="2" />
            <text x={CENTER} y={CENTER + 6} fontSize="9" fill="#94a3b8" textAnchor="middle" fontFamily="monospace">
              HEAD
            </text>

            {/* Speakers */}
            {layout.speakers.map((sp, idx) => {
              const ov = getOverride(sp.id, sp);
              const isHeight = sp.elevationDeg > 10;
              const baseR = sp.isLfe ? 152 : isHeight ? 86 : 128;
              const r = sp.isLfe ? 152 : Math.max(52, Math.min(162, (ov.distanceMeters / 2.4) * baseR));
              const rad = ((ov.azimuthDeg - 90) * Math.PI) / 180;
              const x = CENTER + Math.cos(rad) * r + (sp.isLfe ? 42 : 0);
              const y = CENTER + Math.sin(rad) * r;
              const isActive = anySolo ? ov.solo : !ov.muted;
              const isPing = pingingId === sp.id;

              return (
                <g
                  key={sp.id}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setDraggingId(sp.id);
                    handlePing(sp, idx);
                  }}
                  className="cursor-grab active:cursor-grabbing"
                >
                  <line
                    x1={CENTER}
                    y1={CENTER}
                    x2={x}
                    y2={y}
                    stroke={isPing ? '#10b981' : isHeight ? '#6d28d9' : '#1e293b'}
                    strokeWidth={isPing ? 2 : 1}
                    opacity={isActive ? 0.55 : 0.15}
                  />
                  <rect
                    x={x - 19}
                    y={y - 13}
                    width="38"
                    height="26"
                    rx="7"
                    fill={
                      isPing
                        ? '#10b981'
                        : !isActive
                          ? '#0f172a'
                          : sp.isLfe
                            ? '#78350f'
                            : isHeight
                              ? '#3b0764'
                              : '#0c4a6e'
                    }
                    stroke={
                      isPing
                        ? '#6ee7b7'
                        : !isActive
                          ? '#334155'
                          : sp.isLfe
                            ? '#f59e0b'
                            : isHeight
                              ? '#a78bfa'
                              : '#22d3ee'
                    }
                    strokeWidth={ov.solo ? 2.5 : 1.5}
                  />
                  <text
                    x={x}
                    y={y + 4}
                    fontSize="10"
                    fontWeight="bold"
                    fontFamily="monospace"
                    textAnchor="middle"
                    fill={isPing ? '#0a0d12' : isActive ? '#f8fafc' : '#475569'}
                  >
                    {sp.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Right: Channel Controls + Bass Management + Upmix */}
        <div className="lg:col-span-6 space-y-4">
          {/* Multichannel Settings Card */}
          <div className="bg-studio-900 border border-studio-800 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-studio-100">Smart Stereo → Surround Upmix</div>
                <div className="text-[10px] text-studio-400">
                  Distributes stereo sources across C/Surrounds/Heights when no native multichannel input is active.
                </div>
              </div>
              <ToggleSwitch
                checked={state.multichannel.upmixStereo}
                onChange={(val) => onUpdateMultichannel({ upmixStereo: val })}
                label="Smart Stereo to Surround Upmix"
              />
            </div>

            <div
              data-testid="lfe-controls"
              className={`space-y-2 transition-opacity duration-200 ${
                hasLfe ? 'opacity-100' : 'opacity-40 saturate-50'
              }`}
            >
              <div className="flex items-center justify-between text-xs gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-studio-200 font-medium truncate">LFE Trim &amp; Crossover</span>
                  {!hasLfe && (
                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-studio-850 border border-studio-700 text-studio-400 shrink-0">
                      N/A in {layout.id}
                    </span>
                  )}
                </div>
                <span className="font-mono text-cyan-300 shrink-0">
                  {state.multichannel.lfeGainDb >= 0 ? '+' : ''}
                  {state.multichannel.lfeGainDb.toFixed(1)} dB
                </span>
              </div>
              <StudioSlider
                compact
                ariaLabel="LFE Gain Trim"
                value={state.multichannel.lfeGainDb}
                defaultValue={0}
                min={-12}
                max={10}
                step={0.5}
                fineStep={0.1}
                disabled={!hasLfe}
                valueClassName="text-cyan-300"
                formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => onUpdateMultichannel({ lfeGainDb: v })}
              />
              <div className="flex gap-1.5">
                {([80, 120] as const).map((hz) => (
                  <button
                    key={hz}
                    type="button"
                    disabled={!hasLfe}
                    onClick={() => onUpdateMultichannel({ lfeCrossoverHz: hz })}
                    className={`flex-1 py-1 rounded text-[10px] font-mono border disabled:cursor-not-allowed ${
                      state.multichannel.lfeCrossoverHz === hz
                        ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                        : 'bg-studio-850 text-studio-400 border-studio-700'
                    }`}
                  >
                    {hz} Hz LPF
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Per-Speaker Mixer Strip List */}
          <div className="bg-studio-900 border border-studio-800 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-studio-800 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-studio-300">
                Channel Control ({layout.speakers.length} Speakers)
              </span>
              <span className="text-[10px] font-mono text-studio-500">
                Azimuth · Gain · Ping / Mute / Solo
              </span>
            </div>
            <div className="divide-y divide-studio-800/70 max-h-[340px] overflow-y-auto">
              {layout.speakers.map((sp, idx) => {
                const ov = getOverride(sp.id, sp);
                const isHeight = sp.elevationDeg > 10;
                return (
                  <div
                    key={sp.id}
                    className="px-4 py-2 flex items-center justify-between gap-3 hover:bg-studio-850/50"
                  >
                    <div className="flex items-center gap-2.5 w-28 shrink-0">
                      <span
                        className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded w-11 text-center ${
                          sp.isLfe
                            ? 'bg-amber-500/20 text-amber-300'
                            : isHeight
                              ? 'bg-purple-500/20 text-purple-300'
                              : 'bg-cyan-500/20 text-cyan-300'
                        }`}
                      >
                        {sp.label}
                      </span>
                      <span className="text-[10px] font-mono text-studio-400">
                        {ov.azimuthDeg}°{isHeight ? ' ↑' : ''}
                      </span>
                    </div>

                    <div className="flex-1 min-w-0">
                      <StudioSlider
                        compact
                        ariaLabel={`${sp.label} Gain`}
                        value={ov.gainDb}
                        defaultValue={sp.defaultGainDb}
                        min={-12}
                        max={6}
                        step={0.5}
                        fineStep={0.1}
                        valueClassName="text-[10px] text-studio-200"
                        formatValue={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`}
                        onChange={(v) => updateOverride(sp.id, sp, { gainDb: v })}
                      />
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => handlePing(sp, idx)}
                        className="p-1.5 rounded bg-studio-850 hover:bg-emerald-500/20 text-studio-300 hover:text-emerald-300 border border-studio-700"
                        title={`Ping ${sp.label}`}
                      >
                        <Radio className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => updateOverride(sp.id, sp, { muted: !ov.muted })}
                        className={`p-1.5 rounded border ${
                          ov.muted
                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/50'
                            : 'bg-studio-850 text-studio-400 border-studio-700 hover:text-white'
                        }`}
                        title="Mute"
                      >
                        <VolumeX className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => updateOverride(sp.id, sp, { solo: !ov.solo })}
                        className={`p-1.5 rounded border ${
                          ov.solo
                            ? 'bg-amber-500/25 text-amber-300 border-amber-500/50'
                            : 'bg-studio-850 text-studio-400 border-studio-700 hover:text-white'
                        }`}
                        title="Solo"
                      >
                        <Headphones className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Live Per-Channel Activity Meter Card (isolated meter subscription) */}
          <LiveChannelActivityCard
            layout={layout}
            overrides={state.multichannel.speakerOverrides}
            anySolo={anySolo}
          />
        </div>
      </div>
      </div>
    </div>
  );
});

const LiveChannelActivityCard = React.memo<{
  layout: SpeakerLayout;
  overrides: DSPState['multichannel']['speakerOverrides'];
  anySolo: boolean;
}>(({ layout, overrides, anySolo }) => {
  const [levels, setLevels] = useState<number[]>(
    () => audioEngine.getLatestMeters().channelLevelsDb || new Array(12).fill(-96)
  );
  const pendingLevelsRef = useRef<number[] | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const flush = () => {
      rafRef.current = null;
      const next = pendingLevelsRef.current;
      if (!next) return;
      pendingLevelsRef.current = null;
      setLevels(next);
    };
    const unsub = audioEngine.subscribeMeters((m) => {
      if (Array.isArray(m.channelLevelsDb)) {
        pendingLevelsRef.current = m.channelLevelsDb.slice();
        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(flush);
        }
      }
    });
    return () => {
      unsub();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const gridClass =
    layout.speakers.length <= 2
      ? 'grid-cols-2'
      : layout.speakers.length <= 6
        ? 'grid-cols-6'
        : layout.speakers.length <= 8
          ? 'grid-cols-8'
          : 'grid-cols-6 sm:grid-cols-12';

  return (
    <div className="bg-studio-900 border border-studio-800 rounded-xl p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-studio-300">
          Live Per-Channel Activity ({layout.speakers.length}ch)
        </span>
        <span className="text-[10px] font-mono text-studio-500">
          Peak dBFS · -60 to 0 dB
        </span>
      </div>
      <div className={`grid ${gridClass} gap-1.5`}>
        {layout.speakers.map((sp, idx) => {
          const ov = overrides[sp.id];
          const muted = anySolo ? !ov?.solo : Boolean(ov?.muted);
          const db = muted ? -96 : (levels[idx] ?? -96);
          const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
          const isHeight = sp.elevationDeg > 10;
          const barColor =
            db >= -1
              ? 'bg-rose-500'
              : db >= -6
                ? 'bg-amber-400'
                : sp.isLfe
                  ? 'bg-amber-400/90'
                  : isHeight
                    ? 'bg-purple-400'
                    : 'bg-emerald-400';

          return (
            <div
              key={sp.id}
              data-testid="channel-activity-meter"
              className={`flex flex-col items-center gap-1 bg-studio-950/70 border border-studio-800 rounded-lg px-1 py-1.5 ${
                muted ? 'opacity-35' : ''
              }`}
            >
              <div className="w-full max-w-[16px] h-14 bg-studio-900 border border-studio-800 rounded overflow-hidden flex flex-col justify-end">
                <div
                  className={`w-full transition-all duration-75 ${barColor}`}
                  style={{ height: `${pct}%` }}
                />
              </div>
              <span
                className={`text-[9px] font-mono font-bold leading-none ${
                  sp.isLfe
                    ? 'text-amber-300'
                    : isHeight
                      ? 'text-purple-300'
                      : 'text-cyan-300'
                }`}
              >
                {sp.label}
              </span>
              <span className="text-[8px] font-mono tabular-nums text-studio-400 leading-none">
                {db <= -60 ? '--' : `${db.toFixed(0)}`}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
});
