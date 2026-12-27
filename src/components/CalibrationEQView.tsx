import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  Download,
  Plus,
  Trash2,
  ClipboardPaste,
  RotateCcw,
  Eye,
  X,
  ChevronDown,
  ChevronUp,
  Activity
} from 'lucide-react';
import type {
  DSPState,
  EQBand,
  EQFilterType,
  HeadphoneProfile,
  TargetCurveId
} from '../types/audio';
import {
  buildLogFrequencies,
  buildTargetTrimBands,
  evaluateChainResponse,
  formatFreq,
  getEffectiveBandDepth,
  getTargetCurveOffsetDb,
  resolveEffectiveTargetCurve
} from '../dsp/biquad';
import { exportToAutoEQText, parseAutoEQText } from '../dsp/autoeqParser';
import { audioEngine } from '../dsp/audioEngine';
import { openTextFileDialog, saveTextFileDialog } from '../utils/platform';
import { StudioSlider } from './StudioSlider';

interface CalibrationEQViewProps {
  state: DSPState;
  catalog: HeadphoneProfile[];
  onSelectHeadphone: (profile: HeadphoneProfile) => void;
  onImportProfile: (profile: HeadphoneProfile) => void;
  onUpdateBands: (bands: EQBand[]) => void;
  onUpdateState: (patch: Partial<DSPState>) => void;
  onOpenHeadphonePicker: () => void;
  pasteModalOpen?: boolean;
  onClosePasteModal?: () => void;
  importTrigger?: number;
}

const DEFAULT_SVG_W = 1200;
const SVG_H = 320;
const PAD = { top: 14, right: 18, bottom: 24, left: 34 };
const PLOT_H = SVG_H - PAD.top - PAD.bottom;
const MIN_F = 20;
const MAX_F = 20000;
const MIN_DB = -18;
const MAX_DB = 18;

const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const GRID_DBS = [-15, -10, -5, 0, 5, 10, 15];

function freqToX(f: number, plotW: number): number {
  const t =
    (Math.log10(Math.max(MIN_F, Math.min(MAX_F, f))) - Math.log10(MIN_F)) /
    (Math.log10(MAX_F) - Math.log10(MIN_F));
  return PAD.left + t * plotW;
}

function xToFreq(x: number, plotW: number): number {
  const t = Math.max(0, Math.min(1, (x - PAD.left) / plotW));
  return Math.pow(10, Math.log10(MIN_F) + t * (Math.log10(MAX_F) - Math.log10(MIN_F)));
}

function dbToY(db: number): number {
  const clamped = Math.max(MIN_DB, Math.min(MAX_DB, db));
  return PAD.top + ((MAX_DB - clamped) / (MAX_DB - MIN_DB)) * PLOT_H;
}

function yToDb(y: number): number {
  const t = Math.max(0, Math.min(1, (y - PAD.top) / PLOT_H));
  return MAX_DB - t * (MAX_DB - MIN_DB);
}

function buildPath(freqs: number[], valuesDb: number[], plotW: number): string {
  return freqs
    .map((f, i) => `${i === 0 ? 'M' : 'L'}${freqToX(f, plotW).toFixed(1)},${dbToY(valuesDb[i]).toFixed(1)}`)
    .join(' ');
}

export const CalibrationEQView = React.memo<CalibrationEQViewProps>(({
  state,
  catalog,
  onSelectHeadphone,
  onImportProfile,
  onUpdateBands,
  onUpdateState,
  onOpenHeadphonePicker,
  pasteModalOpen = false,
  onClosePasteModal,
  importTrigger = 0
}) => {
  const [selectedBandId, setSelectedBandId] = useState<string | null>(null);
  const [dragBandId, setDragBandId] = useState<string | null>(null);
  const [hoverCoords, setHoverCoords] = useState<{ x: number; y: number; freq: number; db: number } | null>(null);
  const [localPasteOpen, setLocalPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteName, setPasteName] = useState('');
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const [showMeasured, setShowMeasured] = useState(true);
  const [showSpectrum, setShowSpectrum] = useState(true);
  const [bandsExpanded, setBandsExpanded] = useState(false);
  const [svgWidth, setSvgWidth] = useState(DEFAULT_SVG_W);
  const graphCardRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const spectrumPathRef = useRef<SVGPathElement | null>(null);
  const lastImportTrigger = useRef(importTrigger);
  const importFileRef = useRef<() => void>(() => {});

  const plotW = Math.max(200, svgWidth - PAD.left - PAD.right);
  const plotWRef = useRef(plotW);
  plotWRef.current = plotW;

  useEffect(() => {
    const el = graphCardRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.max(320, Math.round(el.clientWidth));
      setSvgWidth((prev) => (prev === next ? prev : next));
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => updateWidth());
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const showPasteModal = localPasteOpen || pasteModalOpen;
  const closePasteModal = () => {
    setLocalPasteOpen(false);
    onClosePasteModal?.();
  };

  const allProfiles = useMemo(
    () => [...state.customProfiles, ...catalog],
    [state.customProfiles, catalog]
  );
  const currentProfile = allProfiles.find((p) => p.id === state.selectedHeadphoneId);

  const freqs = useMemo(() => buildLogFrequencies(160, MIN_F, MAX_F), []);

  const brirForceDfActive =
    state.room.enabled &&
    state.room.useStudioBRIR &&
    Boolean(state.studioBRIR) &&
    Boolean(state.room.brirForceDiffuseField);
  const effectiveTargetCurve = resolveEffectiveTargetCurve(
    state.targetCurve,
    brirForceDfActive
  );
  const showIemTargetNote =
    currentProfile?.target === 'Harman IE 2019' &&
    (effectiveTargetCurve === 'studio-flat' || effectiveTargetCurve === 'diffuse-field');

  // All curves computed from the exact same RBJ biquad math used inside the AudioWorklet
  const { correctionDb, measuredDb, targetDb, combinedDb } = useMemo(() => {
    const unitBands: EQBand[] = [
      { id: 'u1', enabled: true, type: 'lowshelf', freq: 115, gainDb: state.unitTrim.bassDb, q: 0.71 },
      { id: 'u2', enabled: true, type: 'peaking', freq: 1100, gainDb: state.unitTrim.midDb, q: 0.9 },
      { id: 'u3', enabled: true, type: 'highshelf', freq: 5200, gainDb: state.unitTrim.trebleDb, q: 0.71 }
    ];
    const targetBands = buildTargetTrimBands(effectiveTargetCurve, state.correctionDepth);
    const eqRes = evaluateChainResponse(
      state.activeBands,
      freqs,
      48000,
      state.correctionDepth,
      state.detailDepth ?? 1
    );
    const eqFullRes = evaluateChainResponse(state.activeBands, freqs, 48000, 1.0, 1.0);
    const trimRes = evaluateChainResponse([...targetBands, ...unitBands], freqs, 48000, 1.0, 1.0);

    const target = freqs.map((f) => getTargetCurveOffsetDb(effectiveTargetCurve, f, 48000));
    const measured = eqFullRes.magDb.map((v) => -v);
    const correction = eqRes.magDb.map((v, i) => v + trimRes.magDb[i]);
    const combined = measured.map((m, i) => m + correction[i]);

    return {
      correctionDb: correction,
      measuredDb: measured,
      targetDb: target,
      combinedDb: combined
    };
  }, [
    state.activeBands,
    state.correctionDepth,
    state.detailDepth,
    effectiveTargetCurve,
    state.unitTrim,
    freqs
  ]);

  // Memoize SVG path strings so hover crosshair updates never rebuild 4x160-point paths
  const { targetPath, measuredPath, combinedPath, correctionPath, correctionFillPath } = useMemo(() => {
    const corrP = buildPath(freqs, correctionDb, plotW);
    return {
      targetPath: buildPath(freqs, targetDb, plotW),
      measuredPath: buildPath(freqs, measuredDb, plotW),
      combinedPath: buildPath(freqs, combinedDb, plotW),
      correctionPath: corrP,
      correctionFillPath: `${corrP} L${freqToX(MAX_F, plotW)},${dbToY(0)} L${freqToX(MIN_F, plotW)},${dbToY(0)} Z`
    };
  }, [freqs, targetDb, measuredDb, combinedDb, correctionDb, plotW]);

  // Real-time FFT spectrum animation overlay (updates SVG path directly via ref — zero React re-renders at 60 FPS)
  useEffect(() => {
    const pathEl = spectrumPathRef.current;
    if (!showSpectrum) {
      pathEl?.setAttribute('d', '');
      return;
    }
    let raf = 0;
    const bins = new Float32Array(1024);
    const draw = () => {
      const el = spectrumPathRef.current;
      const { post } = audioEngine.getAnalysers();
      if (el && post && audioEngine.getPlaying()) {
        post.getFloatFrequencyData(bins);
        const sr = audioEngine.getSampleRate();
        const pw = plotWRef.current;
        const pts: string[] = [];
        const step = 3;
        for (let i = 0; i < freqs.length; i += step) {
          const bin = Math.max(
            1,
            Math.min(bins.length - 1, Math.round((freqs[i] / (sr * 0.5)) * bins.length))
          );
          const db = bins[bin];
          const norm = Math.max(0, Math.min(1, (db + 90) / 72));
          const y = PAD.top + PLOT_H - norm * PLOT_H;
          pts.push(`${i === 0 ? 'M' : 'L'}${freqToX(freqs[i], pw).toFixed(1)},${y.toFixed(1)}`);
        }
        pts.push(`L${freqToX(MAX_F, pw).toFixed(1)},${(PAD.top + PLOT_H).toFixed(1)}`);
        pts.push(`L${freqToX(MIN_F, pw).toFixed(1)},${(PAD.top + PLOT_H).toFixed(1)} Z`);
        el.setAttribute('d', pts.join(' '));
      } else if (el) {
        el.setAttribute('d', '');
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      spectrumPathRef.current?.setAttribute('d', '');
    };
  }, [showSpectrum, freqs]);

  const toSvgCoords = (e: React.PointerEvent) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * svgWidth,
      y: ((e.clientY - rect.top) / rect.height) * SVG_H
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const { x, y } = toSvgCoords(e);
    const freq = Math.round(xToFreq(x, plotW));
    const gainDb = Math.round(yToDb(y) * 10) / 10;
    const clampedX = Math.max(PAD.left, Math.min(PAD.left + plotW, x));
    const clampedY = Math.max(PAD.top, Math.min(PAD.top + PLOT_H, y));
    setHoverCoords({ x: clampedX, y: clampedY, freq, db: gainDb });
    if (!dragBandId) return;
    onUpdateBands(
      state.activeBands.map((b) =>
        b.id === dragBandId
          ? {
              ...b,
              freq: Math.max(20, Math.min(20000, freq)),
              gainDb: Math.max(-18, Math.min(18, gainDb))
            }
          : b
      )
    );
  };

  const handleSvgDoubleClick = (e: React.MouseEvent) => {
    if (state.activeBands.length >= 16) return;
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * svgWidth;
    const y = ((e.clientY - rect.top) / rect.height) * SVG_H;
    const newBand: EQBand = {
      id: `user-${Date.now().toString(36)}`,
      enabled: true,
      type: 'peaking',
      freq: Math.round(xToFreq(x, plotW)),
      gainDb: Math.round(yToDb(y) * 10) / 10,
      q: 1.41
    };
    onUpdateBands([...state.activeBands, newBand]);
    setSelectedBandId(newBand.id);
  };

  const handleNodeWheel = (e: React.WheelEvent, bandId: string) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.15 : 0.15;
    onUpdateBands(
      state.activeBands.map((b) =>
        b.id === bandId
          ? { ...b, q: Math.round(Math.max(0.2, Math.min(12, b.q + delta)) * 100) / 100 }
          : b
      )
    );
  };

  const handleImportFile = async () => {
    const file = await openTextFileDialog('.txt,.json');
    if (!file) return;
    const res = parseAutoEQText(file.content, file.name);
    if (res.profile) {
      onImportProfile(res.profile);
      setImportFeedback(
        `Imported "${res.profile.model}" (${res.profile.bands.length} bands)${
          res.warnings.length ? ` — ${res.warnings[0]}` : ''
        }`
      );
    } else {
      setImportFeedback(res.warnings[0] || 'Could not parse EQ profile.');
    }
  };

  importFileRef.current = handleImportFile;

  useEffect(() => {
    if (importTrigger !== lastImportTrigger.current) {
      lastImportTrigger.current = importTrigger;
      importFileRef.current();
    }
  }, [importTrigger]);

  const handlePasteSubmit = () => {
    const res = parseAutoEQText(pasteText, pasteName || 'Pasted AutoEQ Profile');
    if (res.profile) {
      onImportProfile(res.profile);
      closePasteModal();
      setPasteText('');
      setPasteName('');
      setImportFeedback(`Imported "${res.profile.model}" (${res.profile.bands.length} bands).`);
    } else {
      setImportFeedback(res.warnings[0] || 'Invalid AutoEQ text.');
    }
  };

  const handleExport = async () => {
    const name = currentProfile ? `${currentProfile.brand} ${currentProfile.model}` : 'TruePhones Curve';
    const maxPos = state.activeBands.reduce((m, b) => (b.enabled ? Math.max(m, b.gainDb) : m), 0);
    const txt = exportToAutoEQText(name, state.activeBands, -(maxPos + 0.5));
    await saveTextFileDialog(`${name.replace(/[^a-z0-9]+/gi, '_')}_ParametricEQ.txt`, txt);
  };

  const handleAddBand = () => {
    if (state.activeBands.length >= 16) return;
    const nb: EQBand = {
      id: `user-${Date.now().toString(36)}`,
      enabled: true,
      type: 'peaking',
      freq: 1000,
      gainDb: 0,
      q: 1.41
    };
    onUpdateBands([...state.activeBands, nb]);
    setSelectedBandId(nb.id);
  };

  const provenanceBadge = currentProfile?.isCustom
    ? { label: 'Imported Measurement', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35' }
    : currentProfile?.source === 'AutoEQ / Oratory1990'
      ? { label: 'Measured (Oratory1990)', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' }
      : { label: 'Flat Reference', cls: 'bg-studio-800 text-studio-300 border-studio-700' };

  return (
    <main
      data-testid="calibration-scroll-container"
      className="h-full overflow-y-auto px-5 py-2.5"
    >
      <div className="max-w-[1440px] mx-auto w-full space-y-2.5">
      {importFeedback && (
        <div className="flex items-center justify-between bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 text-xs px-3 py-1.5 rounded-lg">
          <span>{importFeedback}</span>
          <button onClick={() => setImportFeedback(null)} className="text-cyan-400 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Compact Single-Line Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onOpenHeadphonePicker}
            className="flex items-center gap-1.5 text-base font-semibold text-studio-100 hover:text-cyan-300 transition truncate"
            title="Switch headphone profile"
          >
            <span className="truncate">
              {currentProfile ? `${currentProfile.brand} ${currentProfile.model}` : 'Custom Curve'}
            </span>
            <ChevronDown className="w-4 h-4 text-studio-400 shrink-0" />
          </button>
          <span
            className={`hidden sm:inline-block text-[10px] font-mono px-2 py-0.5 rounded border shrink-0 ${provenanceBadge.cls}`}
            title="Import an AutoEQ / Oratory1990 .txt file for lab-measured accuracy"
          >
            {provenanceBadge.label}
          </span>
        </div>

        {/* Compact Action Group */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={handleImportFile}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 border border-cyan-500/35 transition"
            title="Import AutoEQ / Oratory1990 .txt"
          >
            <Upload className="w-3 h-3" /> Import
          </button>
          <button
            onClick={() => setLocalPasteOpen(true)}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-300 transition"
            title="Paste AutoEQ text"
          >
            <ClipboardPaste className="w-3 h-3" /> Paste
          </button>
          <span className="w-px h-4 bg-studio-700 mx-0.5" />
          <button
            onClick={() => setShowMeasured((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border transition ${
              showMeasured
                ? 'bg-studio-800 border-amber-500/40 text-amber-300'
                : 'bg-studio-900 border-studio-700 text-studio-400'
            }`}
            title="Toggle uncorrected/result curves"
          >
            <Eye className="w-3 h-3" /> Curves
          </button>
          <button
            onClick={() => setShowSpectrum((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border transition ${
              showSpectrum
                ? 'bg-studio-800 border-cyan-500/40 text-cyan-300'
                : 'bg-studio-900 border-studio-700 text-studio-400'
            }`}
            title="Toggle live FFT overlay"
          >
            <Activity className="w-3 h-3" /> FFT
          </button>
          <button
            onClick={handleExport}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-300 transition"
            title="Export EqualizerAPO .txt"
          >
            <Download className="w-3 h-3" /> Export
          </button>
          <button
            onClick={() => currentProfile && onSelectHeadphone(currentProfile)}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-300 transition"
            title="Reset bands to profile defaults"
          >
            <RotateCcw className="w-3 h-3" /> Reset
          </button>
        </div>
      </div>

      {/* Full-Width Interactive SVG Frequency Response Canvas */}
      <div
        ref={graphCardRef}
        className="bg-studio-900 border border-studio-700/80 rounded-xl pt-2 pb-1 shadow-inner overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono px-4 pb-1">
          <div className="flex flex-wrap items-center gap-3.5">
            <span className="flex items-center gap-1.5 text-cyan-300">
              <span className="w-2.5 h-0.5 bg-cyan-400 inline-block" /> Correction EQ
            </span>
            {showMeasured && (
              <>
                <span className="flex items-center gap-1.5 text-amber-300/90">
                  <span className="w-2.5 h-0.5 border-t border-dashed border-amber-400 inline-block" /> Est. Raw
                </span>
                <span className="flex items-center gap-1.5 text-emerald-300">
                  <span className="w-2.5 h-0.5 bg-emerald-400 inline-block" /> Result
                </span>
              </>
            )}
            <span className="flex items-center gap-1.5 text-purple-300/90">
              <span className="w-2.5 h-0.5 border-t border-dotted border-purple-400 inline-block" /> Target Offset
            </span>
            {state.protection.bypassed && (
              <span
                data-testid="eq-bypass-badge"
                className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/50 text-amber-300 text-[9px] font-bold tracking-wider uppercase"
              >
                BYPASSED
              </span>
            )}
          </div>
          <span className="text-studio-500 hidden md:inline tabular-nums">
            {hoverCoords
              ? `${formatFreq(hoverCoords.freq)} Hz · ${hoverCoords.db >= 0 ? '+' : ''}${hoverCoords.db.toFixed(1)} dB`
              : 'Drag nodes: Hz/dB · Wheel: Q · Double-click: add band'}
          </span>
        </div>

        <svg
          ref={svgRef}
          data-testid="eq-graph-svg"
          viewBox={`0 0 ${svgWidth} ${SVG_H}`}
          preserveAspectRatio="none"
          className={`w-full h-[270px] xl:h-[310px] block cursor-crosshair select-none touch-none transition-all duration-200 ${
            state.protection.bypassed ? 'opacity-50 saturate-0' : ''
          }`}
          onPointerMove={handlePointerMove}
          onPointerUp={() => setDragBandId(null)}
          onPointerLeave={() => {
            setDragBandId(null);
            setHoverCoords(null);
          }}
          onDoubleClick={handleSvgDoubleClick}
        >
          <defs>
            <linearGradient id="eqFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#22d3ee" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          <rect
            x={PAD.left}
            y={PAD.top}
            width={plotW}
            height={PLOT_H}
            fill="#0b0f16"
            stroke="#1e293b"
            rx="4"
          />

          {GRID_FREQS.map((f) => {
            const x = freqToX(f, plotW);
            return (
              <g key={f}>
                <line x1={x} y1={PAD.top} x2={x} y2={PAD.top + PLOT_H} stroke="#1a2332" strokeWidth="1" />
                <text
                  x={x}
                  y={SVG_H - 6}
                  fill="#64748b"
                  fontSize="10"
                  textAnchor="middle"
                  fontFamily="monospace"
                >
                  {f >= 1000 ? `${f / 1000}k` : f}
                </text>
              </g>
            );
          })}

          {GRID_DBS.map((db) => {
            const y = dbToY(db);
            return (
              <g key={db}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={PAD.left + plotW}
                  y2={y}
                  stroke={db === 0 ? '#33445f' : '#161e2b'}
                  strokeWidth={db === 0 ? 1.5 : 1}
                />
                <text
                  x={PAD.left - 8}
                  y={y + 3}
                  fill="#64748b"
                  fontSize="10"
                  textAnchor="end"
                  fontFamily="monospace"
                >
                  {db > 0 ? `+${db}` : db}
                </text>
              </g>
            );
          })}

          <path
            ref={spectrumPathRef}
            d=""
            fill="rgba(56, 189, 248, 0.09)"
            stroke="rgba(56, 189, 248, 0.25)"
            strokeWidth="1"
          />

          <path
            d={targetPath}
            fill="none"
            stroke="#c084fc"
            strokeWidth="1.7"
            strokeDasharray="3 4"
            opacity="0.9"
          />

          {showMeasured && (
            <>
              <path
                d={measuredPath}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="1.5"
                strokeDasharray="6 4"
                opacity="0.72"
              />
              <path
                d={combinedPath}
                fill="none"
                stroke="#34d399"
                strokeWidth="2"
                opacity="0.95"
              />
            </>
          )}

          <path
            d={correctionFillPath}
            fill="url(#eqFill)"
          />
          <path d={correctionPath} fill="none" stroke="#22d3ee" strokeWidth="2.4" />

          {/* Live Hover Crosshair + Hz/dB Readout */}
          {hoverCoords && (
            <g className="pointer-events-none" opacity="0.65">
              <line
                x1={hoverCoords.x}
                y1={PAD.top}
                x2={hoverCoords.x}
                y2={PAD.top + PLOT_H}
                stroke="#94a3b8"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <line
                x1={PAD.left}
                y1={hoverCoords.y}
                x2={PAD.left + plotW}
                y2={hoverCoords.y}
                stroke="#94a3b8"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <rect
                x={hoverCoords.x > PAD.left + plotW - 108 ? hoverCoords.x - 104 : hoverCoords.x + 8}
                y={hoverCoords.y < PAD.top + 24 ? hoverCoords.y + 8 : hoverCoords.y - 22}
                width="96"
                height="18"
                rx="4"
                fill="#0b0f16"
                stroke="#33445f"
                strokeWidth="1"
              />
              <text
                x={(hoverCoords.x > PAD.left + plotW - 108 ? hoverCoords.x - 104 : hoverCoords.x + 8) + 48}
                y={(hoverCoords.y < PAD.top + 24 ? hoverCoords.y + 8 : hoverCoords.y - 22) + 12}
                fill="#e0f2fe"
                fontSize="9"
                fontFamily="monospace"
                textAnchor="middle"
              >
                {formatFreq(hoverCoords.freq)} · {hoverCoords.db >= 0 ? '+' : ''}
                {hoverCoords.db.toFixed(1)}dB
              </text>
            </g>
          )}

          {state.activeBands.map((band, idx) => {
            const cx = freqToX(band.freq, plotW);
            const effDepth = getEffectiveBandDepth(band, state.correctionDepth, state.detailDepth ?? 1);
            const cy = dbToY(band.gainDb * effDepth);
            const isSelected = band.id === selectedBandId || band.id === dragBandId;
            return (
              <g
                key={band.id}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.target as Element).setPointerCapture?.(e.pointerId);
                  setSelectedBandId(band.id);
                  setDragBandId(band.id);
                }}
                onWheel={(e) => handleNodeWheel(e, band.id)}
                className="cursor-grab active:cursor-grabbing"
              >
                {isSelected && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r="16"
                    fill="none"
                    stroke="#22d3ee"
                    strokeWidth="1.5"
                    opacity="0.55"
                    className="animate-pulse"
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={isSelected ? 10.5 : 8}
                  fill={band.enabled ? (isSelected ? '#22d3ee' : '#0f172a') : '#1e293b'}
                  stroke={band.enabled ? '#22d3ee' : '#475569'}
                  strokeWidth={isSelected ? 2.5 : 2}
                />
                <text
                  x={cx}
                  y={cy + 3.5}
                  fontSize="9"
                  fontWeight="bold"
                  fontFamily="monospace"
                  textAnchor="middle"
                  fill={band.enabled ? (isSelected ? '#0a0d12' : '#e0f2fe') : '#64748b'}
                >
                  {idx + 1}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Compact Controls Strip: Correction Depth + High-Q Detail | Single-Row Target Curve | Unit-Variance Trim + L/R Balance */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
        <div className="lg:col-span-2 bg-studio-900 border border-studio-800 rounded-xl px-3 py-1.5 flex flex-col justify-center gap-1.5">
          <StudioSlider
            compact
            label="Depth"
            ariaLabel="Correction Depth"
            value={state.correctionDepth}
            defaultValue={1.0}
            min={0}
            max={1}
            step={0.01}
            fineStep={0.01}
            valueClassName="text-cyan-300"
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => onUpdateState({ correctionDepth: v })}
          />
          <StudioSlider
            compact
            label="High-Q Detail"
            ariaLabel="High-Q Detail"
            hint="Scales narrow Q ≥ 2.5 resonance bands above 2 kHz without altering broad tonal balance"
            value={state.detailDepth ?? 1.0}
            defaultValue={1.0}
            min={0}
            max={1}
            step={0.01}
            fineStep={0.01}
            valueClassName="text-cyan-300"
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => onUpdateState({ detailDepth: v })}
          />
        </div>

        <div className="lg:col-span-5 bg-studio-900 border border-studio-800 rounded-xl px-3 py-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-studio-200">Target Curve</span>
            {brirForceDfActive && (
              <span
                data-testid="brir-force-df-badge"
                className="text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 whitespace-nowrap"
              >
                BRIR → DF
              </span>
            )}
          </div>
          <div
            data-testid="target-curve-row"
            className="grid grid-cols-4 gap-1"
          >
            {(
              [
                ['harman-2018', 'Harman OE 2018'],
                ['soundguys', 'SoundGuys'],
                ['studio-flat', 'Studio Flat'],
                ['diffuse-field', 'Diffuse Field']
              ] as Array<[TargetCurveId, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => onUpdateState({ targetCurve: id })}
                className={`px-1 py-1 rounded-md text-[10px] font-medium border whitespace-nowrap truncate transition ${
                  effectiveTargetCurve === id
                    ? 'bg-purple-500/20 text-purple-200 border-purple-500/45'
                    : 'bg-studio-850 text-studio-400 border-studio-700/60 hover:text-studio-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {showIemTargetNote && (
            <p
              data-testid="iem-target-note"
              title="Harman IE 2019 targets carry ~2–3 dB more sub-bass than Harman OE 2018, so Studio Flat and Diffuse Field trims leave that extra IE sub-bass lift partially uncompensated."
              className="text-[10px] leading-tight text-amber-300/90 truncate"
            >
              IE 2019 preset: ~2–3 dB extra sub-bass lift remains uncompensated.
            </p>
          )}
        </div>

        <div className="lg:col-span-5 bg-studio-900 border border-studio-800 rounded-xl px-3 py-2 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-studio-200">
              Unit-Variance Trim &amp; L/R Balance
            </span>
            <button
              onClick={() =>
                onUpdateState({
                  unitTrim: { bassDb: 0, midDb: 0, trebleDb: 0, balanceDb: 0 }
                })
              }
              className="text-[10px] text-studio-400 hover:text-cyan-300 font-mono"
            >
              Zero
            </button>
          </div>
          <div className="grid grid-cols-4 gap-2">
            {(
              [
                ['bassDb', 'Bass', -6, 6],
                ['midDb', 'Mids', -6, 6],
                ['trebleDb', 'Treble', -6, 6],
                ['balanceDb', 'L/R Bal', -2, 2]
              ] as const
            ).map(([key, label, minV, maxV]) => (
              <StudioSlider
                key={key}
                compact
                label={label}
                ariaLabel={label}
                value={state.unitTrim[key] ?? 0}
                defaultValue={0}
                min={minV}
                max={maxV}
                step={0.1}
                fineStep={0.1}
                valueClassName="text-studio-200 text-[10px]"
                formatValue={(v) =>
                  key === 'balanceDb'
                    ? Math.abs(v) < 0.05
                      ? 'C'
                      : v < 0
                        ? `L${Math.abs(v).toFixed(1)}`
                        : `R${v.toFixed(1)}`
                    : `${v >= 0 ? '+' : ''}${v.toFixed(1)}`
                }
                onChange={(v) =>
                  onUpdateState({
                    unitTrim: { ...state.unitTrim, [key]: v }
                  })
                }
              />
            ))}
          </div>
        </div>
      </div>

      {/* Collapsible Full-Width Parametric EQ Band Table (defaults to 1-row Selected Band Inspector) */}
      {(() => {
        const inspectedBand =
          state.activeBands.find((b) => b.id === selectedBandId) || state.activeBands[0] || null;
        const visibleBands = bandsExpanded
          ? state.activeBands.map((band, idx) => ({ band, idx }))
          : inspectedBand
            ? [{ band: inspectedBand, idx: state.activeBands.findIndex((b) => b.id === inspectedBand.id) }]
            : [];

        return (
      <div className="bg-studio-900 border border-studio-800 rounded-xl overflow-hidden">
        <div className="px-3.5 py-1.5 border-b border-studio-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-studio-300 whitespace-nowrap">
              {bandsExpanded ? 'Parametric EQ Bands' : 'Selected Band Inspector'}
            </h3>
            <span className="text-[10px] font-mono text-studio-500 whitespace-nowrap">
              {state.activeBands.filter((b) => b.enabled).length} / 16 active
            </span>
            {!bandsExpanded && state.activeBands.length > 1 && (
              <span className="hidden md:inline text-[10px] font-mono text-studio-500 truncate">
                · Click any graph node to inspect
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="toggle-bands-btn"
              aria-expanded={bandsExpanded}
              onClick={() => setBandsExpanded((v) => !v)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-200 transition whitespace-nowrap"
            >
              {bandsExpanded ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5" /> Collapse Bands
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5" /> Expand All Bands ({state.activeBands.length}/16)
                </>
              )}
            </button>
            <button
              onClick={handleAddBand}
              disabled={state.activeBands.length >= 16}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 border border-cyan-500/30 disabled:opacity-40 transition whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" /> Add Band
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-studio-950/60 text-studio-400 text-[10px] uppercase tracking-wider">
              <tr>
                <th className="py-1 px-3 text-left">#</th>
                <th className="py-1 px-2 text-left">On</th>
                <th className="py-1 px-2 text-left">Filter</th>
                <th className="py-1 px-2 text-left">Frequency</th>
                <th className="py-1 px-2 text-left">Gain (dB)</th>
                <th className="py-1 px-2 text-left">Q</th>
                <th className="py-1 px-3 text-right">Del</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-studio-800/70">
              {visibleBands.map(({ band, idx }) => (
                <tr
                  key={band.id}
                  onClick={() => setSelectedBandId(band.id)}
                  className={`${
                    selectedBandId === band.id ? 'bg-cyan-500/10' : 'hover:bg-studio-850/60'
                  } ${band.enabled ? '' : 'opacity-45'}`}
                >
                  <td className="py-1 px-3 font-mono text-studio-400">{idx + 1}</td>
                  <td className="py-1 px-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={band.enabled}
                      aria-label={`Toggle band ${idx + 1}`}
                      title={band.enabled ? `Bypass band ${idx + 1}` : `Enable band ${idx + 1}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateBands(
                          state.activeBands.map((b) =>
                            b.id === band.id ? { ...b, enabled: !b.enabled } : b
                          )
                        );
                      }}
                      className={`w-5 h-5 rounded-full flex items-center justify-center border transition cursor-pointer ${
                        band.enabled
                          ? 'border-cyan-400/70 bg-cyan-500/15'
                          : 'border-studio-600 bg-studio-950 hover:border-studio-500'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full transition ${
                          band.enabled
                            ? 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.85)]'
                            : 'bg-studio-700'
                        }`}
                      />
                    </button>
                  </td>
                  <td className="py-1 px-2">
                    <select
                      value={band.type}
                      onChange={(e) =>
                        onUpdateBands(
                          state.activeBands.map((b) =>
                            b.id === band.id ? { ...b, type: e.target.value as EQFilterType } : b
                          )
                        )
                      }
                      className="bg-studio-950 border border-studio-700 rounded px-1.5 py-0.5 text-[11px] font-mono outline-none"
                    >
                      <option value="peaking">Peaking</option>
                      <option value="lowshelf">Low Shelf</option>
                      <option value="highshelf">High Shelf</option>
                      <option value="lowpass">Low Pass</option>
                      <option value="highpass">High Pass</option>
                      <option value="notch">Notch</option>
                    </select>
                  </td>
                  <td className="py-1 px-2">
                    <input
                      type="number"
                      min={20}
                      max={20000}
                      step={1}
                      value={Math.round(band.freq)}
                      onChange={(e) =>
                        onUpdateBands(
                          state.activeBands.map((b) =>
                            b.id === band.id
                              ? { ...b, freq: Math.max(20, Math.min(20000, Number(e.target.value) || 20)) }
                              : b
                          )
                        )
                      }
                      className="w-20 bg-studio-950 border border-studio-700 rounded px-1.5 py-0.5 font-mono text-[11px] outline-none"
                    />
                    <span className="text-[10px] text-studio-500 ml-1.5">{formatFreq(band.freq)}</span>
                  </td>
                  <td className="py-1 px-2">
                    <input
                      type="number"
                      min={-18}
                      max={18}
                      step={0.1}
                      value={band.gainDb}
                      onChange={(e) =>
                        onUpdateBands(
                          state.activeBands.map((b) =>
                            b.id === band.id
                              ? { ...b, gainDb: Math.max(-18, Math.min(18, Number(e.target.value) || 0)) }
                              : b
                          )
                        )
                      }
                      className="w-16 bg-studio-950 border border-studio-700 rounded px-1.5 py-0.5 font-mono text-[11px] outline-none"
                    />
                  </td>
                  <td className="py-1 px-2">
                    <input
                      type="number"
                      min={0.1}
                      max={15}
                      step={0.05}
                      value={band.q}
                      onChange={(e) =>
                        onUpdateBands(
                          state.activeBands.map((b) =>
                            b.id === band.id
                              ? { ...b, q: Math.max(0.1, Math.min(15, Number(e.target.value) || 1)) }
                              : b
                          )
                        )
                      }
                      className="w-16 bg-studio-950 border border-studio-700 rounded px-1.5 py-0.5 font-mono text-[11px] outline-none"
                    />
                  </td>
                  <td className="py-1 px-3 text-right">
                    <button
                      onClick={() => onUpdateBands(state.activeBands.filter((b) => b.id !== band.id))}
                      className="text-studio-500 hover:text-rose-400 transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {state.activeBands.length === 0 && (
                <tr>
                  <td colSpan={7} className="text-center py-5 text-studio-500">
                    No EQ bands active (flat). Click &quot;Add Band&quot;, double-click the graph, or import an AutoEQ profile.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
        );
      })()}

      {/* Paste AutoEQ Modal */}
      {showPasteModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-studio-900 border border-studio-700 rounded-2xl w-full max-w-lg p-5 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-studio-100">
                Paste AutoEQ / Oratory1990 / EqualizerAPO Curve
              </h3>
              <button onClick={closePasteModal} className="text-studio-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={pasteName}
              onChange={(e) => setPasteName(e.target.value)}
              placeholder="Profile Name (e.g. HiFiMAN Ananda Stealth Oratory)"
              className="w-full bg-studio-950 border border-studio-700 rounded-lg px-3 py-2 text-xs outline-none focus:border-cyan-500"
            />
            <textarea
              rows={8}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={`Preamp: -6.2 dB\nFilter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.71\nFilter 2: ON PK Fc 190 Hz Gain -1.3 dB Q 0.95\n...`}
              className="w-full bg-studio-950 border border-studio-700 rounded-lg px-3 py-2 text-xs font-mono outline-none focus:border-cyan-500"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={closePasteModal}
                className="px-3 py-1.5 rounded-lg text-xs text-studio-300 bg-studio-800 hover:bg-studio-700"
              >
                Cancel
              </button>
              <button
                onClick={handlePasteSubmit}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500 text-studio-950 hover:bg-cyan-400"
              >
                Import Profile
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </main>
  );
});
