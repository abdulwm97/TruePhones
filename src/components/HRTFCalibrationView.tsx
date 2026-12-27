import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, Compass, RotateCcw, Radio, Waves, Trash2, Sparkles } from 'lucide-react';
import type { CustomHRIR, DSPState } from '../types/audio';
import {
  DEFAULT_HRTF_CONFIG,
  computeMaxItdMicroseconds
} from '../dsp/hrtfModel';
import {
  generateSyntheticTestHRIR,
  parseSofaJsonHRIR,
  parseWavHRIR
} from '../dsp/sofaParser';
import { audioEngine } from '../dsp/audioEngine';
import { openBinaryFileDialog } from '../utils/platform';
import { ToggleSwitch } from './ToggleSwitch';
import { StudioSlider } from './StudioSlider';

interface HRTFCalibrationViewProps {
  state: DSPState;
  onUpdateHRTF: (patch: Partial<DSPState['hrtf']>) => void;
  onSetCustomHRIR: (hrir: CustomHRIR | null) => void;
}

const TEST_DIRECTIONS = [
  { id: 'front', label: 'Front 0°', az: 0, el: 0 },
  { id: 'fl', label: 'L −30°', az: -30, el: 0 },
  { id: 'fr', label: 'R +30°', az: 30, el: 0 },
  { id: 'left', label: 'Left −90°', az: -90, el: 0 },
  { id: 'right', label: 'Right +90°', az: 90, el: 0 },
  { id: 'rl', label: 'RL −140°', az: -140, el: 0 },
  { id: 'rr', label: 'RR +140°', az: 140, el: 0 },
  { id: 'rear', label: 'Rear 180°', az: 180, el: 0 },
  { id: 'top', label: 'Overhead +45°', az: 0, el: 45 }
];

type GuidedKey =
  | 'headWidthCm'
  | 'torsoBounce'
  | 'frontBackContrast'
  | 'pinnaNotch1Hz'
  | 'pinnaNotch2Hz'
  | 'pinnaDepthDb';

const GUIDED_STEPS: Array<{
  title: string;
  instruction: string;
  targets: GuidedKey[];
  pingIds: Array<{ id: string; az: number; el: number }>;
}> = [
  {
    title: 'Front Externalization',
    instruction:
      'Listen to the repeating 0° front burst. Adjust Head Width and Torso / Shoulder Bounce until the sound sits cleanly in front of your face.',
    targets: ['headWidthCm', 'torsoBounce'],
    pingIds: [{ id: 'front', az: 0, el: 0 }]
  },
  {
    title: 'Rear Separation',
    instruction:
      'Alternating 0° Front and 180° Rear bursts. Tune Front / Back Contrast and Pinna Notch 1 until front and rear clearly separate.',
    targets: ['frontBackContrast', 'pinnaNotch1Hz'],
    pingIds: [
      { id: 'front', az: 0, el: 0 },
      { id: 'rear', az: 180, el: 0 }
    ]
  },
  {
    title: 'Overhead Elevation',
    instruction:
      'Alternating 0° Front and +45° Overhead bursts. Tune Pinna Notch 2 and Pinna Notch Depth until +45° lifts convincingly above you.',
    targets: ['pinnaNotch2Hz', 'pinnaDepthDb'],
    pingIds: [
      { id: 'front', az: 0, el: 0 },
      { id: 'top', az: 0, el: 45 }
    ]
  }
];

export const HRTFCalibrationView = React.memo<HRTFCalibrationViewProps>(({
  state,
  onUpdateHRTF,
  onSetCustomHRIR
}) => {
  const [activePing, setActivePing] = useState<string | null>(null);
  const [isSweeping, setIsSweeping] = useState(false);
  const [guidedStep, setGuidedStep] = useState<number | null>(null);
  const [hrirError, setHrirError] = useState<string | null>(null);
  const sweepTimerRef = useRef<number | null>(null);
  const guidedTimerRef = useRef<number | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const hrtfRef = useRef(state.hrtf);
  hrtfRef.current = state.hrtf;

  useEffect(() => {
    return () => {
      if (sweepTimerRef.current !== null) window.clearInterval(sweepTimerRef.current);
      if (guidedTimerRef.current !== null) window.clearInterval(guidedTimerRef.current);
      if (pingTimerRef.current !== null) window.clearTimeout(pingTimerRef.current);
    };
  }, []);

  const maxItdUs = computeMaxItdMicroseconds(state.hrtf.headWidthCm);

  const triggerPing = useCallback(async (id: string, az: number, el: number) => {
    setActivePing(id);
    await audioEngine.pingDirection(az, el, hrtfRef.current);
    if (pingTimerRef.current !== null) window.clearTimeout(pingTimerRef.current);
    pingTimerRef.current = window.setTimeout(
      () => setActivePing((prev) => (prev === id ? null : prev)),
      460
    );
  }, []);

  // Loop the active Guided Tune burst pattern automatically
  useEffect(() => {
    if (guidedTimerRef.current !== null) {
      window.clearInterval(guidedTimerRef.current);
      guidedTimerRef.current = null;
    }
    if (guidedStep === null) return;
    const cfg = GUIDED_STEPS[guidedStep];
    if (!cfg) return;
    let idx = 0;
    const fire = () => {
      const p = cfg.pingIds[idx % cfg.pingIds.length];
      triggerPing(p.id, p.az, p.el);
      idx++;
    };
    fire();
    guidedTimerRef.current = window.setInterval(fire, 1100);
    return () => {
      if (guidedTimerRef.current !== null) {
        window.clearInterval(guidedTimerRef.current);
        guidedTimerRef.current = null;
      }
    };
  }, [guidedStep, triggerPing]);

  const toggleGuidedTune = () => {
    if (guidedStep !== null) {
      setGuidedStep(null);
      setActivePing(null);
      return;
    }
    if (isSweeping) {
      if (sweepTimerRef.current !== null) window.clearInterval(sweepTimerRef.current);
      sweepTimerRef.current = null;
      setIsSweeping(false);
    }
    setGuidedStep(0);
  };

  const toggleOrbitSweep = () => {
    if (isSweeping) {
      if (sweepTimerRef.current !== null) window.clearInterval(sweepTimerRef.current);
      sweepTimerRef.current = null;
      setIsSweeping(false);
      setActivePing(null);
      return;
    }
    setGuidedStep(null);
    setIsSweeping(true);
    let idx = 0;
    const step = () => {
      const d = TEST_DIRECTIONS[idx % 8];
      triggerPing(d.id, d.az, d.el);
      idx++;
    };
    step();
    sweepTimerRef.current = window.setInterval(step, 620);
  };

  const activeTargets = guidedStep !== null ? GUIDED_STEPS[guidedStep].targets : null;
  const sliderState = (key: GuidedKey) => ({
    highlighted: Boolean(activeTargets && activeTargets.includes(key)),
    dimmed: Boolean(activeTargets && !activeTargets.includes(key))
  });

  const handleLoadHRIR = async () => {
    setHrirError(null);
    const file = await openBinaryFileDialog('.wav,.json');
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.wav')) {
      const res = parseWavHRIR(file.name, file.buffer);
      if (res.hrir) onSetCustomHRIR(res.hrir);
      else setHrirError(res.error);
    } else {
      const text = new TextDecoder().decode(file.buffer);
      const res = parseSofaJsonHRIR(file.name, text);
      if (res.hrir) onSetCustomHRIR(res.hrir);
      else setHrirError(res.error);
    }
  };

  const buildIrPath = (taps: number[], height: number, width: number) => {
    if (!taps.length) return '';
    const step = Math.max(1, Math.floor(taps.length / 300));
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
  };

  return (
    <div className="h-full overflow-y-auto px-5 py-4">
      <div className="max-w-[1440px] mx-auto w-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-studio-100">
            Personalized HRTF &amp; Ear-Tuning Calibration
          </h1>
          <p className="text-xs text-studio-400">
            Match the binaural head/pinna model to your own anatomy—or load a custom WAV / SOFA-JSON impulse response.
          </p>
        </div>
        <button
          onClick={() => onUpdateHRTF({ ...DEFAULT_HRTF_CONFIG })}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-300"
        >
          <RotateCcw className="w-3.5 h-3.5" /> Reset Anatomy Defaults
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Left: Parametric Head & Pinna Geometry */}
        <div className="bg-studio-900 border border-studio-800 rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
              Head, Pinna &amp; Torso Geometry
            </h2>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
              Max ITD: {maxItdUs} µs
            </span>
          </div>

          <GeometrySlider
            label="Head Width (Bitragion Diameter)"
            hint="Scales Woodworth interaural time delay (ITD) for accurate stereo width."
            formatValue={(v) => `${v.toFixed(1)} cm`}
            defaultValue={DEFAULT_HRTF_CONFIG.headWidthCm}
            min={13.0}
            max={19.0}
            step={0.1}
            value={state.hrtf.headWidthCm}
            {...sliderState('headWidthCm')}
            onChange={(v) => onUpdateHRTF({ headWidthCm: v })}
          />

          <GeometrySlider
            label="Pinna Notch 1 (Elevation / Outer Ear Cue)"
            hint="Tune until overhead & front sounds jump cleanly outside your skull."
            formatValue={(v) => `${Math.round(v)} Hz`}
            defaultValue={DEFAULT_HRTF_CONFIG.pinnaNotch1Hz}
            min={6000}
            max={10000}
            step={100}
            fineStep={25}
            value={state.hrtf.pinnaNotch1Hz}
            {...sliderState('pinnaNotch1Hz')}
            onChange={(v) => onUpdateHRTF({ pinnaNotch1Hz: v })}
          />

          <GeometrySlider
            label="Pinna Notch 2 (Upper Concha Resonance)"
            hint="Refines height perception and front-to-back timbral clarity."
            formatValue={(v) => `${(v / 1000).toFixed(1)} kHz`}
            defaultValue={DEFAULT_HRTF_CONFIG.pinnaNotch2Hz}
            min={10000}
            max={14500}
            step={100}
            fineStep={25}
            value={state.hrtf.pinnaNotch2Hz}
            {...sliderState('pinnaNotch2Hz')}
            onChange={(v) => onUpdateHRTF({ pinnaNotch2Hz: v })}
          />

          <GeometrySlider
            label="Pinna Notch Depth"
            hint="Controls how pronounced the outer-ear elevation cues are."
            formatValue={(v) => `${v.toFixed(1)} dB`}
            defaultValue={DEFAULT_HRTF_CONFIG.pinnaDepthDb}
            min={0}
            max={12}
            step={0.5}
            fineStep={0.1}
            value={state.hrtf.pinnaDepthDb}
            {...sliderState('pinnaDepthDb')}
            onChange={(v) => onUpdateHRTF({ pinnaDepthDb: v })}
          />

          <GeometrySlider
            label="Front / Back Contrast"
            hint="Strengthens separation between front monitors and rear surround channels."
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={DEFAULT_HRTF_CONFIG.frontBackContrast}
            min={0}
            max={1}
            step={0.01}
            fineStep={0.01}
            value={state.hrtf.frontBackContrast}
            {...sliderState('frontBackContrast')}
            onChange={(v) => onUpdateHRTF({ frontBackContrast: v })}
          />

          <GeometrySlider
            label="Torso / Shoulder Bounce"
            hint="Adds subtle sub-millisecond chest/shoulder reflection for natural externalization."
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={DEFAULT_HRTF_CONFIG.torsoBounce}
            min={0}
            max={1}
            step={0.01}
            fineStep={0.01}
            value={state.hrtf.torsoBounce}
            {...sliderState('torsoBounce')}
            onChange={(v) => onUpdateHRTF({ torsoBounce: v })}
          />
        </div>

        {/* Right: Interactive Perceptual Ear-Tuning Compass */}
        <div className="bg-studio-900 border border-studio-800 rounded-xl p-5 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Compass className="w-4 h-4 text-emerald-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                Interactive Perceptual Ear-Tuning Compass
              </h2>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="guided-tune-btn"
                aria-pressed={guidedStep !== null}
                onClick={toggleGuidedTune}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition ${
                  guidedStep !== null
                    ? 'bg-cyan-500 text-studio-950 border-cyan-400'
                    : 'bg-studio-850 text-cyan-300 border-cyan-500/40 hover:bg-cyan-500/15'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                {guidedStep !== null ? 'Exit Guide' : 'Guided Tune'}
              </button>
              <button
                onClick={toggleOrbitSweep}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition ${
                  isSweeping
                    ? 'bg-emerald-500 text-studio-950 border-emerald-400'
                    : 'bg-studio-850 text-studio-200 border-studio-700 hover:border-emerald-500/50'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                {isSweeping ? 'Stop Orbit' : 'Auto Orbit Sweep'}
              </button>
            </div>
          </div>

          {guidedStep !== null ? (
            <div
              data-testid="guided-wizard-card"
              className="bg-cyan-500/10 border border-cyan-500/40 rounded-xl p-3 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-200 border border-cyan-500/40">
                    Step {guidedStep + 1} of 3
                  </span>
                  <span className="text-xs font-semibold text-white">
                    {GUIDED_STEPS[guidedStep].title}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className={`w-2 h-2 rounded-full transition ${
                        i === guidedStep
                          ? 'bg-cyan-400'
                          : i < guidedStep
                            ? 'bg-emerald-400/80'
                            : 'bg-studio-700'
                      }`}
                    />
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-studio-200 leading-snug">
                {GUIDED_STEPS[guidedStep].instruction}
              </p>
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <button
                  type="button"
                  data-testid="guided-back-btn"
                  disabled={guidedStep === 0}
                  onClick={() => setGuidedStep((s) => (s !== null && s > 0 ? s - 1 : s))}
                  className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-studio-900 border border-studio-700 text-studio-200 disabled:opacity-35 hover:border-studio-500 transition"
                >
                  Back
                </button>
                {guidedStep < 2 ? (
                  <button
                    type="button"
                    data-testid="guided-next-btn"
                    onClick={() => setGuidedStep((s) => (s !== null && s < 2 ? s + 1 : s))}
                    className="px-3 py-1 rounded-md text-[11px] font-semibold bg-cyan-500 text-studio-950 hover:bg-cyan-400 transition"
                  >
                    Next
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="guided-finish-btn"
                    onClick={() => {
                      setGuidedStep(null);
                      setActivePing(null);
                    }}
                    className="px-3 py-1 rounded-md text-[11px] font-semibold bg-emerald-500 text-studio-950 hover:bg-emerald-400 transition"
                  >
                    Finish
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-studio-400">
              Click any direction to trigger a localized pink-noise burst. Adjust the sliders on the left until Front 0° clearly sits ahead of your nose and Rear 180° sits behind your head.
            </p>
          )}

          <div className="relative aspect-square max-w-[340px] w-full mx-auto my-auto">
            <svg viewBox="0 0 320 320" className="w-full h-full">
              <circle cx="160" cy="160" r="120" fill="#0b0f16" stroke="#253247" strokeWidth="1.5" strokeDasharray="4 4" />
              <circle cx="160" cy="160" r="72" fill="none" stroke="#1a2332" strokeWidth="1" />
              <line x1="160" y1="25" x2="160" y2="295" stroke="#1a2332" strokeWidth="1" />
              <line x1="25" y1="160" x2="295" y2="160" stroke="#1a2332" strokeWidth="1" />

              {/* Listener head graphic */}
              <polygon points="160,138 153,149 167,149" fill="#22d3ee" />
              <circle cx="160" cy="162" r="16" fill="#1e293b" stroke="#475569" strokeWidth="2" />
              <text x="160" y="166" fontSize="9" fill="#94a3b8" textAnchor="middle" fontFamily="monospace">
                YOU
              </text>

              {TEST_DIRECTIONS.map((d) => {
                const rad = ((d.az - 90) * Math.PI) / 180;
                const r = d.el > 0 ? 52 : 120;
                const x = 160 + Math.cos(rad) * r;
                const y = 160 + Math.sin(rad) * r;
                const isActive = activePing === d.id;
                return (
                  <g
                    key={d.id}
                    onClick={() => triggerPing(d.id, d.az, d.el)}
                    className="cursor-pointer"
                  >
                    <circle
                      cx={x}
                      cy={y}
                      r={isActive ? 22 : 17}
                      fill={isActive ? '#10b981' : d.el > 0 ? '#312e81' : '#141b26'}
                      stroke={isActive ? '#6ee7b7' : d.el > 0 ? '#a78bfa' : '#33445f'}
                      strokeWidth="2"
                    />
                    <text
                      x={x}
                      y={y + 3.5}
                      fontSize="9"
                      fontWeight="bold"
                      fontFamily="monospace"
                      textAnchor="middle"
                      fill={isActive ? '#0a0d12' : '#e2e8f0'}
                    >
                      {d.id === 'top' ? '+45°' : `${d.az}°`}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      </div>

      {/* Custom SOFA-JSON / WAV HRIR Convolution Loader */}
      <div className="bg-studio-900 border border-studio-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Waves className="w-4 h-4 text-purple-400" />
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-purple-300">
                Custom HRIR / SOFA-JSON Convolution Engine
              </h2>
              <p className="text-[11px] text-studio-400">
                Load your own measured stereo or 4-ch true-stereo WAV impulse response (PCM 16/24/32-bit, Float32, or Extensible) or SOFA-JSON export (up to 65,536 taps, uniformly partitioned FFT).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleLoadHRIR}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-purple-500/20 text-purple-200 border border-purple-500/40 hover:bg-purple-500/30 transition"
            >
              <Upload className="w-3.5 h-3.5" /> Import WAV / SOFA-JSON
            </button>
            <button
              onClick={() => onSetCustomHRIR(generateSyntheticTestHRIR('Sample Diffuse HRIR'))}
              className="px-3 py-1.5 rounded-lg text-xs bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-300"
            >
              Load Demo IR
            </button>
          </div>
        </div>

        {hrirError && (
          <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
            {hrirError}
          </div>
        )}

        {state.customHRIR ? (
          <div className="space-y-3 bg-studio-950/60 border border-studio-800 rounded-xl p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-mono text-studio-200">
                <span className="text-purple-300 font-semibold">{state.customHRIR.name}</span> ·{' '}
                {state.customHRIR.format.toUpperCase()} · {state.customHRIR.leftTaps.length} taps @{' '}
                {state.customHRIR.sampleRate} Hz
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2 text-xs text-studio-200">
                  <span>Enable Custom IR</span>
                  <ToggleSwitch
                    size="sm"
                    checked={state.hrtf.useCustomIR}
                    onChange={(val) => onUpdateHRTF({ useCustomIR: val })}
                    label="Enable Custom IR"
                  />
                </div>
                <button
                  onClick={() => onSetCustomHRIR(null)}
                  className="text-studio-500 hover:text-rose-400"
                  title="Remove custom IR"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <svg
              viewBox="0 0 600 84"
              preserveAspectRatio="none"
              className="w-full h-20 bg-studio-950 rounded-lg border border-studio-800 block"
            >
              <line x1="0" y1="42" x2="600" y2="42" stroke="#1e293b" strokeWidth="1" />
              <path
                d={buildIrPath(state.customHRIR.leftTaps, 84, 600)}
                fill="none"
                stroke="#22d3ee"
                strokeWidth="1.6"
              />
              <path
                d={buildIrPath(state.customHRIR.rightTaps, 84, 600)}
                fill="none"
                stroke="#c084fc"
                strokeWidth="1.4"
                opacity="0.85"
              />
            </svg>
          </div>
        ) : (
          <div className="text-xs text-studio-500 font-mono bg-studio-950/40 border border-dashed border-studio-700 rounded-xl py-4 text-center">
            No custom HRIR loaded — using real-time parametric Woodworth + Pinna HRTF model.
          </div>
        )}
      </div>
      </div>
    </div>
  );
});

interface GeometrySliderProps {
  label: string;
  hint: string;
  formatValue: (v: number) => string;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  fineStep?: number;
  value: number;
  highlighted?: boolean;
  dimmed?: boolean;
  onChange: (v: number) => void;
}

const GeometrySlider: React.FC<GeometrySliderProps> = ({
  label,
  hint,
  formatValue,
  defaultValue,
  min,
  max,
  step,
  fineStep,
  value,
  highlighted = false,
  dimmed = false,
  onChange
}) => (
  <div
    data-highlighted={highlighted ? 'true' : 'false'}
    data-dimmed={dimmed ? 'true' : 'false'}
    className={`space-y-1 transition-all duration-200 ${
      highlighted
        ? 'ring-1 ring-cyan-400/50 bg-cyan-500/5 rounded-lg px-2.5 py-1.5 -mx-2.5'
        : dimmed
          ? 'opacity-30'
          : ''
    }`}
  >
    <StudioSlider
      label={label}
      value={value}
      defaultValue={defaultValue}
      min={min}
      max={max}
      step={step}
      fineStep={fineStep}
      formatValue={formatValue}
      valueClassName={highlighted ? 'text-cyan-200' : 'text-cyan-300'}
      onChange={onChange}
    />
    <p className="text-[10px] text-studio-500">{hint}</p>
  </div>
);
