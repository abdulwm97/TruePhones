import environmentsJson from '@shared/environments.json';
import studioSpeakersJson from '@shared/studio-speakers.json';
import speakerLayoutsJson from '@shared/speaker-layouts.json';
import type {
  AudioSourceMode,
  CustomHRIR,
  DSPState,
  EQBand,
  EnvironmentPreset,
  MeterSnapshot,
  SpeakerLayout,
  SpeakerLayoutId,
  StudioSpeakerProfile
} from '../types/audio';
import {
  buildCalibrationChainBands,
  buildTargetTrimBands,
  getEffectiveBandDepth,
  MAX_CAL_BANDS,
  resolveEffectiveTargetCurve
} from './biquad';
import { computeSpeakerHRTF } from './hrtfModel';
import { computeAutoHeadroomDb } from './loudness';
import { DEFAULT_METERS, getCrossfeedGeometryScale } from '../utils/defaults';
import { STAGE_CONFIGS } from '../data/stageConfig';

const ENVIRONMENTS = environmentsJson as EnvironmentPreset[];
const STUDIO_SPEAKERS = studioSpeakersJson as StudioSpeakerProfile[];
const SPEAKER_LAYOUTS = speakerLayoutsJson as Record<SpeakerLayoutId, SpeakerLayout>;

export type MeterListener = (meters: MeterSnapshot) => void;

export class TruePhonesAudioEngine {
  private ctx: AudioContext | null = null;
  private worklet: AudioWorkletNode | null = null;
  private preAnalyser: AnalyserNode | null = null;
  private postAnalyser: AnalyserNode | null = null;
  private masterGain: GainNode | null = null;
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private fallbackAudioEl: HTMLAudioElement | null = null;
  private outputDeviceId = '';

  private activeSourceNode: AudioNode | null = null;
  private activeBufferSource: AudioBufferSourceNode | null = null;
  private activeMediaStream: MediaStream | null = null;
  private activeFileBuffer: AudioBuffer | null = null;
  private isPlaying = false;
  private sourceMode: AudioSourceMode = 'pink-noise';
  private volume = 0.85;
  private meterListeners = new Set<MeterListener>();
  private disconnectListener: ((reason: string) => void) | null = null;
  private activeTrackEndedCleanup: (() => void) | null = null;
  private latestMeters: MeterSnapshot = { ...DEFAULT_METERS };
  private latestState: DSPState | null = null;
  private latestHRIR: { hrir: CustomHRIR | null; enabled: boolean } | null = null;
  private latestStudioBRIR: { brir: CustomHRIR | null; enabled: boolean } | null = null;
  private initPromise: Promise<void> | null = null;

  // Ping state for perceptual compass test
  private pingOverrideGain: GainNode | null = null;

  private async resetContext(): Promise<void> {
    const oldCtx = this.ctx;
    const oldWorklet = this.worklet;
    const oldPre = this.preAnalyser;
    const oldPost = this.postAnalyser;
    const oldMaster = this.masterGain;
    const oldPing = this.pingOverrideGain;
    const oldStreamDest = this.streamDest;

    this.ctx = null;
    this.worklet = null;
    this.preAnalyser = null;
    this.postAnalyser = null;
    this.masterGain = null;
    this.streamDest = null;
    this.pingOverrideGain = null;
    this.initPromise = null;

    if (oldWorklet) {
      oldWorklet.port.onmessage = null;
      try { oldWorklet.disconnect(); } catch { /* ignore */ }
    }
    if (oldPre) {
      try { oldPre.disconnect(); } catch { /* ignore */ }
    }
    if (oldPost) {
      try { oldPost.disconnect(); } catch { /* ignore */ }
    }
    if (oldMaster) {
      try { oldMaster.disconnect(); } catch { /* ignore */ }
    }
    if (oldPing) {
      try { oldPing.disconnect(); } catch { /* ignore */ }
    }
    if (oldStreamDest) {
      try { oldStreamDest.disconnect(); } catch { /* ignore */ }
    }
    if (this.fallbackAudioEl) {
      this.fallbackAudioEl.pause();
      this.fallbackAudioEl.srcObject = null;
      this.fallbackAudioEl = null;
    }
    if (oldCtx) {
      await oldCtx.close().catch(() => {});
    }
  }

  public async dispose(): Promise<void> {
    this.stopSource();
    this.meterListeners.clear();
    this.disconnectListener = null;
    await this.resetContext();
  }

  public async ensureInitialized(targetSampleRate?: number): Promise<void> {
    const desiredRate =
      typeof targetSampleRate === 'number' &&
      Number.isFinite(targetSampleRate) &&
      targetSampleRate >= 8000 &&
      targetSampleRate <= 192000
        ? Math.round(targetSampleRate)
        : undefined;

    if (this.ctx && this.worklet) {
      if (desiredRate && Math.round(this.ctx.sampleRate) !== desiredRate) {
        if (import.meta.env?.DEV) {
          console.info(
            `[TruePhones] Recreating AudioContext to match captured track sample rate: ${this.ctx.sampleRate} Hz -> ${desiredRate} Hz`
          );
        }
        await this.resetContext();
      } else {
        if (this.ctx.state === 'suspended') {
          await this.ctx.resume();
        }
        return;
      }
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      let ctx: AudioContext;
      if (desiredRate) {
        try {
          ctx = new AudioContext({ latencyHint: 'playback', sampleRate: desiredRate });
        } catch (err) {
          console.warn(
            `[TruePhones] AudioContext rejected sampleRate=${desiredRate} Hz, falling back to system default:`,
            err
          );
          ctx = new AudioContext({ latencyHint: 'playback' });
        }
      } else {
        ctx = new AudioContext({ latencyHint: 'playback' });
      }
      await ctx.audioWorklet.addModule('./worklets/truephones-processor.js');

      const worklet = new AudioWorkletNode(ctx, 'truephones-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCountMode: 'max'
      });

      const preAnalyser = ctx.createAnalyser();
      preAnalyser.fftSize = 2048;
      preAnalyser.smoothingTimeConstant = 0.82;

      const postAnalyser = ctx.createAnalyser();
      postAnalyser.fftSize = 2048;
      postAnalyser.smoothingTimeConstant = 0.82;

      const masterGain = ctx.createGain();
      masterGain.gain.value = this.volume;

      preAnalyser.connect(worklet);
      worklet.connect(postAnalyser);
      postAnalyser.connect(masterGain);
      masterGain.connect(ctx.destination);

      worklet.port.onmessage = (event) => {
        if (event.data?.type === 'meters') {
          const convSec = (event.data.payload.convolutionLatencySamples || 0) / ctx.sampleRate;
          const latencyMs =
            ((ctx.baseLatency || 0) + (ctx.outputLatency || 0) + 0.002 + convSec) * 1000;
          const snap: MeterSnapshot = {
            ...event.data.payload,
            latencyMs: Math.round(latencyMs * 10) / 10
          };
          this.latestMeters = snap;
          for (const listener of this.meterListeners) {
            listener(snap);
          }
        }
      };

      this.ctx = ctx;
      this.worklet = worklet;
      this.preAnalyser = preAnalyser;
      this.postAnalyser = postAnalyser;
      this.masterGain = masterGain;

      if (import.meta.env?.DEV) {
        console.info(
          `[TruePhones] AudioContext initialized at ${ctx.sampleRate} Hz (requested: ${desiredRate ?? 'system default'})`
        );
      }

      if (this.outputDeviceId) {
        await this.applySinkId(this.outputDeviceId);
      }

      if (this.latestState) {
        this.applyState(this.latestState);
      }
      if (this.latestHRIR) {
        this.setCustomHRIR(this.latestHRIR.hrir, this.latestHRIR.enabled);
      }
      if (this.latestStudioBRIR) {
        this.setStudioBRIR(this.latestStudioBRIR.brir, this.latestStudioBRIR.enabled);
      }
    })().catch((err) => {
      // Never cache a rejected init promise
      this.initPromise = null;
      throw err;
    });

    return this.initPromise;
  }

  public subscribeMeters(listener: MeterListener): () => void {
    this.meterListeners.add(listener);
    listener(this.latestMeters);
    return () => {
      this.meterListeners.delete(listener);
    };
  }

  public getLatestMeters(): MeterSnapshot {
    return this.latestMeters;
  }

  public setDisconnectListener(listener: ((reason: string) => void) | null): void {
    this.disconnectListener = listener;
  }

  public getAnalysers(): { pre: AnalyserNode | null; post: AnalyserNode | null } {
    return { pre: this.preAnalyser, post: this.postAnalyser };
  }

  public getSampleRate(): number {
    return this.ctx?.sampleRate || 48000;
  }

  public getPlaying(): boolean {
    return this.isPlaying;
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1.5, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  private async normalizeOutputDeviceId(deviceId: string): Promise<string> {
    // Web Audio spec: empty string "" targets system default; passing "default" or
    // "communications" throws NotFoundError on AudioContext.setSinkId() in Chromium/Electron.
    if (!deviceId || deviceId === 'default' || deviceId === 'communications') {
      return '';
    }
    if (!navigator.mediaDevices?.enumerateDevices) {
      return '';
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const exists = devices.some(
        (d) =>
          d.kind === 'audiooutput' &&
          d.deviceId === deviceId &&
          d.deviceId !== 'default' &&
          d.deviceId !== 'communications'
      );
      return exists ? deviceId : '';
    } catch {
      return '';
    }
  }

  public async setOutputDevice(deviceId: string): Promise<void> {
    const normalized =
      !deviceId || deviceId === 'default' || deviceId === 'communications' ? '' : deviceId;
    this.outputDeviceId = normalized;
    if (!this.ctx) return;
    await this.applySinkId(normalized);
  }

  private async applySinkId(deviceId: string): Promise<void> {
    const ctx = this.ctx;
    const masterGain = this.masterGain;
    if (!ctx || !masterGain) return;

    const targetId = await this.normalizeOutputDeviceId(deviceId);
    this.outputDeviceId = targetId;

    type SinkableCtx = AudioContext & { setSinkId?: (id: string) => Promise<void> };
    const sinkCtx = ctx as SinkableCtx;
    if (typeof sinkCtx.setSinkId === 'function') {
      if (this.fallbackAudioEl) {
        this.fallbackAudioEl.pause();
        this.fallbackAudioEl.srcObject = null;
        this.fallbackAudioEl = null;
      }
      if (this.streamDest) {
        masterGain.disconnect(this.streamDest);
        this.streamDest = null;
        masterGain.connect(ctx.destination);
      }
      try {
        await sinkCtx.setSinkId(targetId);
      } catch (err) {
        // Fall back safely to system default if selected device disappeared
        if (targetId !== '') {
          this.outputDeviceId = '';
          await sinkCtx.setSinkId('').catch(() => {});
        } else {
          throw err;
        }
      }
      return;
    }

    // Fallback for engines without AudioContext.setSinkId
    type SinkableAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (!this.streamDest) {
      masterGain.disconnect(ctx.destination);
      this.streamDest = ctx.createMediaStreamDestination();
      masterGain.connect(this.streamDest);
      const el = new Audio() as SinkableAudio;
      el.srcObject = this.streamDest.stream;
      el.autoplay = true;
      this.fallbackAudioEl = el;
    }
    const audioEl = this.fallbackAudioEl as SinkableAudio;
    if (typeof audioEl.setSinkId === 'function') {
      await audioEl.setSinkId(targetId);
    }
    await audioEl.play().catch(() => {});
  }

  public applyState(state: DSPState): void {
    this.latestState = state;
    if (!this.worklet) return;

    const env =
      ENVIRONMENTS.find((e) => e.id === state.room.environmentId) || ENVIRONMENTS[0];
    const isStudio = env.category === 'studios';
    const speaker = isStudio
      ? STUDIO_SPEAKERS.find((s) => s.id === state.room.studioSpeakerId) || STUDIO_SPEAKERS[0]
      : null;
    const alt = !isStudio && state.room.venueMode === 'secondary' ? env.altMode : null;
    const combinedMakeupDb = speaker
      ? (env.makeupGainDb ?? 0) + (speaker.makeupGainDb ?? 0)
      : alt
        ? (alt.makeupGainDb ?? 0)
        : (env.makeupGainDb ?? 0);
    const effectiveEnv: EnvironmentPreset = speaker
      ? {
          ...env,
          lowCutHz: speaker.lowCutHz,
          highCutHz: speaker.highCutHz,
          colorationBands: [...env.colorationBands, ...speaker.colorationBands].slice(0, 8),
          microDriverDrive: 0,
          monoLowHz: 0,
          makeupGainDb: combinedMakeupDb
        }
      : alt
        ? {
            ...env,
            lowCutHz: alt.lowCutHz,
            highCutHz: alt.highCutHz,
            rt60Sec: alt.rt60Sec,
            lowRt60Sec: alt.lowRt60Sec ?? alt.rt60Sec,
            earlyReflectionGain: alt.earlyReflectionGain,
            lateReverbGain: alt.lateReverbGain,
            dampingHz: alt.dampingHz,
            microDriverDrive: alt.microDriverDrive,
            monoLowHz: alt.monoLowHz ?? 0,
            colorationBands: alt.colorationBands.slice(0, 8),
            makeupGainDb: combinedMakeupDb
          }
        : {
            ...env,
            makeupGainDb: combinedMakeupDb
          };
    const crossfeedGeometryScale = getCrossfeedGeometryScale(
      env.id,
      state.room.studioSpeakerId,
      state.room.venueMode
    );
    const stageCfg = STAGE_CONFIGS[env.id];
    const activeGroup = isStudio
      ? stageCfg?.groups.find((g) => g.speakerId === state.room.studioSpeakerId)
      : stageCfg?.groups.find((g) => g.venueMode === state.room.venueMode);
    const activeGroupId =
      activeGroup?.id || (isStudio ? state.room.studioSpeakerId : state.room.venueMode);
    const trimKey = `${env.id}:${activeGroupId}`;
    const rawSpeakerTrim = state.room.speakerTrims?.[trimKey] ?? 0;
    const speakerTrimDb = Math.max(-3, Math.min(3, Number.isFinite(rawSpeakerTrim) ? rawSpeakerTrim : 0));
    const rawTilt = state.room.outputTiltDb ?? 0;
    const outputTiltDb = Math.max(-3, Math.min(3, Number.isFinite(rawTilt) ? rawTilt : 0));
    const roomTone = Math.max(
      0,
      Math.min(1, Number.isFinite(state.room.roomTone) ? state.room.roomTone : 1)
    );
    const detailDepth = Math.max(
      0,
      Math.min(1, Number.isFinite(state.detailDepth) ? state.detailDepth : 1)
    );
    const effectiveRoom = {
      ...state.room,
      crossfeedGeometryScale,
      speakerTrimDb,
      outputTiltDb,
      roomTone,
      ...(speaker && speaker.monoSum
        ? { monoSum: true, stereoWidth: 0 }
        : alt
          ? { stereoWidth: alt.stereoWidth }
          : {})
    };
    const layout = SPEAKER_LAYOUTS[state.multichannel.layoutId] || SPEAKER_LAYOUTS['2.0'];
    const sr = this.getSampleRate();

    const brirForceDfActive =
      state.room.enabled &&
      state.room.useStudioBRIR &&
      Boolean(state.studioBRIR) &&
      Boolean(state.room.brirForceDiffuseField);
    const effectiveTarget = resolveEffectiveTargetCurve(
      state.targetCurve,
      brirForceDfActive
    );
    const targetBands = buildTargetTrimBands(effectiveTarget, state.correctionDepth);
    const unitBands: EQBand[] = [];
    if (Math.abs(state.unitTrim.bassDb) > 0.05) {
      unitBands.push({
        id: 'ut-bass',
        enabled: true,
        type: 'lowshelf',
        freq: 115,
        gainDb: state.unitTrim.bassDb,
        q: 0.71
      });
    }
    if (Math.abs(state.unitTrim.midDb) > 0.05) {
      unitBands.push({
        id: 'ut-mid',
        enabled: true,
        type: 'peaking',
        freq: 1100,
        gainDb: state.unitTrim.midDb,
        q: 0.9
      });
    }
    if (Math.abs(state.unitTrim.trebleDb) > 0.05) {
      unitBands.push({
        id: 'ut-treble',
        enabled: true,
        type: 'highshelf',
        freq: 5200,
        gainDb: state.unitTrim.trebleDb,
        q: 0.71
      });
    }

    const calBands = buildCalibrationChainBands(
      state.activeBands,
      state.correctionDepth,
      state.targetCurve,
      state.unitTrim,
      brirForceDfActive
    );

    const anySolo = layout.speakers.some(
      (s) => state.multichannel.speakerOverrides[s.id]?.solo
    );

    const hasCustom20Position =
      layout.id === '2.0' &&
      layout.speakers.some((sp) => {
        const ov = state.multichannel.speakerOverrides[sp.id];
        return (
          ov &&
          (Math.abs(ov.azimuthDeg - sp.azimuthDeg) > 0.5 ||
            Math.abs(ov.distanceMeters - sp.distanceMeters) > 0.05)
        );
      });

    const speakers = layout.speakers.map((sp, idx) => {
      const ov = state.multichannel.speakerOverrides[sp.id];
      const az = ov?.azimuthDeg ?? sp.azimuthDeg;
      const dist = ov?.distanceMeters ?? sp.distanceMeters;
      const gainDb = ov?.gainDb ?? sp.defaultGainDb;
      const muted = ov?.muted ?? false;
      const solo = ov?.solo ?? false;
      const active = anySolo ? solo : !muted;
      // Clean direct stereo path for default 2.0 layout avoids double-crossfeed and ±4 dB pinna coloration
      if (layout.id === '2.0' && !hasCustom20Position) {
        return {
          active,
          channelIndex: sp.channelIndex,
          isLfe: sp.isLfe,
          userGain: Math.pow(10, gainDb / 20),
          leftDelayMs: 0,
          rightDelayMs: 0,
          leftGain: idx === 0 ? 1.0 : 0.0,
          rightGain: idx === 1 ? 1.0 : 0.0,
          leftShadowDb: 0,
          rightShadowDb: 0,
          shadowFreqHz: 2200,
          pinnaNotch1FreqHz: 7800,
          pinnaNotch1GainDb: 0,
          pinnaNotch2FreqHz: 11800,
          pinnaNotch2GainDb: 0,
          frontBackPresenceDb: 0,
          torsoDelayMs: 0.7,
          torsoGain: 0
        };
      }
      const hrtf = computeSpeakerHRTF(az, sp.elevationDeg, dist, state.hrtf);
      return {
        active,
        channelIndex: sp.channelIndex,
        isLfe: sp.isLfe,
        userGain: Math.pow(10, gainDb / 20),
        ...hrtf
      };
    });

    const headroomCalBands: EQBand[] = [
      ...state.activeBands
        .filter((b) => b.enabled)
        .map((b) => ({
          ...b,
          gainDb: b.gainDb * getEffectiveBandDepth(b, state.correctionDepth, detailDepth)
        })),
      ...targetBands,
      ...unitBands
    ].slice(0, MAX_CAL_BANDS);

    const headroomDb = state.protection.autoHeadroom
      ? computeAutoHeadroomDb(
          headroomCalBands,
          state.room.enabled
            ? effectiveEnv.colorationBands.map((b) => ({ ...b, gainDb: b.gainDb * roomTone }))
            : [],
          1.0,
          sr
        )
      : 0;

    this.worklet.port.postMessage({
      type: 'setConfig',
      payload: {
        calBands,
        detailDepth,
        room: effectiveRoom,
        env: effectiveEnv,
        speakers,
        multichannel: {
          upmixStereo: state.multichannel.upmixStereo,
          lfeGainDb: state.multichannel.lfeGainDb,
          lfeCrossoverHz: state.multichannel.lfeCrossoverHz
        },
        protection: {
          ...state.protection,
          headroomDb,
          balanceDb: Math.max(
            -2,
            Math.min(2, Number.isFinite(state.unitTrim.balanceDb) ? state.unitTrim.balanceDb : 0)
          )
        },
        monitor: state.monitor,
        useCustomIR: state.hrtf.useCustomIR
      }
    });
  }

  public setCustomHRIR(hrir: CustomHRIR | null, enabled: boolean): void {
    this.latestHRIR = { hrir, enabled };
    if (!this.worklet) return;
    this.worklet.port.postMessage({
      type: 'setCustomHRIR',
      payload: hrir
        ? {
            leftTaps: hrir.leftTaps,
            rightTaps: hrir.rightTaps,
            lrTaps: hrir.lrTaps,
            rlTaps: hrir.rlTaps,
            channels: hrir.channels,
            enabled
          }
        : { enabled: false }
    });
  }

  public setStudioBRIR(brir: CustomHRIR | null, enabled: boolean): void {
    this.latestStudioBRIR = { brir, enabled };
    if (!this.worklet) return;
    this.worklet.port.postMessage({
      type: 'setStudioBRIR',
      payload: brir
        ? {
            leftTaps: brir.leftTaps,
            rightTaps: brir.rightTaps,
            lrTaps: brir.lrTaps,
            rlTaps: brir.rlTaps,
            channels: brir.channels,
            enabled
          }
        : { enabled: false }
    });
  }

  public async pingSpeaker(speakerIndex: number, durationSec = 0.42): Promise<void> {
    await this.ensureInitialized();
    this.worklet?.port.postMessage({
      type: 'pingSpeaker',
      speakerIndex,
      durationSec
    });
  }

  /**
   * Plays a localized pink-noise burst from any arbitrary azimuth/elevation angle
   * (used by the interactive HRTF Perceptual Ear-Tuning Compass).
   */
  public async pingDirection(
    azimuthDeg: number,
    elevationDeg: number,
    hrtfConfig: DSPState['hrtf']
  ): Promise<void> {
    await this.ensureInitialized();
    if (!this.ctx || !this.worklet) return;

    const hrtf = computeSpeakerHRTF(azimuthDeg, elevationDeg, 1.9, hrtfConfig);
    const now = this.ctx.currentTime;
    const dur = 0.48;

    // Generate short pink noise burst
    const bufLen = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < bufLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.08;
      b6 = white * 0.115926;
      const env = Math.sin((i / bufLen) * Math.PI);
      data[i] = pink * env;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const merger = this.ctx.createChannelMerger(2);
    const dL = this.ctx.createDelay(0.02);
    const dR = this.ctx.createDelay(0.02);
    dL.delayTime.value = Math.max(0, hrtf.leftDelayMs / 1000);
    dR.delayTime.value = Math.max(0, hrtf.rightDelayMs / 1000);

    const gL = this.ctx.createGain();
    const gR = this.ctx.createGain();
    gL.gain.value = hrtf.leftGain * 0.65;
    gR.gain.value = hrtf.rightGain * 0.65;

    const shL = this.ctx.createBiquadFilter();
    shL.type = 'highshelf';
    shL.frequency.value = hrtf.shadowFreqHz;
    shL.gain.value = hrtf.leftShadowDb;

    const shR = this.ctx.createBiquadFilter();
    shR.type = 'highshelf';
    shR.frequency.value = hrtf.shadowFreqHz;
    shR.gain.value = hrtf.rightShadowDb;

    const p1 = this.ctx.createBiquadFilter();
    p1.type = 'peaking';
    p1.frequency.value = hrtf.pinnaNotch1FreqHz;
    p1.Q.value = 3.8;
    p1.gain.value = hrtf.pinnaNotch1GainDb;

    const p2 = this.ctx.createBiquadFilter();
    p2.type = 'peaking';
    p2.frequency.value = hrtf.pinnaNotch2FreqHz;
    p2.Q.value = 4.2;
    p2.gain.value = hrtf.pinnaNotch2GainDb;

    const fb = this.ctx.createBiquadFilter();
    fb.type = 'peaking';
    fb.frequency.value = 3200;
    fb.Q.value = 1.4;
    fb.gain.value = hrtf.frontBackPresenceDb;

    src.connect(p1);
    p1.connect(p2);
    p2.connect(fb);
    fb.connect(dL);
    fb.connect(dR);
    dL.connect(shL);
    dR.connect(shR);
    shL.connect(gL);
    shR.connect(gR);
    gL.connect(merger, 0, 0);
    gR.connect(merger, 0, 1);

    if (!this.pingOverrideGain) {
      this.pingOverrideGain = this.ctx.createGain();
      this.pingOverrideGain.gain.value = 1;
      this.pingOverrideGain.connect(this.masterGain!);
    }
    merger.connect(this.pingOverrideGain);
    src.start(now);
    src.onended = () => {
      for (const node of [src, p1, p2, fb, dL, dR, shL, shR, gL, gR, merger]) {
        try {
          node.disconnect();
        } catch {
          // already disconnected
        }
      }
    };
  }

  public stopSource(): void {
    if (this.activeTrackEndedCleanup) {
      this.activeTrackEndedCleanup();
      this.activeTrackEndedCleanup = null;
    }
    if (this.activeBufferSource) {
      try {
        this.activeBufferSource.stop();
      } catch {
        // already stopped
      }
      this.activeBufferSource.disconnect();
      this.activeBufferSource = null;
    }
    if (this.activeSourceNode) {
      this.activeSourceNode.disconnect();
      this.activeSourceNode = null;
    }
    if (this.activeMediaStream) {
      this.activeMediaStream.getTracks().forEach((t) => t.stop());
      this.activeMediaStream = null;
    }
    this.isPlaying = false;
  }

  public async loadAudioFile(file: File): Promise<{ name: string; channels: number; durationSec: number }> {
    await this.ensureInitialized();
    const buf = await file.arrayBuffer();
    const decoded = await this.ctx!.decodeAudioData(buf);
    this.activeFileBuffer = decoded;
    return {
      name: file.name,
      channels: decoded.numberOfChannels,
      durationSec: decoded.duration
    };
  }

  private buildRawStereoConstraints(deviceId?: string): MediaTrackConstraints {
    return {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
      latency: 0,
      googEchoCancellation: false,
      googAutoGainControl: false,
      googNoiseSuppression: false,
      googHighpassFilter: false,
      googTypingNoiseDetection: false
    } as MediaTrackConstraints;
  }

  private logTrackSettings(mode: AudioSourceMode, track: MediaStreamTrack): MediaTrackSettings {
    const s = track.getSettings() as MediaTrackSettings & { latency?: number };
    if (import.meta.env?.DEV) {
      console.info(`[TruePhones] ${mode} captured MediaStreamTrack.getSettings():`, {
        label: track.label,
        sampleRate: s.sampleRate,
        channelCount: s.channelCount,
        echoCancellation: s.echoCancellation,
        noiseSuppression: s.noiseSuppression,
        autoGainControl: s.autoGainControl,
        latency: s.latency,
        deviceId: s.deviceId
      });
    }
    return s;
  }

  public async startSource(mode: AudioSourceMode, deviceId?: string): Promise<void> {
    this.stopSource();
    this.sourceMode = mode;

    // For live sources, capture the stream FIRST so we can read its native sampleRate
    // and match AudioContext.sampleRate to avoid resampling / audio degradation.
    if (mode === 'system-loopback' || mode === 'live-input') {
      const stream =
        mode === 'system-loopback'
          ? await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: this.buildRawStereoConstraints()
            })
          : await navigator.mediaDevices.getUserMedia({
              audio: this.buildRawStereoConstraints(deviceId)
            });

      if (mode === 'system-loopback') {
        // Immediately drop video track so zero screen-capture overhead runs
        stream.getVideoTracks().forEach((track) => {
          track.stop();
          stream.removeTrack(track);
        });
      }

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error(
          mode === 'system-loopback'
            ? 'No Windows system audio track was captured. Use the Electron desktop app or select "Live Input / Cable" with VB-Cable / interface loopback.'
            : 'No audio track returned by the selected input device.'
        );
      }

      try {
        for (const t of audioTracks) {
          t.enabled = true;
          await t
            .applyConstraints({
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              channelCount: 2,
              latency: 0
            } as MediaTrackConstraints)
            .catch(() => {});
        }

        const settings = this.logTrackSettings(mode, audioTracks[0]);
        await this.ensureInitialized(settings.sampleRate);

        const ctx = this.ctx!;
        const dest = this.preAnalyser!;
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        const mediaSrc = ctx.createMediaStreamSource(stream);
        mediaSrc.connect(dest);
        const primaryTrack = audioTracks[0];
        const onEnded = () => {
          this.activeTrackEndedCleanup = null;
          this.stopSource();
          this.disconnectListener?.(
            'Live audio input was disconnected. Reconnect or pick another device.'
          );
        };
        primaryTrack.addEventListener('ended', onEnded);
        this.activeTrackEndedCleanup = () => {
          primaryTrack.removeEventListener('ended', onEnded);
        };
        this.activeMediaStream = stream;
        this.activeSourceNode = mediaSrc;
        this.isPlaying = true;
        return;
      } catch (err) {
        stream.getTracks().forEach((t) => t.stop());
        throw err;
      }
    }

    await this.ensureInitialized();
    const ctx = this.ctx!;
    const dest = this.preAnalyser!;

    if (mode === 'pink-noise') {
      const len = ctx.sampleRate * 4;
      const buf = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.969 * b2 + w * 0.153852;
          b3 = 0.8665 * b3 + w * 0.3104856;
          b4 = 0.55 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.016898;
          d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.045;
          b6 = w * 0.115926;
        }
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(dest);
      src.start();
      this.activeBufferSource = src;
      this.isPlaying = true;
      return;
    }

    if (mode === 'sine-sweep') {
      const len = ctx.sampleRate * 6;
      const buf = ctx.createBuffer(2, len, ctx.sampleRate);
      const l = buf.getChannelData(0);
      const r = buf.getChannelData(1);
      const f0 = 25;
      const f1 = 18000;
      const k = Math.pow(f1 / f0, 1 / 6);
      const lnK = Math.log(k);
      for (let i = 0; i < len; i++) {
        const t = i / ctx.sampleRate;
        const phase = (2 * Math.PI * f0 * (Math.pow(k, t) - 1)) / lnK;
        const val = Math.sin(phase) * 0.24;
        l[i] = val;
        r[i] = val;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(dest);
      src.start();
      this.activeBufferSource = src;
      this.isPlaying = true;
      return;
    }

    if (mode === 'file' && this.activeFileBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.activeFileBuffer;
      src.loop = true;
      src.connect(dest);
      src.start();
      this.activeBufferSource = src;
      this.isPlaying = true;
      return;
    }
  }

  public getSourceMode(): AudioSourceMode {
    return this.sourceMode;
  }
}

export const audioEngine = new TruePhonesAudioEngine();
