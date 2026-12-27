import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import type {
  AppTab,
  AudioSourceMode,
  CustomHRIR,
  DSPState,
  EQBand,
  EnvironmentPreset,
  FavoriteCombo,
  HeadphoneProfile,
  MonitorControllerSettings,
  SnapshotSlot,
  StudioSpeakerProfile,
  VenueMode
} from './types/audio';
import {
  ENVIRONMENTS,
  HEADPHONES_CATALOG,
  SPEAKER_LAYOUTS,
  STUDIO_SPEAKERS,
  createDefaultState,
  createEmptySnapshots,
  getDefaultSpeakerForStudio,
  normalizePersistedState,
  type QuickSwitchTarget
} from './utils/defaults';
import {
  UndoStack,
  applyEditableSnapshot,
  extractEditableSnapshot,
  type EditableAudioSnapshot
} from './utils/undoHistory';
import {
  loadPersistedState,
  savePersistedState,
  setLoopbackMute,
  setMiniBarMode
} from './utils/platform';
import { audioEngine } from './dsp/audioEngine';
import { STAGE_CONFIGS, resolveStudioSpeakerForRoom } from './data/stageConfig';
import { TopBar } from './components/TopBar';
import { HeadphonePickerDrawer } from './components/HeadphonePickerDrawer';
import { QuickSwitcherModal } from './components/QuickSwitcherModal';
import { MiniBarView } from './components/MiniBarView';
import { CalibrationEQView } from './components/CalibrationEQView';
import { MonitorRoomView } from './components/MonitorRoomView';
import { TransportMeterBar, type FeedbackLoopStatus } from './components/TransportMeterBar';

const HRTFCalibrationView = lazy(() =>
  import('./components/HRTFCalibrationView').then((m) => ({ default: m.HRTFCalibrationView }))
);
const MultichannelView = lazy(() =>
  import('./components/MultichannelView').then((m) => ({ default: m.MultichannelView }))
);

const TabLoadingFallback: React.FC = () => (
  <div className="h-full w-full flex items-center justify-center bg-studio-950 text-xs font-mono text-studio-400">
    Loading module…
  </div>
);

function cloneState(s: DSPState): DSPState {
  return JSON.parse(JSON.stringify(s)) as DSPState;
}

function isLiveSource(mode: AudioSourceMode): boolean {
  return mode === 'live-input' || mode === 'system-loopback';
}

export const App: React.FC = () => {
  const [state, setState] = useState<DSPState>(() => createDefaultState());
  const [hydrated, setHydrated] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTab>('calibration');
  const [snapshots, setSnapshots] = useState<SnapshotSlot[]>(() => createEmptySnapshots());
  const [activeSnapshotIdx, setActiveSnapshotIdx] = useState<number | null>(null);
  const [sourceMode, setSourceMode] = useState<AudioSourceMode>('pink-noise');
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [loadedFileName, setLoadedFileName] = useState<string | null>(null);
  const [loadedFileChannels, setLoadedFileChannels] = useState(2);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [selectedOutputDeviceId, setSelectedOutputDeviceId] = useState('');
  const [thruEnabled, setThruEnabled] = useState(false);
  const [thruOutputDeviceId, setThruOutputDeviceId] = useState('');
  const [loopbackMuteDefault, setLoopbackMuteDefault] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [miniBarActive, setMiniBarActive] = useState(false);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [importTrigger, setImportTrigger] = useState(0);
  const [feedbackStatus, setFeedbackStatus] = useState<FeedbackLoopStatus>({
    risk: false,
    defaultDeviceName: 'System Default'
  });
  const autoStartAttemptedRef = React.useRef(false);
  const undoStackRef = React.useRef(new UndoStack<EditableAudioSnapshot>(50));
  const lastUndoPushMsRef = React.useRef(0);
  const preThruRef = React.useRef<{ outputDeviceId: string; bypassed: boolean } | null>(null);
  const stateRef = React.useRef(state);
  stateRef.current = state;

  const recordUndoSnapshot = useCallback((prev: DSPState, coalesceMs = 0) => {
    const now = Date.now();
    if (coalesceMs > 0 && now - lastUndoPushMsRef.current < coalesceMs) {
      return;
    }
    lastUndoPushMsRef.current = now;
    undoStackRef.current.push(extractEditableSnapshot(prev));
  }, []);

  // Hydrate saved state (including routing: sourceMode, input & output devices) on mount
  useEffect(() => {
    loadPersistedState().then((raw) => {
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as {
            state?: DSPState;
            snapshots?: SnapshotSlot[];
            sourceMode?: AudioSourceMode;
            selectedDeviceId?: string;
            outputDeviceId?: string;
            thruOutputDeviceId?: string;
            loopbackMuteDefault?: boolean;
          };
          if (parsed.state) {
            setState((prev) => normalizePersistedState(parsed.state, prev));
          }
          if (Array.isArray(parsed.snapshots) && parsed.snapshots.length === 4) {
            setSnapshots(
              parsed.snapshots.map((slot) => ({
                ...slot,
                state: slot.populated && slot.state ? normalizePersistedState(slot.state) : null
              }))
            );
          }
          if (parsed.sourceMode) {
            const rawMode = parsed.sourceMode as string;
            const safeMode: AudioSourceMode =
              rawMode === 'system-loopback' ||
              rawMode === 'live-input' ||
              rawMode === 'pink-noise' ||
              rawMode === 'sine-sweep' ||
              rawMode === 'file'
                ? rawMode
                : 'pink-noise';
            setSourceMode(safeMode);
          }
          if (typeof parsed.selectedDeviceId === 'string') {
            setSelectedDeviceId(parsed.selectedDeviceId);
          }
          if (typeof parsed.outputDeviceId === 'string') {
            const safeOut =
              parsed.outputDeviceId === 'default' || parsed.outputDeviceId === 'communications'
                ? ''
                : parsed.outputDeviceId;
            setSelectedOutputDeviceId(safeOut);
            audioEngine.setOutputDevice(safeOut).catch(() => {});
          }
          if (typeof parsed.thruOutputDeviceId === 'string') {
            const safeThru =
              parsed.thruOutputDeviceId === 'default' ||
              parsed.thruOutputDeviceId === 'communications'
                ? ''
                : parsed.thruOutputDeviceId;
            setThruOutputDeviceId(safeThru);
          }
          if (typeof parsed.loopbackMuteDefault === 'boolean') {
            setLoopbackMuteDefault(parsed.loopbackMuteDefault);
            setLoopbackMute(parsed.loopbackMuteDefault).catch(() => {});
          }
        } catch {
          // ignore malformed stored state
        }
      }
      setHydrated(true);
    });
  }, []);

  // Persist state debounced (strip large BRIR/HRIR arrays so localStorage never overflows)
  useEffect(() => {
    if (!hydrated) return;
    const t = window.setTimeout(() => {
      const safeState: DSPState = {
        ...state,
        studioBRIR: null,
        customHRIR:
          state.customHRIR && state.customHRIR.leftTaps.length > 2048
            ? null
            : state.customHRIR,
        room: {
          ...state.room,
          useStudioBRIR: false
        }
      };
      savePersistedState(
        JSON.stringify({
          state: safeState,
          snapshots,
          sourceMode,
          selectedDeviceId,
          outputDeviceId: selectedOutputDeviceId,
          thruOutputDeviceId,
          loopbackMuteDefault
        })
      );
    }, 350);
    return () => window.clearTimeout(t);
  }, [state, snapshots, sourceMode, selectedDeviceId, selectedOutputDeviceId, thruOutputDeviceId, loopbackMuteDefault, hydrated]);

  // Auto-start live monitoring on launch when saved source is Live Input / Cable or Win Audio
  useEffect(() => {
    if (!hydrated || autoStartAttemptedRef.current) return;
    autoStartAttemptedRef.current = true;
    if (!isLiveSource(sourceMode)) return;

    audioEngine
      .setOutputDevice(selectedOutputDeviceId)
      .then(() => audioEngine.startSource(sourceMode, selectedDeviceId || undefined))
      .then(() => {
        audioEngine.setVolume(volume);
        audioEngine.applyState(stateRef.current);
        setIsPlaying(true);
      })
      .catch((err) => {
        setAudioError(err instanceof Error ? err.message : 'Unable to start live monitoring.');
        setIsPlaying(false);
      });
  }, [hydrated, sourceMode, selectedDeviceId, selectedOutputDeviceId, volume]);

  // Stop active audio streams/sources cleanly on app unmount and surface live disconnects
  useEffect(() => {
    audioEngine.setDisconnectListener((reason) => {
      setIsPlaying(false);
      setAudioError(reason);
    });
    return () => {
      audioEngine.setDisconnectListener(null);
      audioEngine.stopSource();
    };
  }, []);

  // Push DSP updates to AudioWorklet
  useEffect(() => {
    audioEngine.applyState(state);
  }, [state]);

  // Push custom HRIR changes
  useEffect(() => {
    audioEngine.setCustomHRIR(state.customHRIR, state.hrtf.useCustomIR);
  }, [state.customHRIR, state.hrtf.useCustomIR]);

  // Push Studio BRIR changes
  useEffect(() => {
    audioEngine.setStudioBRIR(state.studioBRIR, state.room.useStudioBRIR);
  }, [state.studioBRIR, state.room.useStudioBRIR]);

  const currentHeadphone =
    state.customProfiles.find((h) => h.id === state.selectedHeadphoneId) ||
    HEADPHONES_CATALOG.find((h) => h.id === state.selectedHeadphoneId);
  const currentEnv =
    ENVIRONMENTS.find((e) => e.id === state.room.environmentId) || ENVIRONMENTS[0];

  const handleOpenPicker = useCallback(() => setPickerOpen(true), []);
  const handleClosePicker = useCallback(() => setPickerOpen(false), []);
  const handleDrawerImportFile = useCallback(() => {
    setActiveTab('calibration');
    setImportTrigger((n) => n + 1);
  }, []);
  const handleDrawerOpenPaste = useCallback(() => {
    setActiveTab('calibration');
    setPasteModalOpen(true);
  }, []);
  const handleClosePasteModal = useCallback(() => setPasteModalOpen(false), []);

  const handleSelectHeadphone = useCallback((profile: HeadphoneProfile) => {
    setActiveSnapshotIdx(null);
    recordUndoSnapshot(stateRef.current);
    setState((prev) => ({
      ...prev,
      selectedHeadphoneId: profile.id,
      activeBands: profile.bands.map((b) => ({ ...b }))
    }));
  }, [recordUndoSnapshot]);

  const handleImportProfile = useCallback((profile: HeadphoneProfile) => {
    setActiveSnapshotIdx(null);
    recordUndoSnapshot(stateRef.current);
    setState((prev) => ({
      ...prev,
      customProfiles: [profile, ...prev.customProfiles.filter((p) => p.id !== profile.id)],
      selectedHeadphoneId: profile.id,
      activeBands: profile.bands.map((b) => ({ ...b }))
    }));
  }, [recordUndoSnapshot]);

  const handleUpdateBands = useCallback((bands: EQBand[]) => {
    setActiveSnapshotIdx(null);
    recordUndoSnapshot(stateRef.current, 250);
    setState((prev) => ({ ...prev, activeBands: bands }));
  }, [recordUndoSnapshot]);

  const handleUpdateState = useCallback((patch: Partial<DSPState>) => {
    setActiveSnapshotIdx(null);
    const tracksUndo =
      patch.correctionDepth !== undefined ||
      patch.detailDepth !== undefined ||
      patch.targetCurve !== undefined ||
      patch.unitTrim !== undefined ||
      patch.activeBands !== undefined ||
      patch.hrtf !== undefined;
    if (tracksUndo) {
      recordUndoSnapshot(stateRef.current, patch.targetCurve !== undefined ? 0 : 250);
    }
    setState((prev) => ({ ...prev, ...patch }));
  }, [recordUndoSnapshot]);

  const handleSelectEnvironment = useCallback((env: EnvironmentPreset) => {
    setActiveSnapshotIdx(null);
    setState((prev) => {
      const nextSpeakerId =
        env.category === 'studios'
          ? env.id !== prev.room.environmentId
            ? getDefaultSpeakerForStudio(env.id)
            : resolveStudioSpeakerForRoom(env.id, prev.room.studioSpeakerId)
          : prev.room.studioSpeakerId;
      const sp =
        env.category === 'studios'
          ? STUDIO_SPEAKERS.find((s) => s.id === nextSpeakerId) || STUDIO_SPEAKERS[0]
          : null;
      return {
        ...prev,
        room: {
          ...prev.room,
          enabled: true,
          useStudioBRIR: false,
          environmentId: env.id,
          studioSpeakerId: nextSpeakerId,
          venueMode: 'primary',
          stereoWidth: sp ? sp.stereoWidth : env.stereoWidth,
          monoSum: sp ? sp.monoSum : env.monoSum,
          airPreservation: env.defaultAirPreservation
        }
      };
    });
  }, []);

  const handleSelectVenueMode = useCallback((mode: VenueMode) => {
    setActiveSnapshotIdx(null);
    setState((prev) => {
      const env = ENVIRONMENTS.find((e) => e.id === prev.room.environmentId);
      const nextWidth =
        mode === 'secondary' && env?.altMode
          ? env.altMode.stereoWidth
          : (env?.stereoWidth ?? prev.room.stereoWidth);
      return {
        ...prev,
        room: {
          ...prev.room,
          venueMode: mode,
          stereoWidth: nextWidth
        }
      };
    });
  }, []);

  const handleSelectSpeaker = useCallback((speaker: StudioSpeakerProfile) => {
    setActiveSnapshotIdx(null);
    setState((prev) => ({
      ...prev,
      room: {
        ...prev.room,
        studioSpeakerId: speaker.id,
        stereoWidth: speaker.stereoWidth,
        monoSum: speaker.monoSum
      }
    }));
  }, []);

  const handleSelectFavorite = useCallback((fav: FavoriteCombo) => {
    const env = ENVIRONMENTS.find((e) => e.id === fav.environmentId);
    if (!env) return;
    setActiveSnapshotIdx(null);
    setState((prev) => {
      const isStudio = env.category === 'studios';
      const nextSpeakerId = isStudio
        ? resolveStudioSpeakerForRoom(env.id, fav.studioSpeakerId || prev.room.studioSpeakerId)
        : prev.room.studioSpeakerId;
      const sp = isStudio
        ? STUDIO_SPEAKERS.find((s) => s.id === nextSpeakerId) || STUDIO_SPEAKERS[0]
        : null;
      const nextMode: VenueMode = !isStudio && fav.venueMode === 'secondary' && env.altMode
        ? 'secondary'
        : 'primary';
      const alt = nextMode === 'secondary' ? env.altMode : null;
      return {
        ...prev,
        room: {
          ...prev.room,
          enabled: true,
          useStudioBRIR: false,
          environmentId: env.id,
          studioSpeakerId: nextSpeakerId,
          venueMode: nextMode,
          stereoWidth: sp ? sp.stereoWidth : alt ? alt.stereoWidth : env.stereoWidth,
          monoSum: sp ? sp.monoSum : env.monoSum,
          airPreservation: env.defaultAirPreservation
        }
      };
    });
  }, []);

  const handleSetSpeakerTrim = useCallback((trimKey: string, trimDb: number) => {
    setActiveSnapshotIdx(null);
    const clamped = Math.round(Math.max(-3, Math.min(3, trimDb)) * 10) / 10;
    setState((prev) => {
      const nextTrims = { ...(prev.room.speakerTrims || {}) };
      if (Math.abs(clamped) < 0.05) {
        delete nextTrims[trimKey];
      } else {
        nextTrims[trimKey] = clamped;
      }
      return {
        ...prev,
        room: {
          ...prev.room,
          speakerTrims: nextTrims
        }
      };
    });
  }, []);

  const handleSetStudioBRIR = useCallback((brir: CustomHRIR | null) => {
    setActiveSnapshotIdx(null);
    setState((prev) => ({
      ...prev,
      studioBRIR: brir,
      room: {
        ...prev.room,
        enabled: brir ? true : prev.room.enabled,
        useStudioBRIR: Boolean(brir)
      }
    }));
  }, []);

  const handleUpdateRoom = useCallback((patch: Partial<DSPState['room']>) => {
    setActiveSnapshotIdx(null);
    setState((prev) => ({ ...prev, room: { ...prev.room, ...patch } }));
  }, []);

  const handleUpdateProtection = useCallback((patch: Partial<DSPState['protection']>) => {
    setActiveSnapshotIdx(null);
    setState((prev) => ({ ...prev, protection: { ...prev.protection, ...patch } }));
  }, []);

  const handleUpdateHRTF = useCallback((patch: Partial<DSPState['hrtf']>) => {
    setActiveSnapshotIdx(null);
    recordUndoSnapshot(stateRef.current, 250);
    setState((prev) => ({ ...prev, hrtf: { ...prev.hrtf, ...patch } }));
  }, [recordUndoSnapshot]);

  const handleUndo = useCallback(() => {
    const restored = undoStackRef.current.undo(extractEditableSnapshot(stateRef.current));
    if (!restored) return;
    setActiveSnapshotIdx(null);
    setState((prev) => applyEditableSnapshot(prev, restored));
  }, []);

  const handleRedo = useCallback(() => {
    const restored = undoStackRef.current.redo(extractEditableSnapshot(stateRef.current));
    if (!restored) return;
    setActiveSnapshotIdx(null);
    setState((prev) => applyEditableSnapshot(prev, restored));
  }, []);

  const handleQuickSwitchTarget = useCallback((target: QuickSwitchTarget) => {
    handleSelectFavorite({
      id: target.id,
      environmentId: target.envId,
      studioSpeakerId: target.speakerId,
      venueMode: target.venueMode
    });
  }, [handleSelectFavorite]);

  const handleToggleMiniBar = useCallback(() => {
    setMiniBarActive((prev) => {
      const next = !prev;
      setMiniBarMode(next).catch(() => {});
      return next;
    });
  }, []);

  const handleRoomPillClick = useCallback(() => {
    if (activeTab === 'room') {
      setQuickSwitcherOpen(true);
    } else {
      setActiveTab('room');
    }
  }, [activeTab]);

  const handleCycleSpeakers = useCallback((dir: -1 | 1) => {
    const curState = stateRef.current;
    const env = ENVIRONMENTS.find((e) => e.id === curState.room.environmentId);
    if (!env) return;
    const groups = STAGE_CONFIGS[env.id]?.groups || [];
    if (groups.length < 2) return;
    const isStudio = env.category === 'studios';
    const curIdx = isStudio
      ? groups.findIndex((g) => g.speakerId === curState.room.studioSpeakerId)
      : groups.findIndex((g) => g.venueMode === curState.room.venueMode);
    const nextGroup = groups[(Math.max(0, curIdx) + dir + groups.length) % groups.length];
    if (isStudio && nextGroup.speakerId) {
      const sp = STUDIO_SPEAKERS.find((s) => s.id === nextGroup.speakerId);
      if (sp) handleSelectSpeaker(sp);
    } else if (nextGroup.venueMode) {
      handleSelectVenueMode(nextGroup.venueMode);
    }
  }, [handleSelectSpeaker, handleSelectVenueMode]);

  const handleSetCustomHRIR = useCallback((hrir: CustomHRIR | null) => {
    setState((prev) => ({
      ...prev,
      customHRIR: hrir,
      hrtf: { ...prev.hrtf, useCustomIR: Boolean(hrir) }
    }));
  }, []);

  const handleUpdateMultichannel = useCallback((patch: Partial<DSPState['multichannel']>) => {
    setActiveSnapshotIdx(null);
    setState((prev) => ({ ...prev, multichannel: { ...prev.multichannel, ...patch } }));
  }, []);

  const handleStoreSnapshot = useCallback(
    (idx: number) => {
      setSnapshots((prev) =>
        prev.map((s, i) => (i === idx ? { ...s, populated: true, state: cloneState(state) } : s))
      );
      setActiveSnapshotIdx(idx);
    },
    [state]
  );

  const handleRecallSnapshot = useCallback(
    (idx: number) => {
      const target = snapshots[idx];
      if (!target?.state) return;
      setState(normalizePersistedState(cloneState(target.state)));
      setActiveSnapshotIdx(idx);
    },
    [snapshots]
  );

  const handleToggleBypass = useCallback(() => {
    setState((prev) => ({
      ...prev,
      protection: { ...prev.protection, bypassed: !prev.protection.bypassed }
    }));
  }, []);

  const handleToggleThru = useCallback(async () => {
    setAudioError(null);
    if (!thruEnabled) {
      preThruRef.current = {
        outputDeviceId: selectedOutputDeviceId,
        bypassed: stateRef.current.protection.bypassed
      };
      setThruEnabled(true);
      setState((prev) => ({
        ...prev,
        protection: { ...prev.protection, bypassed: true }
      }));
      try {
        await audioEngine.setOutputDevice(thruOutputDeviceId);
        setSelectedOutputDeviceId(thruOutputDeviceId);
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Could not switch to Thru output.');
      }
    } else {
      const saved = preThruRef.current;
      preThruRef.current = null;
      setThruEnabled(false);
      const restoreOut = saved ? saved.outputDeviceId : '';
      setState((prev) => ({
        ...prev,
        protection: { ...prev.protection, bypassed: saved ? saved.bypassed : false }
      }));
      try {
        await audioEngine.setOutputDevice(restoreOut);
        setSelectedOutputDeviceId(restoreOut);
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Could not restore output device.');
      }
    }
  }, [thruEnabled, selectedOutputDeviceId, thruOutputDeviceId]);

  const handleSetThruOutputDevice = useCallback((deviceId: string) => {
    setThruOutputDeviceId(deviceId);
    if (thruEnabled) {
      audioEngine.setOutputDevice(deviceId).catch(() => {});
      setSelectedOutputDeviceId(deviceId);
    }
  }, [thruEnabled]);

  const handleUpdateMonitor = useCallback((patch: Partial<MonitorControllerSettings>) => {
    setState((prev) => {
      const next: MonitorControllerSettings = { ...prev.monitor, ...patch };
      // Enforce mutual exclusivity between MONO, 1-SPK, SIDE, and L/R Solo routing modes
      if (patch.mono === true) {
        next.singleCenterSpeaker = false;
        next.sideOnly = false;
        next.soloChannel = 'none';
      } else if (patch.singleCenterSpeaker === true) {
        next.mono = false;
        next.sideOnly = false;
        next.soloChannel = 'none';
      } else if (patch.sideOnly === true) {
        next.mono = false;
        next.singleCenterSpeaker = false;
        next.soloChannel = 'none';
      } else if (patch.soloChannel && patch.soloChannel !== 'none') {
        next.mono = false;
        next.singleCenterSpeaker = false;
        next.sideOnly = false;
      }
      return { ...prev, monitor: next };
    });
  }, []);

  const handleResetMonitor = useCallback(() => {
    setState((prev) => ({
      ...prev,
      monitor: {
        mono: false,
        singleCenterSpeaker: false,
        dim: false,
        sideOnly: false,
        soloChannel: 'none',
        swapLR: false,
        polarityInvert: false,
        bandSolo: 'off'
      }
    }));
  }, []);

  const handleTogglePlay = async () => {
    setAudioError(null);
    if (isPlaying) {
      audioEngine.stopSource();
      setIsPlaying(false);
      return;
    }
    try {
      await audioEngine.startSource(sourceMode, selectedDeviceId || undefined);
      audioEngine.setVolume(volume);
      audioEngine.applyState(stateRef.current);
      setIsPlaying(true);
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : 'Unable to start audio engine.');
      setIsPlaying(false);
    }
  };

  const handleSelectSource = async (mode: AudioSourceMode) => {
    setAudioError(null);
    setSourceMode(mode);
    // Live sources auto-connect immediately — no manual Play click required
    if (isPlaying || isLiveSource(mode)) {
      try {
        await audioEngine.setOutputDevice(selectedOutputDeviceId);
        await audioEngine.startSource(mode, selectedDeviceId || undefined);
        audioEngine.setVolume(volume);
        audioEngine.applyState(stateRef.current);
        setIsPlaying(true);
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Failed to switch audio source.');
        setIsPlaying(false);
      }
    }
  };

  const handleLoadAudioFile = async (file: File) => {
    setAudioError(null);
    try {
      const meta = await audioEngine.loadAudioFile(file);
      setLoadedFileName(meta.name);
      setLoadedFileChannels(meta.channels);
      setSourceMode('file');
      await audioEngine.startSource('file');
      audioEngine.applyState(stateRef.current);
      setIsPlaying(true);
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : 'Unsupported audio file.');
    }
  };

  const handleSelectDevice = async (deviceId: string) => {
    setAudioError(null);
    setSelectedDeviceId(deviceId);
    if (sourceMode === 'live-input') {
      // Automatically connect/switch live input immediately — no Play click needed
      try {
        await audioEngine.setOutputDevice(selectedOutputDeviceId);
        await audioEngine.startSource('live-input', deviceId || undefined);
        audioEngine.setVolume(volume);
        audioEngine.applyState(stateRef.current);
        setIsPlaying(true);
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Could not open audio input device.');
        setIsPlaying(false);
      }
    }
  };

  const handleSelectOutputDevice = async (deviceId: string) => {
    setAudioError(null);
    setSelectedOutputDeviceId(deviceId);
    try {
      await audioEngine.setOutputDevice(deviceId);
      if (!isPlaying && isLiveSource(sourceMode)) {
        await audioEngine.startSource(sourceMode, selectedDeviceId || undefined);
        audioEngine.setVolume(volume);
        audioEngine.applyState(stateRef.current);
        setIsPlaying(true);
      }
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : 'Could not switch output device.');
    }
  };

  const handleToggleLoopbackMute = async (mute: boolean) => {
    setLoopbackMuteDefault(mute);
    await setLoopbackMute(mute);
    if (isPlaying && sourceMode === 'system-loopback') {
      try {
        await audioEngine.startSource('system-loopback');
        audioEngine.applyState(stateRef.current);
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Failed to restart Windows loopback.');
        setIsPlaying(false);
      }
    }
  };

  const handleVolumeChange = (vol: number) => {
    setVolume(vol);
    audioEngine.setVolume(vol);
  };

  // Global DAW-style keyboard shortcuts (disabled when typing inside form controls)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'k') {
        e.preventDefault();
        setQuickSwitcherOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape' && quickSwitcherOpen) {
        setQuickSwitcherOpen(false);
        return;
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isTyping =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);
      if (isTyping) return;

      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (key === 'b') {
        e.preventDefault();
        handleToggleBypass();
      } else if (key === 'm') {
        e.preventDefault();
        handleUpdateMonitor({ mono: !stateRef.current.monitor.mono });
      } else if (key === 's') {
        e.preventDefault();
        handleUpdateMonitor({ sideOnly: !stateRef.current.monitor.sideOnly });
      } else if (key === 'd') {
        e.preventDefault();
        handleUpdateMonitor({ dim: !stateRef.current.monitor.dim });
      } else if (key === '1' || key === '2' || key === '3' || key === '4') {
        e.preventDefault();
        const idx = parseInt(key, 10) - 1;
        if (e.shiftKey || !snapshots[idx]?.populated) handleStoreSnapshot(idx);
        else handleRecallSnapshot(idx);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleCycleSpeakers(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleCycleSpeakers(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    quickSwitcherOpen,
    snapshots,
    handleToggleBypass,
    handleUpdateMonitor,
    handleRecallSnapshot,
    handleStoreSnapshot,
    handleCycleSpeakers,
    handleUndo,
    handleRedo
  ]);

  if (miniBarActive) {
    return (
      <>
        <MiniBarView
          state={state}
          currentEnv={currentEnv}
          studioSpeakers={STUDIO_SPEAKERS}
          snapshots={snapshots}
          activeSnapshotIdx={activeSnapshotIdx}
          onOpenQuickSwitcher={() => setQuickSwitcherOpen(true)}
          onSelectSpeaker={handleSelectSpeaker}
          onSelectVenueMode={handleSelectVenueMode}
          onRecallSnapshot={handleRecallSnapshot}
          onStoreSnapshot={handleStoreSnapshot}
          onUpdateMonitor={handleUpdateMonitor}
          onToggleBypass={handleToggleBypass}
          onExitMiniBar={handleToggleMiniBar}
        />
        <QuickSwitcherModal
          open={quickSwitcherOpen}
          activeEnvId={state.room.environmentId}
          activeSpeakerId={state.room.studioSpeakerId}
          activeVenueMode={state.room.venueMode}
          onClose={() => setQuickSwitcherOpen(false)}
          onSelect={handleQuickSwitchTarget}
        />
      </>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-studio-950 text-studio-100 overflow-hidden">
      <TopBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        state={state}
        currentHeadphone={currentHeadphone}
        currentEnv={currentEnv}
        snapshots={snapshots}
        activeSnapshotIdx={activeSnapshotIdx}
        onRecallSnapshot={handleRecallSnapshot}
        onStoreSnapshot={handleStoreSnapshot}
        onToggleBypass={handleToggleBypass}
        onUpdateMonitor={handleUpdateMonitor}
        onResetMonitor={handleResetMonitor}
        onOpenHeadphonePicker={handleOpenPicker}
        onOpenQuickSwitcher={() => setQuickSwitcherOpen(true)}
        onToggleMiniBar={handleToggleMiniBar}
        onRoomPillClick={handleRoomPillClick}
      />

      <QuickSwitcherModal
        open={quickSwitcherOpen}
        activeEnvId={state.room.environmentId}
        activeSpeakerId={state.room.studioSpeakerId}
        activeVenueMode={state.room.venueMode}
        onClose={() => setQuickSwitcherOpen(false)}
        onSelect={handleQuickSwitchTarget}
      />

      <HeadphonePickerDrawer
        open={pickerOpen}
        onClose={handleClosePicker}
        selectedId={state.selectedHeadphoneId}
        catalog={HEADPHONES_CATALOG}
        customProfiles={state.customProfiles}
        onSelect={handleSelectHeadphone}
        onImportFile={handleDrawerImportFile}
        onOpenPaste={handleDrawerOpenPaste}
      />

      {audioError && (
        <div className="bg-rose-500/15 border-b border-rose-500/40 text-rose-200 text-xs px-4 py-1.5 flex items-center justify-between">
          <span>Audio Error: {audioError}</span>
          <button onClick={() => setAudioError(null)} className="underline text-rose-300">
            Dismiss
          </button>
        </div>
      )}

      {feedbackStatus.risk && (
        <div className="bg-amber-500/15 border-b border-amber-500/40 text-amber-200 text-xs px-4 py-1.5 flex items-center justify-between gap-2">
          <span>
            <b>Feedback loop warning:</b> <b>Win Audio (Loopback)</b> is routing back into{' '}
            <b>{feedbackStatus.defaultDeviceName}</b> (the same device Windows plays to). Pick a
            different physical output in <b>Out:</b> or enable <i>loopbackWithMute</i> via <b>?</b>.
          </span>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-hidden">
        {activeTab === 'calibration' && (
          <CalibrationEQView
            state={state}
            catalog={HEADPHONES_CATALOG}
            onSelectHeadphone={handleSelectHeadphone}
            onImportProfile={handleImportProfile}
            onUpdateBands={handleUpdateBands}
            onUpdateState={handleUpdateState}
            onOpenHeadphonePicker={handleOpenPicker}
            pasteModalOpen={pasteModalOpen}
            onClosePasteModal={handleClosePasteModal}
            importTrigger={importTrigger}
          />
        )}
        {activeTab === 'room' && (
          <MonitorRoomView
            state={state}
            environments={ENVIRONMENTS}
            studioSpeakers={STUDIO_SPEAKERS}
            onSelectEnvironment={handleSelectEnvironment}
            onSelectSpeaker={handleSelectSpeaker}
            onSelectVenueMode={handleSelectVenueMode}
            onSelectFavorite={handleSelectFavorite}
            onSetSpeakerTrim={handleSetSpeakerTrim}
            onUpdateRoom={handleUpdateRoom}
            onUpdateProtection={handleUpdateProtection}
            onSetStudioBRIR={handleSetStudioBRIR}
          />
        )}
        {activeTab === 'hrtf' && (
          <Suspense fallback={<TabLoadingFallback />}>
            <HRTFCalibrationView
              state={state}
              onUpdateHRTF={handleUpdateHRTF}
              onSetCustomHRIR={handleSetCustomHRIR}
            />
          </Suspense>
        )}
        {activeTab === 'multichannel' && (
          <Suspense fallback={<TabLoadingFallback />}>
            <MultichannelView
              state={state}
              layouts={SPEAKER_LAYOUTS}
              onUpdateMultichannel={handleUpdateMultichannel}
            />
          </Suspense>
        )}
      </div>

      <TransportMeterBar
        sourceMode={sourceMode}
        isPlaying={isPlaying}
        volume={volume}
        loadedFileName={loadedFileName}
        loadedFileChannels={loadedFileChannels}
        selectedDeviceId={selectedDeviceId}
        selectedOutputDeviceId={selectedOutputDeviceId}
        thruEnabled={thruEnabled}
        thruOutputDeviceId={thruOutputDeviceId}
        loopbackMuteDefault={loopbackMuteDefault}
        onSelectSource={handleSelectSource}
        onTogglePlay={handleTogglePlay}
        onVolumeChange={handleVolumeChange}
        onLoadAudioFile={handleLoadAudioFile}
        onSelectDevice={handleSelectDevice}
        onSelectOutputDevice={handleSelectOutputDevice}
        onToggleThru={handleToggleThru}
        onSetThruOutputDevice={handleSetThruOutputDevice}
        onToggleLoopbackMute={handleToggleLoopbackMute}
        onFeedbackStatusChange={setFeedbackStatus}
      />
    </div>
  );
};

export default App;
