import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  Square,
  Volume2,
  VolumeX,
  Upload,
  Activity,
  MonitorSpeaker,
  HelpCircle,
  X,
  ChevronUp
} from 'lucide-react';
import type { AudioSourceMode, MeterSnapshot } from '../types/audio';
import { DEFAULT_METERS } from '../utils/defaults';
import { audioEngine } from '../dsp/audioEngine';
import { isElectronApp } from '../utils/platform';
import { ToggleSwitch } from './ToggleSwitch';

export interface FeedbackLoopStatus {
  risk: boolean;
  defaultDeviceName: string;
}

interface TransportMeterBarProps {
  sourceMode: AudioSourceMode;
  isPlaying: boolean;
  volume: number;
  loadedFileName: string | null;
  loadedFileChannels: number;
  selectedDeviceId: string;
  selectedOutputDeviceId: string;
  thruEnabled: boolean;
  thruOutputDeviceId: string;
  loopbackMuteDefault: boolean;
  onSelectSource: (mode: AudioSourceMode) => void;
  onTogglePlay: () => void;
  onVolumeChange: (vol: number) => void;
  onLoadAudioFile: (file: File) => void;
  onSelectDevice: (deviceId: string) => void;
  onSelectOutputDevice: (deviceId: string) => void;
  onToggleThru: () => void;
  onSetThruOutputDevice: (deviceId: string) => void;
  onToggleLoopbackMute: (mute: boolean) => void;
  onFeedbackStatusChange?: (status: FeedbackLoopStatus) => void;
}

const METER_SEGMENTS = [
  -54, -48, -42, -36, -32, -28, -24, -21, -18, -15, -13, -11, -9, -7.5, -6.5, -6, -5, -4, -3, -2, -1.5, -1, -0.5, 0
] as const;

const PEAK_HOLD_MS = 2000;

function linearToDb(vol: number): number {
  if (vol <= 0.001) return -60;
  return Math.max(-60, Math.min(3.5, 20 * Math.log10(vol)));
}

function dbToLinear(db: number): number {
  if (db <= -59.9) return 0;
  return Math.max(0, Math.min(1.5, Math.pow(10, db / 20)));
}

const SegmentedMeterBar: React.FC<{
  db: number;
  peakHoldDb?: number;
  clipLatched?: boolean;
  thin?: boolean;
  testId?: string;
}> = ({ db, peakHoldDb = -96, clipLatched = false, thin = false, testId }) => {
  let holdIdx = -1;
  if (peakHoldDb > -59) {
    for (let i = METER_SEGMENTS.length - 1; i >= 0; i--) {
      if (peakHoldDb >= METER_SEGMENTS[i]) {
        holdIdx = i;
        break;
      }
    }
  }
  return (
    <div
      data-testid={testId}
      className={`${thin ? 'h-[6px]' : 'h-2.5'} flex items-center gap-[1.5px] px-[1.5px] rounded-sm bg-studio-950 border border-studio-800 overflow-hidden`}
    >
      {METER_SEGMENTS.map((thresh, idx) => {
        const lit = db >= thresh;
        const isHold = idx === holdIdx && !lit;
        const color = isHold
          ? thresh > -1
            ? 'bg-rose-400'
            : thresh >= -6
              ? 'bg-amber-300'
              : 'bg-emerald-200'
          : clipLatched && thresh >= -1
            ? 'bg-rose-500 shadow-[0_0_4px_rgba(244,63,94,0.8)]'
            : !lit
              ? 'bg-studio-800/75'
              : thresh > -1
                ? 'bg-rose-500'
                : thresh >= -6
                  ? 'bg-amber-400'
                  : 'bg-emerald-400';
        return (
          <span
            key={idx}
            className={`flex-1 ${thin ? 'h-[3px]' : 'h-1.5'} rounded-[1px] transition-colors duration-75 ${color}`}
          />
        );
      })}
    </div>
  );
};

function stripDefaultPrefix(label: string): string {
  return label.replace(/^(Default|Communications)\s*-\s*/i, '').trim();
}

export const TransportMeterBar = React.memo<TransportMeterBarProps>(({
  sourceMode,
  isPlaying,
  volume,
  loadedFileName,
  loadedFileChannels,
  selectedDeviceId,
  selectedOutputDeviceId,
  thruEnabled,
  thruOutputDeviceId,
  loopbackMuteDefault,
  onSelectSource,
  onTogglePlay,
  onVolumeChange,
  onLoadAudioFile,
  onSelectDevice,
  onSelectOutputDevice,
  onToggleThru,
  onSetThruOutputDevice,
  onToggleLoopbackMute,
  onFeedbackStatusChange
}) => {
  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [defaultOutputGroupId, setDefaultOutputGroupId] = useState('');
  const [defaultOutputName, setDefaultOutputName] = useState('');
  const [showRoutingGuide, setShowRoutingGuide] = useState(false);
  const [showThruPicker, setShowThruPicker] = useState(false);
  const [editingVol, setEditingVol] = useState(false);
  const [volDraft, setVolDraft] = useState('');
  const prevVolRef = useRef(volume > 0.01 ? volume : 0.85);
  const thruWrapRef = useRef<HTMLDivElement | null>(null);
  const volInputRef = useRef<HTMLInputElement | null>(null);
  const volWrapRef = useRef<HTMLDivElement | null>(null);

  const volDb = linearToDb(volume);
  const isMuted = volume <= 0.001;

  useEffect(() => {
    if (volume > 0.005) prevVolRef.current = volume;
  }, [volume]);

  useEffect(() => {
    if (editingVol) {
      volInputRef.current?.focus();
      volInputRef.current?.select();
    }
  }, [editingVol]);

  useEffect(() => {
    if (!showThruPicker) return;
    const onDown = (e: MouseEvent) => {
      if (thruWrapRef.current && !thruWrapRef.current.contains(e.target as Node)) {
        setShowThruPicker(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [showThruPicker]);

  useEffect(() => {
    const el = volWrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const step = e.shiftKey ? 0.1 : 0.5;
      const nextDb = Math.max(-60, Math.min(3.5, linearToDb(volume) + (e.deltaY < 0 ? step : -step)));
      onVolumeChange(dbToLinear(nextDb));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [volume, onVolumeChange]);

  const refreshDevices = useCallback(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        const filteredInputs = list.filter(
          (d) =>
            d.kind === 'audioinput' &&
            d.deviceId !== 'default' &&
            d.deviceId !== 'communications'
        );
        setInputDevices(filteredInputs);
        if (
          selectedDeviceId &&
          !filteredInputs.some((d) => d.deviceId === selectedDeviceId)
        ) {
          onSelectDevice('');
        }
        const allOutputs = list.filter((d) => d.kind === 'audiooutput');
        const defaultEntry = allOutputs.find((d) => d.deviceId === 'default');
        setDefaultOutputGroupId(defaultEntry?.groupId || '');
        setDefaultOutputName(defaultEntry?.label ? stripDefaultPrefix(defaultEntry.label) : '');
        const filteredOutputs = allOutputs.filter(
          (d) => d.deviceId !== 'default' && d.deviceId !== 'communications'
        );
        setOutputDevices(filteredOutputs);
        if (
          selectedOutputDeviceId &&
          !filteredOutputs.some((d) => d.deviceId === selectedOutputDeviceId)
        ) {
          onSelectOutputDevice('');
        }
      })
      .catch(() => {});
  }, [selectedDeviceId, onSelectDevice, selectedOutputDeviceId, onSelectOutputDevice]);

  useEffect(() => {
    refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
    };
  }, [refreshDevices, sourceMode, isPlaying]);

  const selectedOutputObj = outputDevices.find((d) => d.deviceId === selectedOutputDeviceId);
  const sameAsDefault =
    !selectedOutputDeviceId ||
    (Boolean(defaultOutputGroupId) && selectedOutputObj?.groupId === defaultOutputGroupId) ||
    (Boolean(defaultOutputName) &&
      Boolean(selectedOutputObj?.label) &&
      stripDefaultPrefix(selectedOutputObj!.label).toLowerCase() === defaultOutputName.toLowerCase());
  const feedbackRisk = sourceMode === 'system-loopback' && sameAsDefault && !loopbackMuteDefault;

  useEffect(() => {
    onFeedbackStatusChange?.({
      risk: feedbackRisk,
      defaultDeviceName: defaultOutputName || 'System Default'
    });
  }, [feedbackRisk, defaultOutputName, onFeedbackStatusChange]);

  const handleFilePick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*,.wav,.flac,.mp3,.ogg';
    input.onchange = () => {
      const f = input.files?.[0];
      if (f) onLoadAudioFile(f);
    };
    input.click();
  };

  const commitVolEdit = () => {
    setEditingVol(false);
    const m = volDraft.trim().match(/-?\d+(\.\d+)?/);
    if (m) {
      const parsed = parseFloat(m[0]);
      if (Number.isFinite(parsed)) {
        onVolumeChange(dbToLinear(Math.max(-60, Math.min(3.5, parsed))));
      }
    }
  };

  return (
    <footer className="h-[64px] bg-studio-900 border-t border-studio-700/80 px-3 flex items-center justify-between gap-2.5 shrink-0">
      {/* Left: Transport + Source */}
      <div className="flex items-center gap-2 shrink-0">
        {sourceMode === 'live-input' || sourceMode === 'system-loopback' ? (
          <button
            onClick={onTogglePlay}
            className={`h-9 px-2.5 rounded-lg flex items-center gap-1.5 border text-[11px] font-mono font-semibold transition shrink-0 ${
              isPlaying
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 hover:bg-emerald-500/30'
                : 'bg-studio-850 text-amber-300 border-amber-500/40 hover:bg-studio-800'
            }`}
            title={isPlaying ? 'Live monitoring active - click to pause/mute' : 'Click to reconnect live monitoring'}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isPlaying ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
              }`}
            />
            {isPlaying ? 'LIVE' : 'PAUSED'}
          </button>
        ) : (
          <button
            onClick={onTogglePlay}
            className={`w-9 h-9 rounded-lg flex items-center justify-center border transition shrink-0 ${
              isPlaying
                ? 'bg-cyan-500 text-studio-950 border-cyan-400 shadow-lg shadow-cyan-500/20'
                : 'bg-studio-850 text-studio-100 border-studio-600 hover:border-cyan-400/60'
            }`}
            title={isPlaying ? 'Stop audio playback' : 'Play selected test source / file'}
          >
            {isPlaying ? (
              <Square className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>
        )}

        <select
          value={sourceMode}
          onChange={(e) => {
            const next = e.target.value as AudioSourceMode;
            if (next === 'file' && !loadedFileName) handleFilePick();
            else onSelectSource(next);
          }}
          className={`bg-studio-950 border rounded-lg text-xs font-medium px-2 py-1.5 outline-none cursor-pointer ${
            sourceMode === 'system-loopback' || sourceMode === 'live-input'
              ? 'border-emerald-500/45 text-emerald-300'
              : 'border-studio-700 text-studio-100'
          }`}
          title="Audio input source"
        >
          <option value="system-loopback">Win Audio (Loopback)</option>
          <option value="live-input">Live Input / Cable</option>
          <option value="pink-noise">Pink Noise</option>
          <option value="sine-sweep">Sine Sweep</option>
          <option value="file">Audio File…</option>
        </select>

        {sourceMode === 'file' && (
          <button
            onClick={handleFilePick}
            className="flex items-center gap-1 text-[11px] font-mono text-studio-300 hover:text-cyan-300 bg-studio-850 border border-studio-700 px-2 py-1.5 rounded-lg truncate max-w-[120px]"
            title={loadedFileName || 'Load audio file'}
          >
            <Upload className="w-3 h-3 shrink-0" />
            <span className="truncate">
              {loadedFileName ? `${loadedFileName} (${loadedFileChannels}ch)` : 'Open…'}
            </span>
          </button>
        )}

        {sourceMode === 'live-input' && (
          <select
            value={selectedDeviceId}
            onChange={(e) => onSelectDevice(e.target.value)}
            className="bg-studio-850 border border-studio-700 rounded-lg text-[11px] text-studio-200 px-2 py-1.5 max-w-[145px] outline-none"
            title="Input capture device"
          >
            <option value="">In: Default Device</option>
            {inputDevices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                In: {d.label || `Input ${d.deviceId.slice(0, 6)}`}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Center: Isolated High-Frequency Segmented IN LUFS / Split L/R OUT TP / Phase Correlation / GR / Clip */}
      <LiveMeterCluster />

      {/* Right: Thru Preset, Widened Output Device, Guide, Latency & dB Master Volume */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Output 'Thru' Preset Toggle + Secondary Output Picker */}
        <div ref={thruWrapRef} className="relative flex items-center shrink-0">
          <div className="inline-flex items-center rounded-lg border border-studio-700 bg-studio-850 overflow-hidden">
            <button
              type="button"
              data-testid="thru-toggle-btn"
              aria-pressed={thruEnabled}
              onClick={onToggleThru}
              onContextMenu={(e) => {
                e.preventDefault();
                setShowThruPicker((v) => !v);
              }}
              title="Output Thru: bypass processing & switch to secondary output device (right-click or chevron to pick device)"
              className={`px-2 py-1.5 text-[10px] font-mono font-bold tracking-wider transition ${
                thruEnabled
                  ? 'bg-amber-500 text-studio-950'
                  : 'text-studio-300 hover:text-white hover:bg-studio-800'
              }`}
            >
              THRU
            </button>
            <button
              type="button"
              aria-label="Configure Thru output device"
              onClick={() => setShowThruPicker((v) => !v)}
              className="px-1 py-1.5 border-l border-studio-700 text-studio-400 hover:text-cyan-300 hover:bg-studio-800 transition"
              title="Pick secondary output device for Thru mode"
            >
              <ChevronUp className="w-3 h-3" />
            </button>
          </div>
          {showThruPicker && (
            <div className="absolute bottom-full right-0 mb-2 z-50 bg-studio-900 border border-studio-700 rounded-xl p-2.5 shadow-2xl w-64 space-y-1.5">
              <div className="text-[10px] font-mono uppercase tracking-wider text-studio-400">
                Thru Secondary Output
              </div>
              <select
                value={thruOutputDeviceId}
                onChange={(e) => {
                  onSetThruOutputDevice(e.target.value);
                  setShowThruPicker(false);
                }}
                className="w-full bg-studio-950 border border-studio-700 rounded-lg text-[11px] text-studio-200 px-2 py-1.5 outline-none"
              >
                <option value="">System Default (Unprocessed)</option>
                {outputDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `Speaker ${d.deviceId.slice(0, 6)}`}
                  </option>
                ))}
              </select>
              <div className="text-[9px] text-studio-500">
                One-click THRU routes unprocessed audio to this device.
              </div>
            </div>
          )}
        </div>

        <select
          value={selectedOutputDeviceId}
          onChange={(e) => onSelectOutputDevice(e.target.value)}
          className={`bg-studio-850 border rounded-lg text-[11px] px-2 py-1.5 w-[180px] xl:w-[235px] outline-none cursor-pointer ${
            feedbackRisk
              ? 'border-amber-500/70 text-amber-200'
              : thruEnabled
                ? 'border-amber-500/50 text-amber-200'
                : 'border-studio-700 text-studio-200'
          }`}
          title="Output device for processed headphone audio"
        >
          <option value="">Out: System Default</option>
          {outputDevices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              Out: {d.label || `Speaker ${d.deviceId.slice(0, 6)}`}
            </option>
          ))}
        </select>

        <button
          onClick={() => setShowRoutingGuide(true)}
          className="p-1.5 rounded-lg bg-studio-850 hover:bg-studio-800 border border-studio-700 text-studio-400 hover:text-cyan-300 transition shrink-0"
          title="Windows system audio routing guide"
        >
          <HelpCircle className="w-3.5 h-3.5" />
        </button>

        <LiveLatencyReadout />

        {/* Master Volume in dB + Clickable Mute Icon + Double-Click Reset to 0.0 dB */}
        <div
          ref={volWrapRef}
          className="flex items-center gap-1.5 bg-studio-950/60 px-2 py-1 rounded-lg border border-studio-800 shrink-0"
          title="Master volume (double-click to reset to 0.0 dB · click icon to mute · scroll to nudge)"
        >
          <button
            type="button"
            data-testid="master-mute-btn"
            aria-label={isMuted ? 'Unmute master output' : 'Mute master output'}
            onClick={() => {
              if (isMuted) onVolumeChange(prevVolRef.current || 0.85);
              else onVolumeChange(0);
            }}
            className="text-studio-400 hover:text-cyan-300 transition shrink-0"
          >
            {isMuted ? (
              <VolumeX className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>
          <input
            type="range"
            aria-label="Master Output Volume (dB)"
            min={-60}
            max={3.5}
            step={0.1}
            value={volDb}
            onDoubleClick={() => onVolumeChange(1.0)}
            onChange={(e) => onVolumeChange(dbToLinear(parseFloat(e.target.value)))}
            className="studio-slider w-14 xl:w-16"
          />
          {editingVol ? (
            <input
              ref={volInputRef}
              type="text"
              value={volDraft}
              onChange={(e) => setVolDraft(e.target.value)}
              onBlur={commitVolEdit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitVolEdit();
                else if (e.key === 'Escape') setEditingVol(false);
              }}
              className="w-12 bg-studio-950 border border-cyan-500/70 rounded px-1 text-[10px] font-mono tabular-nums text-right text-cyan-200 outline-none"
            />
          ) : (
            <button
              type="button"
              data-testid="master-volume-db"
              onClick={() => {
                setVolDraft(volDb.toFixed(1));
                setEditingVol(true);
              }}
              onDoubleClick={() => onVolumeChange(1.0)}
              className="text-[10px] font-mono tabular-nums text-studio-200 w-11 text-right hover:text-cyan-300 transition"
            >
              {isMuted ? '-∞ dB' : `${volDb >= 0 ? '+' : ''}${volDb.toFixed(1)}`}
            </button>
          )}
        </div>
      </div>

      {/* Windows System Audio Routing Guide Modal */}
      {showRoutingGuide && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-studio-900 border border-studio-700 rounded-2xl w-full max-w-xl p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <MonitorSpeaker className="w-4 h-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-studio-100">
                  Routing Windows Audio Through TruePhones
                </h3>
              </div>
              <button
                onClick={() => setShowRoutingGuide(false)}
                className="text-studio-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-studio-300 space-y-3 leading-relaxed">
              <div className="bg-studio-950/70 border border-studio-800 rounded-xl p-3.5 space-y-1.5">
                <div className="font-semibold text-emerald-300">
                  Option 1: Dual-Output Loopback (Zero extra installs)
                </div>
                <ol className="list-decimal list-inside space-y-1 text-studio-300">
                  <li>
                    In Windows Sound Settings, set your <b>Default Output</b> to an unused device
                    (e.g., <i>Realtek</i> or <i>NVIDIA HDMI</i>).
                  </li>
                  <li>
                    In TruePhones, pick <b>Win Audio (Loopback)</b>; live monitoring connects automatically.
                  </li>
                  <li>
                    Select your headphones / interface in the <b>Out:</b> dropdown at the bottom right.
                  </li>
                </ol>
                {isElectronApp() && (
                  <div className="flex items-center justify-between gap-3 pt-2 text-[11px] text-amber-200">
                    <span>Mute Windows default output while capturing (WASAPI loopbackWithMute)</span>
                    <ToggleSwitch
                      size="sm"
                      checked={loopbackMuteDefault}
                      onChange={onToggleLoopbackMute}
                      label="Mute Windows default output while capturing"
                    />
                  </div>
                )}
              </div>

              <div className="bg-studio-950/70 border border-studio-800 rounded-xl p-3.5 space-y-1.5">
                <div className="font-semibold text-cyan-300">
                  Option 2: Virtual Cable / Interface Loopback (Best for single device)
                </div>
                <ol className="list-decimal list-inside space-y-1 text-studio-300">
                  <li>
                    Set Windows <b>Default Output</b> to <b>CABLE Input</b> (VB-Cable) or your
                    interface&apos;s Loopback bus.
                  </li>
                  <li>
                    In TruePhones, select <b>Live Input / Cable</b> and choose <b>CABLE Output</b>.
                  </li>
                  <li>
                    Pick your physical <b>Headphones</b> in the <b>Out:</b> dropdown.
                  </li>
                </ol>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                onClick={() => setShowRoutingGuide(false)}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500 text-studio-950 hover:bg-cyan-400"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </footer>
  );
});

const LiveMeterCluster = React.memo(() => {
  const [meters, setMeters] = useState<MeterSnapshot>(() => audioEngine.getLatestMeters() || DEFAULT_METERS);
  const [clipLatched, setClipLatched] = useState(false);
  const [holdL, setHoldL] = useState(-96);
  const [holdR, setHoldR] = useState(-96);
  const holdLRef = useRef({ db: -96, ts: 0 });
  const holdRRef = useRef({ db: -96, ts: 0 });
  const pendingMeterRef = useRef<MeterSnapshot | null>(null);
  const rafRef = useRef<number | null>(null);
  const clipRef = useRef(false);

  useEffect(() => {
    const flush = () => {
      rafRef.current = null;
      const m = pendingMeterRef.current;
      if (!m) return;
      pendingMeterRef.current = null;
      setMeters(m);
      setHoldL(holdLRef.current.db);
      setHoldR(holdRRef.current.db);
      if (clipRef.current) {
        setClipLatched(true);
      }
    };
    const unsub = audioEngine.subscribeMeters((m) => {
      pendingMeterRef.current = m;
      if (m.clipped || m.outPeakDb > 0.0) {
        clipRef.current = true;
      }
      const now = Date.now();
      const pkL = m.outPeakLDb ?? m.outPeakDb;
      const pkR = m.outPeakRDb ?? m.outPeakDb;
      if (pkL >= holdLRef.current.db || now - holdLRef.current.ts > PEAK_HOLD_MS) {
        holdLRef.current = { db: pkL, ts: now };
      }
      if (pkR >= holdRRef.current.db || now - holdRRef.current.ts > PEAK_HOLD_MS) {
        holdRRef.current = { db: pkR, ts: now };
      }
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(flush);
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

  const resetClipAndHold = () => {
    clipRef.current = false;
    setClipLatched(false);
    holdLRef.current = { db: -96, ts: 0 };
    holdRRef.current = { db: -96, ts: 0 };
    setHoldL(-96);
    setHoldR(-96);
  };

  const outL = meters.outPeakLDb ?? meters.outPeakDb;
  const outR = meters.outPeakRDb ?? meters.outPeakDb;
  const corr = Math.max(-1, Math.min(1, meters.phaseCorrelation ?? 0));
  const corrPct = ((corr + 1) / 2) * 100;
  const corrColor = corr < -0.15 ? 'bg-rose-500' : corr < 0.25 ? 'bg-amber-400' : 'bg-emerald-400';

  return (
    <div className="hidden md:flex items-center gap-3 flex-1 max-w-[600px] min-w-[260px]">
      {/* IN LUFS */}
      <div className="flex-1 min-w-[82px]">
        <div className="flex justify-between text-[10px] font-mono tabular-nums text-studio-400 mb-0.5">
          <span>IN{meters.inputChannels > 2 ? ` ${meters.inputChannels}CH` : ' LUFS'}</span>
          <span className="text-studio-100 font-medium truncate tabular-nums">
            {meters.inLufs <= -69 ? '--' : `${meters.inLufs.toFixed(1)}`} dB
          </span>
        </div>
        <SegmentedMeterBar db={meters.inPeakDb} testId="segmented-meter-in" />
      </div>

      {/* Stereo Split L/R OUT TP + 2-second Peak Hold */}
      <div className="flex-1 min-w-[96px]" data-testid="segmented-meter-out">
        <div className="flex justify-between text-[10px] font-mono tabular-nums text-studio-400 mb-0.5">
          <span>OUT TP</span>
          <span className={clipLatched ? 'text-rose-400 font-bold tabular-nums' : 'text-cyan-300 font-medium tabular-nums truncate'}>
            {meters.outPeakDb <= -90 ? '--' : `${meters.outPeakDb.toFixed(1)}`} dB
          </span>
        </div>
        <div className="space-y-[2px]">
          <div className="flex items-center gap-1">
            <span className="text-[8px] font-mono text-studio-500 leading-none w-2">L</span>
            <div className="flex-1">
              <SegmentedMeterBar thin db={outL} peakHoldDb={holdL} clipLatched={clipLatched} />
            </div>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[8px] font-mono text-studio-500 leading-none w-2">R</span>
            <div className="flex-1">
              <SegmentedMeterBar thin db={outR} peakHoldDb={holdR} clipLatched={clipLatched} />
            </div>
          </div>
        </div>
      </div>

      {/* Phase Correlation Meter (-1 to +1) */}
      <div className="hidden xl:block w-[74px] shrink-0" data-testid="phase-correlation-meter">
        <div className="flex justify-between text-[9px] font-mono tabular-nums text-studio-400 mb-0.5">
          <span>CORR</span>
          <span className={corr < -0.15 ? 'text-rose-400 font-semibold' : 'text-studio-200'}>
            {corr >= 0 ? '+' : ''}
            {corr.toFixed(2)}
          </span>
        </div>
        <div className="relative h-2.5 rounded-sm bg-studio-950 border border-studio-800 overflow-hidden">
          <div className="absolute top-0 bottom-0 left-1/2 w-px bg-studio-600/80" />
          <div
            className={`absolute top-0.5 bottom-0.5 w-1.5 -ml-[3px] rounded-sm transition-all duration-75 ${corrColor}`}
            style={{ left: `${corrPct}%` }}
          />
        </div>
        <div className="flex justify-between text-[7px] font-mono text-studio-500 leading-none mt-0.5">
          <span>-1</span>
          <span>0</span>
          <span>+1</span>
        </div>
      </div>

      {/* GR + Latching Clip */}
      <div className="flex items-center gap-2 shrink-0 border-l border-studio-700/70 pl-2.5">
        <div className="text-[10px] font-mono tabular-nums text-right min-w-[38px]">
          <div className="text-[9px] text-studio-500 leading-none">GR</div>
          <div className={meters.gainReductionDb > 0.2 ? 'text-amber-400 font-semibold mt-0.5 tabular-nums' : 'text-studio-300 mt-0.5 tabular-nums'}>
            -{meters.gainReductionDb.toFixed(1)}
          </div>
        </div>
        <button
          type="button"
          onClick={resetClipAndHold}
          title={clipLatched ? 'Output exceeded 0.0 dBTP - click to reset clip latch & peak hold' : 'Click to clear peak-hold ticks'}
          className={`px-1.5 py-1 rounded text-[10px] font-mono font-bold border transition ${
            clipLatched
              ? 'bg-rose-500/25 border-rose-500 text-rose-300 shadow-sm shadow-rose-500/30 animate-pulse'
              : 'bg-studio-950/80 border-studio-800 text-studio-600 hover:text-studio-400'
          }`}
        >
          CLIP
        </button>
      </div>
    </div>
  );
});

const LiveLatencyReadout = React.memo(() => {
  const [latencyMs, setLatencyMs] = useState(() => audioEngine.getLatestMeters().latencyMs);

  useEffect(() => {
    return audioEngine.subscribeMeters((m) => {
      setLatencyMs((prev) => (Math.abs(m.latencyMs - prev) >= 0.1 ? m.latencyMs : prev));
    });
  }, []);

  return (
    <div className="hidden 2xl:flex items-center gap-1 text-[10px] font-mono tabular-nums text-studio-400 pl-0.5">
      <Activity className="w-3 h-3 text-emerald-400" />
      <span>{latencyMs > 0 ? `${latencyMs.toFixed(1)}ms` : '--'}</span>
    </div>
  );
});
