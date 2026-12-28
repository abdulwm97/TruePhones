import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import {
  buildCalibrationChainBands,
  buildTargetTrimBands,
  evaluateChainResponse,
  MAX_CAL_BANDS
} from '../dsp/biquad';
import { getCrossfeedGeometryScale, normalizePersistedState } from '../utils/defaults';
import { generateSyntheticStudioBRIR, parseWavBRIRAsync } from '../dsp/sofaParser';
import type { DSPState, EQBand, EnvironmentPreset, StudioSpeakerProfile, TargetCurveId } from '../types/audio';
import environmentsJson from '../../shared/environments.json';
import studioSpeakersJson from '../../shared/studio-speakers.json';

const require = createRequire(import.meta.url);
const SAMPLE_RATES = [44100, 48000, 96000] as const;

interface WorkletMeterPayload {
  inLufs: number;
  outLufs: number;
  inPeakDb: number;
  outPeakDb: number;
  outPeakLDb?: number;
  outPeakRDb?: number;
  phaseCorrelation?: number;
  gainReductionDb: number;
  loudnessDeltaDb: number;
  headroomDb: number;
  clipped: boolean;
  inputChannels: number;
  channelLevelsDb?: number[];
}

interface WorkletInstance {
  handleMessage: (msg: unknown) => void;
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
}

function createProductionProcessor(sr: number): {
  proc: WorkletInstance;
  meters: WorkletMeterPayload[];
} {
  const meters: WorkletMeterPayload[] = [];
  const g = globalThis as Record<string, unknown>;
  g.sampleRate = sr;
  g.AudioWorkletProcessor = class {
    port = {
      onmessage: null as ((e: unknown) => void) | null,
      postMessage: (msg: { type: string; payload: WorkletMeterPayload }) => {
        if (msg?.type === 'meters') meters.push(msg.payload);
      }
    };
  };
  g.registerProcessor = () => {};

  const workletPath = require.resolve('../../public/worklets/truephones-processor.js');
  delete require.cache[workletPath];
  const { TruePhonesProcessor } = require(workletPath) as {
    TruePhonesProcessor: new () => WorkletInstance;
  };
  return { proc: new TruePhonesProcessor(), meters };
}

function runSignal(
  proc: WorkletInstance,
  inL: Float32Array,
  inR: Float32Array,
  blockSize = 128
): { outL: Float32Array; outR: Float32Array } {
  const n = inL.length;
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let offset = 0; offset < n; offset += blockSize) {
    const len = Math.min(blockSize, n - offset);
    proc.process(
      [[inL.subarray(offset, offset + len), inR.subarray(offset, offset + len)]],
      [[outL.subarray(offset, offset + len), outR.subarray(offset, offset + len)]]
    );
  }
  return { outL, outR };
}

function dftMagDb(signal: Float32Array, freqHz: number, sr: number, startIdx = 0): number {
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * freqHz) / sr;
  for (let i = startIdx; i < signal.length; i++) {
    const angle = w * i;
    re += signal[i] * Math.cos(angle);
    im -= signal[i] * Math.sin(angle);
  }
  return 20 * Math.log10(Math.max(1e-12, Math.sqrt(re * re + im * im)));
}

function rmsDb(signal: Float32Array, startIdx = 0, endIdx = signal.length): number {
  let sum = 0;
  const count = Math.max(1, endIdx - startIdx);
  for (let i = startIdx; i < endIdx; i++) sum += signal[i] * signal[i];
  return 20 * Math.log10(Math.max(1e-12, Math.sqrt(sum / count)));
}

function makeDeterministicPinkNoise(length: number, seed = 42): Float32Array {
  const out = new Float32Array(length);
  let s = seed >>> 0;
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const w = s / 2147483648 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.04;
    b6 = w * 0.115926;
  }
  return out;
}

function makePrng(seed = 123456789) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('Layer 1: Signal-Level DSP QA (44.1 / 48 / 96 kHz)', () => {
  it('EQ + all 4 target curves + Unit-Variance trims match UI curve within ±0.1 dB', () => {
    const testFreqs = [50, 105, 500, 1000, 3000, 8000, 10000];
    const targets: TargetCurveId[] = ['harman-2018', 'soundguys', 'studio-flat', 'diffuse-field'];
    const baseBands: EQBand[] = [
      { id: 'eq1', enabled: true, type: 'lowshelf', freq: 105, gainDb: 4.5, q: 0.71 },
      { id: 'eq2', enabled: true, type: 'peaking', freq: 3158, gainDb: -1.8, q: 3.67 }
    ];
    const unitTrimBands: EQBand[] = [
      { id: 'ut-b', enabled: true, type: 'lowshelf', freq: 115, gainDb: 2.5, q: 0.71 },
      { id: 'ut-m', enabled: true, type: 'peaking', freq: 1100, gainDb: -1.8, q: 0.9 },
      { id: 'ut-t', enabled: true, type: 'highshelf', freq: 5200, gainDb: 1.5, q: 0.71 }
    ];

    for (const sr of SAMPLE_RATES) {
      const n = sr >= 96000 ? 32768 : 16384;
      const impL = new Float32Array(n);
      const impR = new Float32Array(n);
      impL[0] = 1.0;
      impR[0] = 1.0;

      for (const tid of targets) {
        const calBands = [...baseBands, ...buildTargetTrimBands(tid), ...unitTrimBands];
        const { proc } = createProductionProcessor(sr);
        proc.handleMessage({
          type: 'setConfig',
          payload: {
            calBands,
            room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0, stereoWidth: 1, monoSum: false },
            protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
          }
        });

        const { outL } = runSignal(proc, impL, impR);
        const expected = evaluateChainResponse(calBands, testFreqs, sr, 1.0).magDb;

        testFreqs.forEach((f, idx) => {
          const measured = dftMagDb(outL, f, sr);
          expect(Math.abs(measured - expected[idx])).toBeLessThanOrEqual(0.1);
        });
      }
    }
  });

  it('Phase-Safe crossfeed bleeds 200 Hz with ITD delay, keeps 5 kHz < -40 dB, and HF Air sums flat', () => {
    for (const sr of SAMPLE_RATES) {
      const expectedItd = Math.round(sr * 0.00028);

      const testTone = (freqHz: number) => {
        const { proc } = createProductionProcessor(sr);
        proc.handleMessage({
          type: 'setConfig',
          payload: {
            calBands: [],
            room: { enabled: false, crossfeedMode: 'phase-safe', crossfeedAmount: 0.85, stereoWidth: 1, monoSum: false },
            protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
          }
        });
        const n = sr >= 96000 ? 16384 : 8192;
        const inL = new Float32Array(n);
        const inR = new Float32Array(n);
        for (let i = 0; i < n; i++) inL[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * 0.5;
        return runSignal(proc, inL, inR);
      };

      const low = testTone(200);
      expect(rmsDb(low.outR, 2048) - rmsDb(low.outL, 2048)).toBeGreaterThan(-22);

      let bestLag = 0;
      let bestCorr = -Infinity;
      const maxLag = Math.round(sr * 0.0025);
      for (let lag = 1; lag <= maxLag; lag++) {
        let sum = 0;
        const start = Math.floor(low.outL.length * 0.45);
        const end = Math.floor(low.outL.length * 0.85);
        for (let i = start; i < end; i++) sum += low.outL[i - lag] * low.outR[i];
        if (sum > bestCorr) {
          bestCorr = sum;
          bestLag = lag;
        }
      }
      expect(bestLag).toBeGreaterThanOrEqual(expectedItd);

      const high = testTone(5000);
      expect(rmsDb(high.outR, 2048) - rmsDb(high.outL, 2048)).toBeLessThan(-40);

      // Verify Natural broadband crossfeed is also genuinely audible with room.enabled === false
      {
        const { proc: natProc } = createProductionProcessor(sr);
        natProc.handleMessage({
          type: 'setConfig',
          payload: {
            calBands: [],
            room: { enabled: false, crossfeedMode: 'natural', crossfeedAmount: 0.85, stereoWidth: 1, monoSum: false },
            protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
          }
        });
        const nNat = sr >= 96000 ? 8192 : 4096;
        const natL = new Float32Array(nNat);
        const natR = new Float32Array(nNat);
        for (let i = 0; i < nNat; i++) natL[i] = Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.5;
        const natOut = runSignal(natProc, natL, natR);
        expect(rmsDb(natOut.outR, 1024) - rmsDb(natOut.outL, 1024)).toBeGreaterThan(-15);
      }

      // Verify calibrated 5 crossfeed preset targets at 200 Hz (48 kHz, EQ-Only mode)
      if (sr === 48000) {
        const presets = [
          { name: 'Produce', amount: 0.33, targetDb: -14.0 },
          { name: 'Master', amount: 0.50, targetDb: -10.1 },
          { name: 'Mix Open', amount: 0.65, targetDb: -7.5 },
          { name: 'Mix Closed', amount: 0.79, targetDb: -5.5 },
          { name: 'Vintage', amount: 0.95, targetDb: -3.5 }
        ];
        const measuredLog: string[] = [];
        for (const p of presets) {
          const { proc: pProc } = createProductionProcessor(sr);
          pProc.handleMessage({
            type: 'setConfig',
            payload: {
              calBands: [],
              room: { enabled: false, crossfeedMode: 'phase-safe', crossfeedAmount: p.amount, stereoWidth: 1, monoSum: false },
              protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
            }
          });
          const nP = 8192;
          const pInL = new Float32Array(nP);
          const pInR = new Float32Array(nP);
          for (let i = 0; i < nP; i++) pInL[i] = Math.sin((2 * Math.PI * 200 * i) / sr) * 0.5;
          const pOut = runSignal(pProc, pInL, pInR);
          const bleedDb = rmsDb(pOut.outR, 2048) - rmsDb(pOut.outL, 2048);
          measuredLog.push(`${p.name} (${Math.round(p.amount * 100)}%): ${bleedDb.toFixed(2)} dB`);
          expect(Math.abs(bleedDb - p.targetDb)).toBeLessThanOrEqual(0.25);
        }
        console.info('[CROSSFEED PRESETS @ 200 Hz, 48 kHz]', measuredLog.join(' | '));
      }

      // Verify HF Air complementary crossover sums flat (no 8 kHz notch)
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true, earlyReflections: 0, roomAmbience: 0, stereoWidth: 1,
            monoSum: false, crossfeedMode: 'off', crossfeedAmount: 0,
            airPreservation: 0.72, airCrossoverHz: 8000
          },
          env: { lowCutHz: 15, highCutHz: 20000, colorationBands: [], earlyReflectionGain: 0, lateReverbGain: 0, rt60Sec: 0.25, dampingHz: 6800 },
          speakers: [
            { active: true, channelIndex: 0, isLfe: false, userGain: 1, leftGain: 1, rightGain: 0, leftDelayMs: 0, rightDelayMs: 0.25, torsoDelayMs: 0.7, torsoGain: 0, shadowFreqHz: 2200, leftShadowDb: 0, rightShadowDb: 0, pinnaNotch1FreqHz: 7800, pinnaNotch1GainDb: 0, pinnaNotch2FreqHz: 11800, pinnaNotch2GainDb: 0, frontBackPresenceDb: 0 },
            { active: true, channelIndex: 1, isLfe: false, userGain: 1, leftGain: 0, rightGain: 1, leftDelayMs: 0.25, rightDelayMs: 0, torsoDelayMs: 0.7, torsoGain: 0, shadowFreqHz: 2200, leftShadowDb: 0, rightShadowDb: 0, pinnaNotch1FreqHz: 7800, pinnaNotch1GainDb: 0, pinnaNotch2FreqHz: 11800, pinnaNotch2GainDb: 0, frontBackPresenceDb: 0 }
          ],
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const nImp = sr >= 96000 ? 32768 : 16384;
      const impL = new Float32Array(nImp);
      const impR = new Float32Array(nImp);
      impL[0] = 1;
      impR[0] = 1;
      const { outL } = runSignal(proc, impL, impR);
      const refDb = dftMagDb(outL, 1000, sr);
      for (const f of [100, 1000, 4000, 8000, 12000]) {
        expect(Math.abs(dftMagDb(outL, f, sr) - refDb)).toBeLessThan(0.6);
      }
    }
  });

  it('Limiter never exceeds selected dBTP ceiling (-0.1 to -2.0 dBTP) on +6 dBFS input', () => {
    const ceilings = [-0.1, -0.3, -1.0, -2.0];
    for (const sr of SAMPLE_RATES) {
      const n = 4096;
      const inL = new Float32Array(n);
      const inR = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const v = Math.sin((2 * Math.PI * 1000 * i) / sr) * 2.0; // +6 dBFS
        inL[i] = v;
        inR[i] = v;
      }

      for (const ceilingDb of ceilings) {
        const { proc } = createProductionProcessor(sr);
        proc.handleMessage({
          type: 'setConfig',
          payload: {
            calBands: [],
            room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0, stereoWidth: 1, monoSum: false },
            protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: true, limiterCeilingDb: ceilingDb, bypassed: false }
          }
        });
        const { outL, outR } = runSignal(proc, inL, inR);
        const linCeil = Math.pow(10, ceilingDb / 20);
        let maxAbs = 0;
        for (let i = 0; i < n; i++) maxAbs = Math.max(maxAbs, Math.abs(outL[i]), Math.abs(outR[i]));
        expect(maxAbs).toBeLessThanOrEqual(linCeil + 1e-5);
      }
    }
  });

  it('K-weighted bypass matches within ±0.5 LUFS with zero click (>0.1 delta) across 12 ms crossfade', () => {
    for (const sr of SAMPLE_RATES) {
      const { proc, meters } = createProductionProcessor(sr);
      const cfg = (bypassed: boolean) => ({
        type: 'setConfig',
        payload: {
          calBands: [
            { type: 'lowshelf', freq: 110, gainDb: 4.5, q: 0.71 },
            { type: 'peaking', freq: 1200, gainDb: -3.0, q: 1.0 }
          ],
          room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0, stereoWidth: 1, monoSum: false },
          protection: { headroomDb: -3, outputTrimDb: 0, limiterEnabled: true, limiterCeilingDb: -0.3, loudnessMatchedBypass: true, bypassed }
        }
      });

      const chunk = sr; // 1.0 sec per segment for steady K-weighted convergence
      const total = chunk * 2;
      const pink = makeDeterministicPinkNoise(total, 777);
      const outL = new Float32Array(total);
      const outR = new Float32Array(total);

      proc.handleMessage(cfg(false));
      for (let off = 0; off < total; off += 128) {
        if (off === chunk) proc.handleMessage(cfg(true));
        const len = Math.min(128, total - off);
        proc.process(
          [[pink.subarray(off, off + len), pink.subarray(off, off + len)]],
          [[outL.subarray(off, off + len), outR.subarray(off, off + len)]]
        );
      }

      // Compute true K-weighted LUFS (ITU-R BS.1770 pre-filter + RLB HPF) on both Active and Bypassed outputs
      const measureKWeightedLufs = (sig: Float32Array, start: number, end: number) => {
        const makeBq = (type: 'highshelf' | 'highpass', freq: number, gainDb: number, q: number) => {
          const w0 = (2 * Math.PI * freq) / sr;
          const c = Math.cos(w0), s = Math.sin(w0), a = s / (2 * q), A = Math.pow(10, gainDb / 40);
          let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
          if (type === 'highshelf') {
            const t = 2 * Math.sqrt(A) * a;
            b0 = A * (A + 1 + (A - 1) * c + t); b1 = -2 * A * (A - 1 + (A + 1) * c); b2 = A * (A + 1 + (A - 1) * c - t);
            a0 = A + 1 - (A - 1) * c + t; a1 = 2 * (A - 1 - (A + 1) * c); a2 = A + 1 - (A - 1) * c - t;
          } else {
            b0 = (1 + c) * 0.5; b1 = -(1 + c); b2 = b0;
            a0 = 1 + a; a1 = -2 * c; a2 = 1 - a;
          }
          return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, z1: 0, z2: 0 };
        };
        const run = (bq: ReturnType<typeof makeBq>, x: number) => {
          const y = bq.b0 * x + bq.z1;
          bq.z1 = bq.b1 * x - bq.a1 * y + bq.z2;
          bq.z2 = bq.b2 * x - bq.a2 * y;
          return y;
        };
        const pre = makeBq('highshelf', 1681, 4.0, 0.71);
        const hp = makeBq('highpass', 38, 0, 0.5);
        let sum = 0;
        const settle = Math.min(2048, Math.floor((end - start) * 0.1));
        let count = 0;
        for (let i = start; i < end; i++) {
          const y = run(hp, run(pre, sig[i]));
          if (i >= start + settle) { sum += y * y; count++; }
        }
        return -0.691 + 10 * Math.log10(Math.max(1e-12, sum / Math.max(1, count)));
      };

      const win = Math.round(sr * 0.25);
      const activeLufs = measureKWeightedLufs(outL, chunk - win, chunk);
      const bypassLufs = measureKWeightedLufs(outL, chunk + Math.round(sr * 0.05), chunk + Math.round(sr * 0.05) + win);
      expect(Math.abs(bypassLufs - activeLufs)).toBeLessThanOrEqual(0.5);

      // Verify zero click / discontinuity across the 12 ms crossfade window
      const fadeEnd = Math.min(total - 1, chunk + Math.round(sr * 0.02));
      let maxDelta = 0;
      for (let i = chunk; i < fadeEnd; i++) {
        maxDelta = Math.max(maxDelta, Math.abs(outL[i] - outL[i - 1]), Math.abs(outR[i] - outR[i - 1]));
      }
      expect(maxDelta).toBeLessThan(0.1);
      expect(meters.length).toBeGreaterThan(0);
    }
  });

  it('keeps EQ Only transparent stereo and moves live meters cleanly', () => {
    const sr = 48000;
    const { proc, meters } = createProductionProcessor(sr);
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: [],
        room: { enabled: false, stereoWidth: 0.25, monoSum: true, crossfeedMode: 'off', crossfeedAmount: 0 },
        protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: true, limiterCeilingDb: -0.3, bypassed: false }
      }
    });

    const silence = new Float32Array(4096);
    runSignal(proc, silence, silence);
    expect(meters[meters.length - 1].inLufs).toBeLessThanOrEqual(-65);

    const n = 4096;
    const inL = new Float32Array(n);
    const inR = new Float32Array(n);
    for (let i = 0; i < n; i++) inL[i] = Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.3;
    const { outL, outR } = runSignal(proc, inL, inR);
    expect(rmsDb(outL, 256)).toBeGreaterThan(-15);
    expect(rmsDb(outR, 256)).toBeLessThan(-90);
    expect(meters[meters.length - 1].inLufs).toBeGreaterThan(-25);
  });

  it('M/S Contour narrows 100 Hz, dips Mid 1.1 kHz, lifts Side 1.4 kHz, and keeps Side 10 kHz flat', () => {
    for (const sr of SAMPLE_RATES) {
      const n = sr >= 96000 ? 16384 : 8192;
      const runMS = (freqHz: number, mode: 'hard-left' | 'mid' | 'side') => {
        const { proc } = createProductionProcessor(sr);
        proc.handleMessage({
          type: 'setConfig',
          payload: {
            calBands: [],
            room: { enabled: false, crossfeedMode: 'ms-contour', crossfeedAmount: 1.0, stereoWidth: 1, monoSum: false },
            protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
          }
        });
        const inL = new Float32Array(n);
        const inR = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const v = Math.sin((2 * Math.PI * freqHz * i) / sr) * 0.4;
          if (mode === 'hard-left') { inL[i] = v; inR[i] = 0; }
          else if (mode === 'mid') { inL[i] = v; inR[i] = v; }
          else { inL[i] = v; inR[i] = -v; }
        }
        return runSignal(proc, inL, inR);
      };

      const start = Math.floor(n * 0.5);
      // 1) Hard-left 100 Hz narrows strongly toward center (highpass on Side)
      const low = runMS(100, 'hard-left');
      expect(rmsDb(low.outR, start) - rmsDb(low.outL, start)).toBeGreaterThan(-6);

      // 2) Mono 1.1 kHz exhibits ~ -2.0 dB phantom-center crosstalk dip
      const mid1100 = runMS(1100, 'mid');
      const midGainDb = rmsDb(mid1100.outL, start) - (20 * Math.log10(0.4 / Math.SQRT2));
      expect(midGainDb).toBeLessThan(-1.2);
      expect(midGainDb).toBeGreaterThan(-3.0);

      // 3) Pure Side 1.4 kHz exhibits ~ +2.0 dB diffraction lift
      const side1400 = runMS(1400, 'side');
      const side1400Db = rmsDb(side1400.outL, start) - (20 * Math.log10(0.4 / Math.SQRT2));
      expect(side1400Db).toBeGreaterThan(1.0);
      expect(side1400Db).toBeLessThan(3.5);

      // 4) Pure Side 10 kHz stays flat within ±0.5 dB
      const side10k = runMS(10000, 'side');
      const side10kDb = rmsDb(side10k.outL, start) - (20 * Math.log10(0.4 / Math.SQRT2));
      expect(Math.abs(side10kDb)).toBeLessThanOrEqual(0.5);
    }
  });

  it('Global Monitor Controller handles Mono, Side-Only, Dim (-20 dB), L/R Solo, Swap, Polarity, and LR4 Band Solo accurately', () => {
    const sr = 48000;
    const n = 4096;
    const makeSine = (freqHz = 1000, amp = 0.5) => {
      const a = new Float32Array(n);
      for (let i = 0; i < n; i++) a[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
      return a;
    };
    const baseMon: {
      mono: boolean;
      dim: boolean;
      sideOnly: boolean;
      soloChannel: 'none' | 'left' | 'right';
      swapLR: boolean;
      polarityInvert: boolean;
      bandSolo: 'off' | 'low' | 'mid' | 'high';
    } = {
      mono: false,
      dim: false,
      sideOnly: false,
      soloChannel: 'none',
      swapLR: false,
      polarityInvert: false,
      bandSolo: 'off'
    };
    const makeProc = (monitor: Partial<typeof baseMon>) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0 },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false },
          monitor: { ...baseMon, ...monitor }
        }
      });
      return proc;
    };

    // 1) Mono on hard-left -> L and R identical at -6 dB (after 8 ms ramp)
    {
      const proc = makeProc({ mono: true });
      const inL = makeSine(1000, 0.5);
      const inR = new Float32Array(n);
      const { outL, outR } = runSignal(proc, inL, inR);
      expect(rmsDb(outL, 1024)).toBeCloseTo(rmsDb(outR, 1024), 4);
      expect(rmsDb(outL, 1024) - rmsDb(inL, 1024)).toBeCloseTo(-6.02, 1);
    }

    // 2) Side-Only cancels pure mono (< -90 dB) and passes anti-phase stereo
    {
      const proc = makeProc({ sideOnly: true });
      const mono = makeSine(1000, 0.5);
      const silent = runSignal(proc, mono, mono);
      expect(rmsDb(silent.outL, 1024)).toBeLessThan(-90);

      const neg = new Float32Array(n);
      for (let i = 0; i < n; i++) neg[i] = -mono[i];
      const anti = runSignal(proc, mono, neg);
      expect(rmsDb(anti.outL, 1024) - rmsDb(mono, 1024)).toBeCloseTo(0, 1);
    }

    // 3) Dim attenuates cleanly by -20 dB (±0.2 dB) after the 8 ms ramp
    {
      const proc = makeProc({ dim: true });
      const sig = makeSine(1000, 0.5);
      const { outL } = runSignal(proc, sig, sig);
      expect(rmsDb(outL, 1500) - rmsDb(sig, 1500)).toBeCloseTo(-20.0, 1);
    }

    // 4) L Solo & R Solo isolate each channel cleanly
    {
      const inL = makeSine(440, 0.4);
      const inR = makeSine(1200, 0.25);
      const soloL = runSignal(makeProc({ soloChannel: 'left' }), inL, inR);
      expect(rmsDb(soloL.outL, 1024) - rmsDb(inL, 1024)).toBeCloseTo(0, 1);
      expect(rmsDb(soloL.outR, 1024)).toBeLessThan(-90);

      const soloR = runSignal(makeProc({ soloChannel: 'right' }), inL, inR);
      expect(rmsDb(soloR.outR, 1024) - rmsDb(inR, 1024)).toBeCloseTo(0, 1);
      expect(rmsDb(soloR.outL, 1024)).toBeLessThan(-90);
    }

    // 5) L<->R Swap exchanges channels cleanly
    {
      const inL = makeSine(500, 0.45);
      const inR = new Float32Array(n);
      const swapped = runSignal(makeProc({ swapLR: true }), inL, inR);
      expect(rmsDb(swapped.outL, 1024)).toBeLessThan(-90);
      expect(rmsDb(swapped.outR, 1024) - rmsDb(inL, 1024)).toBeCloseTo(0, 1);
    }

    // 6) Polarity Invert (Ø) flips phase by exactly 180° (sum cancels to < -90 dB)
    {
      const sig = makeSine(1000, 0.4);
      const inv = runSignal(makeProc({ polarityInvert: true }), sig, sig);
      let maxSumErr = 0;
      for (let i = 1024; i < n; i++) {
        maxSumErr = Math.max(maxSumErr, Math.abs(sig[i] + inv.outL[i]), Math.abs(sig[i] + inv.outR[i]));
      }
      expect(maxSumErr).toBeLessThan(1e-5);
    }

    // 7) LR4 3-Band Solo: LOW (<250 Hz), MID (250 Hz-4 kHz), HIGH (>4 kHz)
    {
      const s80 = makeSine(80, 0.4);
      const s1k = makeSine(1000, 0.4);
      const s10k = makeSine(10000, 0.4);

      const low80 = runSignal(makeProc({ bandSolo: 'low' }), s80, s80);
      const low1k = runSignal(makeProc({ bandSolo: 'low' }), s1k, s1k);
      expect(Math.abs(rmsDb(low80.outL, 1500) - rmsDb(s80, 1500))).toBeLessThan(0.5);
      expect(rmsDb(low1k.outL, 1500) - rmsDb(s1k, 1500)).toBeLessThan(-18);

      const mid80 = runSignal(makeProc({ bandSolo: 'mid' }), s80, s80);
      const mid1k = runSignal(makeProc({ bandSolo: 'mid' }), s1k, s1k);
      const mid10k = runSignal(makeProc({ bandSolo: 'mid' }), s10k, s10k);
      expect(Math.abs(rmsDb(mid1k.outL, 1500) - rmsDb(s1k, 1500))).toBeLessThan(0.5);
      expect(rmsDb(mid80.outL, 1500) - rmsDb(s80, 1500)).toBeLessThan(-18);
      expect(rmsDb(mid10k.outL, 1500) - rmsDb(s10k, 1500)).toBeLessThan(-18);

      const hi1k = runSignal(makeProc({ bandSolo: 'high' }), s1k, s1k);
      const hi10k = runSignal(makeProc({ bandSolo: 'high' }), s10k, s10k);
      expect(Math.abs(rmsDb(hi10k.outL, 1500) - rmsDb(s10k, 1500))).toBeLessThan(0.5);
      expect(rmsDb(hi1k.outL, 1500) - rmsDb(s1k, 1500)).toBeLessThan(-18);
    }

    // 8) Zero-click check across rapid mid-stream monitor controller switches
    {
      const { proc } = createProductionProcessor(sr);
      const sig = makeSine(440, 0.35);
      const outL = new Float32Array(n);
      const outR = new Float32Array(n);
      const states = [
        { ...baseMon },
        { ...baseMon, mono: true },
        { ...baseMon, sideOnly: true },
        { ...baseMon, swapLR: true, polarityInvert: true },
        { ...baseMon, bandSolo: 'low' as const },
        { ...baseMon, bandSolo: 'mid' as const },
        { ...baseMon, bandSolo: 'high' as const },
        { ...baseMon, dim: true }
      ];
      for (let off = 0; off < n; off += 128) {
        if (off % 512 === 0) {
          proc.handleMessage({
            type: 'setConfig',
            payload: {
              calBands: [],
              room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0 },
              protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false },
              monitor: states[(off / 512) % states.length]
            }
          });
        }
        const len = Math.min(128, n - off);
        proc.process(
          [[sig.subarray(off, off + len), sig.subarray(off, off + len)]],
          [[outL.subarray(off, off + len), outR.subarray(off, off + len)]]
        );
      }
      let maxDelta = 0;
      for (let i = 1; i < n; i++) {
        maxDelta = Math.max(maxDelta, Math.abs(outL[i] - outL[i - 1]), Math.abs(outR[i] - outR[i - 1]));
      }
      expect(maxDelta).toBeLessThan(0.1);
    }
  });

  it('UPOLS Partitioned FFT Convolver matches multi-partition impulse response, true-stereo crosstalk, and meets real-time budget at 65,536 taps', () => {
    const sr = 48000;
    const PART_SIZE = 256;

    // 1) Exact multi-partition stereo IR accuracy at taps 0, 127, 256, 700, 4096
    {
      const irLen = 4608;
      const irL = new Array<number>(irLen).fill(0);
      const irR = new Array<number>(irLen).fill(0);
      const probes = [
        { idx: 0, l: 0.7, r: 0.5 },
        { idx: 127, l: -0.3, r: 0.25 },
        { idx: 256, l: 0.4, r: -0.35 },
        { idx: 700, l: -0.18, r: 0.22 },
        { idx: 4096, l: 0.12, r: -0.1 }
      ];
      for (const p of probes) {
        irL[p.idx] = p.l;
        irR[p.idx] = p.r;
      }

      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setStudioBRIR',
        payload: { leftTaps: irL, rightTaps: irR, channels: 2, enabled: true }
      });
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            useStudioBRIR: true,
            brirWetMix: 1.0,
            airPreservation: 0,
            stereoWidth: 1,
            monoSum: false,
            crossfeedMode: 'off',
            crossfeedAmount: 0
          },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });

      const n = 6144;
      const impL = new Float32Array(n);
      const impR = new Float32Array(n);
      impL[0] = 1.0;
      impR[0] = 1.0;
      const { outL, outR } = runSignal(proc, impL, impR);

      // Verify exact 256-sample partition latency & < 1e-4 error at every tap
      for (const p of probes) {
        expect(Math.abs(outL[PART_SIZE + p.idx] - p.l)).toBeLessThan(1e-4);
        expect(Math.abs(outR[PART_SIZE + p.idx] - p.r)).toBeLessThan(1e-4);
      }
      // Verify samples before latency window are silent
      let prePeak = 0;
      for (let i = 0; i < PART_SIZE; i++) {
        prePeak = Math.max(prePeak, Math.abs(outL[i]), Math.abs(outR[i]));
      }
      expect(prePeak).toBeLessThan(1e-6);
    }

    // 2) 4-channel True-Stereo crosstalk routing (LL, LR, RL, RR)
    {
      const irLen = 1024;
      const ll = new Array<number>(irLen).fill(0);
      const lr = new Array<number>(irLen).fill(0);
      const rl = new Array<number>(irLen).fill(0);
      const rr = new Array<number>(irLen).fill(0);
      ll[10] = 0.8;
      lr[35] = 0.35;
      rl[50] = -0.28;
      rr[15] = 0.75;

      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setStudioBRIR',
        payload: { leftTaps: ll, rightTaps: rr, lrTaps: lr, rlTaps: rl, channels: 4, enabled: true }
      });
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            useStudioBRIR: true,
            brirWetMix: 1.0,
            airPreservation: 0,
            stereoWidth: 1,
            monoSum: false,
            crossfeedMode: 'off',
            crossfeedAmount: 0
          },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });

      const n = 2048;
      // Hard-left impulse -> exercises LL & LR only
      const impL = new Float32Array(n);
      const zero = new Float32Array(n);
      impL[0] = 1.0;
      const leftRes = runSignal(proc, impL, zero);
      expect(Math.abs(leftRes.outL[PART_SIZE + 10] - 0.8)).toBeLessThan(1e-4);
      expect(Math.abs(leftRes.outR[PART_SIZE + 35] - 0.35)).toBeLessThan(1e-4);
      expect(Math.abs(leftRes.outL[PART_SIZE + 50])).toBeLessThan(1e-4);

      // Hard-right impulse -> exercises RL & RR only (fresh processor)
      const { proc: procR } = createProductionProcessor(sr);
      procR.handleMessage({
        type: 'setStudioBRIR',
        payload: { leftTaps: ll, rightTaps: rr, lrTaps: lr, rlTaps: rl, channels: 4, enabled: true }
      });
      procR.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            useStudioBRIR: true,
            brirWetMix: 1.0,
            airPreservation: 0,
            stereoWidth: 1,
            monoSum: false,
            crossfeedMode: 'off',
            crossfeedAmount: 0
          },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const impR = new Float32Array(n);
      impR[0] = 1.0;
      const rightRes = runSignal(procR, zero, impR);
      expect(Math.abs(rightRes.outL[PART_SIZE + 50] - -0.28)).toBeLessThan(1e-4);
      expect(Math.abs(rightRes.outR[PART_SIZE + 15] - 0.75)).toBeLessThan(1e-4);
      expect(Math.abs(rightRes.outR[PART_SIZE + 35])).toBeLessThan(1e-4);
    }

    // 3) Full 65,536-tap 4-channel True-Stereo stress & real-time performance benchmark @ 48 kHz
    {
      const len = 65536;
      const ll = new Array<number>(len).fill(0);
      const lr = new Array<number>(len).fill(0);
      const rl = new Array<number>(len).fill(0);
      const rr = new Array<number>(len).fill(0);
      ll[0] = 0.7;
      rr[0] = 0.7;
      for (let i = 100; i < len; i += 257) {
        const env = Math.exp(-i / 18000) * 0.02;
        ll[i] = env;
        lr[i] = env * 0.5;
        rl[i] = -env * 0.5;
        rr[i] = env;
      }

      const { proc } = createProductionProcessor(sr);
      const tLoad0 = performance.now();
      proc.handleMessage({
        type: 'setStudioBRIR',
        payload: { leftTaps: ll, rightTaps: rr, lrTaps: lr, rlTaps: rl, channels: 4, enabled: true }
      });
      const loadMs = performance.now() - tLoad0;

      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            useStudioBRIR: true,
            brirWetMix: 1.0,
            airPreservation: 0.72,
            airCrossoverHz: 8000,
            stereoWidth: 1,
            monoSum: false,
            crossfeedMode: 'phase-safe',
            crossfeedAmount: 0.32
          },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: true, limiterCeilingDb: -0.3, bypassed: false }
        }
      });

      const blocks = 64; // 8192 samples = 32 FFT partition blocks
      const pink = makeDeterministicPinkNoise(128, 999);
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      const capturedL = new Float32Array(blocks * 128);
      const capturedR = new Float32Array(blocks * 128);
      // Warm up JIT / caches
      for (let w = 0; w < 8; w++) {
        proc.process([[pink, pink]], [[outL, outR]]);
      }
      const t0 = performance.now();
      for (let b = 0; b < blocks; b++) {
        proc.process([[pink, pink]], [[outL, outR]]);
        capturedL.set(outL, b * 128);
        capturedR.set(outR, b * 128);
      }
      const totalMs = performance.now() - t0;
      for (let i = 0; i < capturedL.length; i++) {
        expect(Number.isFinite(capturedL[i])).toBe(true);
        expect(Number.isFinite(capturedR[i])).toBe(true);
        expect(capturedL[i] === 0 || Math.abs(capturedL[i]) >= 1e-25).toBe(true);
        expect(capturedR[i] === 0 || Math.abs(capturedR[i]) >= 1e-25).toBe(true);
      }
      const msPerBlock = totalMs / blocks;
      const budgetMs = (128 / sr) * 1000;
      const pctBudget = (msPerBlock / budgetMs) * 100;
      console.info(
        `[BENCHMARK] 65,536-tap 4ch True-Stereo UPOLS @ 48 kHz: load=${loadMs.toFixed(1)} ms, run=${msPerBlock.toFixed(3)} ms/128-samp block (${pctBudget.toFixed(1)}% of ${budgetMs.toFixed(2)} ms budget)`
      );
      expect(pctBudget).toBeLessThan(50);
    }
  });

  it('Micro-driver dynamics stay clean on studios, saturate consumer devices, mono-sum Nightclub lows, and honor BRIR speaker tone toggle', () => {
    const sr = 48000;
    const n = 8192;
    const makeSine = (freqHz: number, amp: number) => {
      const a = new Float32Array(n);
      for (let i = 0; i < n; i++) a[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
      return a;
    };
    const baseEnv = {
      lowCutHz: 15,
      highCutHz: 20000,
      colorationBands: [],
      earlyReflectionGain: 0,
      lateReverbGain: 0,
      rt60Sec: 0.25,
      dampingHz: 6800
    };
    const flatSpeakers = [
      { active: true, channelIndex: 0, isLfe: false, userGain: 1, leftGain: 1, rightGain: 0, leftDelayMs: 0, rightDelayMs: 0, torsoDelayMs: 0.7, torsoGain: 0, shadowFreqHz: 2200, leftShadowDb: 0, rightShadowDb: 0, pinnaNotch1FreqHz: 7800, pinnaNotch1GainDb: 0, pinnaNotch2FreqHz: 11800, pinnaNotch2GainDb: 0, frontBackPresenceDb: 0 },
      { active: true, channelIndex: 1, isLfe: false, userGain: 1, leftGain: 0, rightGain: 1, leftDelayMs: 0, rightDelayMs: 0, torsoDelayMs: 0.7, torsoGain: 0, shadowFreqHz: 2200, leftShadowDb: 0, rightShadowDb: 0, pinnaNotch1FreqHz: 7800, pinnaNotch1GainDb: 0, pinnaNotch2FreqHz: 11800, pinnaNotch2GainDb: 0, frontBackPresenceDb: 0 }
    ];

    // 1) Studio monitors (microDriverDrive: 0) -> zero odd-harmonic distortion (< -100 dB)
    const runDrive = (drive: number) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: { enabled: true, earlyReflections: 0, roomAmbience: 0, stereoWidth: 1, monoSum: false, crossfeedMode: 'off', crossfeedAmount: 0, airPreservation: 0, airCrossoverHz: 8000 },
          env: { ...baseEnv, microDriverDrive: drive, monoLowHz: 0 },
          speakers: flatSpeakers,
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const sig = makeSine(1000, 0.85);
      return runSignal(proc, sig, sig);
    };

    const studioOut = runDrive(0);
    const thdStudio3 = dftMagDb(studioOut.outL, 3000, sr, 2048) - dftMagDb(studioOut.outL, 1000, sr, 2048);
    expect(thdStudio3).toBeLessThan(-95);

    // 2) Budget Mono Phone (microDriverDrive: 0.72) -> audible soft saturation & reduced peak
    const phoneOut = runDrive(0.72);
    const thdPhone3 = dftMagDb(phoneOut.outL, 3000, sr, 2048) - dftMagDb(phoneOut.outL, 1000, sr, 2048);
    expect(thdPhone3).toBeGreaterThan(-40);
    let maxStudio = 0;
    let maxPhone = 0;
    for (let i = 2048; i < n; i++) {
      maxStudio = Math.max(maxStudio, Math.abs(studioOut.outL[i]));
      maxPhone = Math.max(maxPhone, Math.abs(phoneOut.outL[i]));
    }
    expect(maxPhone).toBeLessThan(maxStudio);

    // 3) Nightclub PA monoLowHz = 140 Hz -> hard-left 60 Hz sums toward mono, 3 kHz stays stereo
    const runClub = (freqHz: number) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: { enabled: true, earlyReflections: 0, roomAmbience: 0, stereoWidth: 1, monoSum: false, crossfeedMode: 'off', crossfeedAmount: 0, airPreservation: 0, airCrossoverHz: 8000 },
          env: { ...baseEnv, microDriverDrive: 0, monoLowHz: 140 },
          speakers: flatSpeakers,
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const inL = makeSine(freqHz, 0.5);
      const inR = new Float32Array(n);
      return runSignal(proc, inL, inR);
    };

    const club60 = runClub(60);
    expect(rmsDb(club60.outR, 2048) - rmsDb(club60.outL, 2048)).toBeGreaterThan(-3);
    const club3k = runClub(3000);
    expect(rmsDb(club3k.outR, 2048) - rmsDb(club3k.outL, 2048)).toBeLessThan(-18);

    // 4) BRIR + Optional Speaker Tone toggle (HPF @ 350 Hz attenuates 80 Hz only when enabled)
    const dirac = new Array<number>(512).fill(0);
    dirac[0] = 1.0;
    const runBrirTone = (applyTone: boolean) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setStudioBRIR',
        payload: { leftTaps: dirac, rightTaps: dirac, channels: 2, enabled: true }
      });
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            useStudioBRIR: true,
            brirWetMix: 1.0,
            brirApplySpeakerTone: applyTone,
            airPreservation: 0,
            stereoWidth: 1,
            monoSum: false,
            crossfeedMode: 'off',
            crossfeedAmount: 0
          },
          env: { ...baseEnv, lowCutHz: 350, microDriverDrive: 0, monoLowHz: 0 },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const s80 = makeSine(80, 0.4);
      return runSignal(proc, s80, s80);
    };

    const pureBrir = runBrirTone(false);
    const tonedBrir = runBrirTone(true);
    expect(rmsDb(pureBrir.outL, 2048) - rmsDb(tonedBrir.outL, 2048)).toBeGreaterThan(15);
  });

  it('switches studioSpeakerId and environmentId clicklessly on active audio and stays bit-exact silent when idle', () => {
    const sr = 48000;
    const block = 128;
    const configs = [
      { roomId: 'studio-british', speakerId: 'flush-mains', lo: 22, hi: 19000, width: 1.12, mono: false, drive: 0, monoLow: 0 },
      { roomId: 'studio-british', speakerId: 'mono-cube', lo: 115, hi: 11500, width: 0, mono: true, drive: 0, monoLow: 0 },
      { roomId: 'studio-british', speakerId: 'white-cone', lo: 68, hi: 17500, width: 0.96, mono: false, drive: 0, monoLow: 0 },
      { roomId: 'phone-budget-mono', speakerId: 'white-cone', lo: 350, hi: 9200, width: 0, mono: true, drive: 0.72, monoLow: 0 },
      { roomId: 'venue-club-pa', speakerId: 'white-cone', lo: 32, hi: 16500, width: 0.9, mono: false, drive: 0.2, monoLow: 140 }
    ];
    const applyCfg = (proc: WorkletInstance, c: (typeof configs)[number]) => {
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            environmentId: c.roomId,
            studioSpeakerId: c.speakerId,
            earlyReflections: 0.85,
            roomAmbience: 0.8,
            stereoWidth: c.width,
            monoSum: c.mono,
            crossfeedMode: 'phase-safe',
            crossfeedAmount: 0.5,
            airPreservation: 0.72,
            airCrossoverHz: 8000
          },
          env: {
            lowCutHz: c.lo,
            highCutHz: c.hi,
            colorationBands: [],
            earlyReflectionGain: 0.28,
            earlyReflectionDelaysMs: [4.7, 7.2, 10.6, 14.8, 19.3, 24.7],
            lateReverbGain: 0.1,
            rt60Sec: 0.28,
            dampingHz: 6000,
            microDriverDrive: c.drive,
            monoLowHz: c.monoLow
          },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
    };

    // 1) Continuous 440 Hz stereo sine wave -> zero clicks (maxDelta < 0.08) across switches
    {
      const { proc } = createProductionProcessor(sr);
      const total = block * 60;
      const inL = new Float32Array(total);
      const inR = new Float32Array(total);
      for (let i = 0; i < total; i++) {
        inL[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.35;
        inR[i] = Math.sin((2 * Math.PI * 440 * i) / sr + 0.6) * 0.35;
      }
      const outL = new Float32Array(total);
      const outR = new Float32Array(total);
      applyCfg(proc, configs[0]);
      for (let b = 0; b < 60; b++) {
        if (b > 0 && b % 12 === 0) applyCfg(proc, configs[b / 12]);
        const off = b * block;
        proc.process(
          [[inL.subarray(off, off + block), inR.subarray(off, off + block)]],
          [[outL.subarray(off, off + block), outR.subarray(off, off + block)]]
        );
      }
      let maxDelta = 0;
      for (let i = 1; i < total; i++) {
        expect(Number.isFinite(outL[i])).toBe(true);
        expect(Number.isFinite(outR[i])).toBe(true);
        // Check clicklessness across active playback & every speaker/room switch (skip block-0 cold start)
        if (i >= block) {
          maxDelta = Math.max(maxDelta, Math.abs(outL[i] - outL[i - 1]), Math.abs(outR[i] - outR[i - 1]));
        }
      }
      expect(maxDelta).toBeLessThan(0.08);
    }

    // 2) Digital silence (idle) -> bit-exact silence across all switches
    {
      const { proc } = createProductionProcessor(sr);
      const zero = new Float32Array(block);
      const outL = new Float32Array(block);
      const outR = new Float32Array(block);
      let maxAbs = 0;
      for (const c of configs) {
        applyCfg(proc, c);
        for (let k = 0; k < 4; k++) {
          proc.process([[zero, zero]], [[outL, outR]]);
          for (let i = 0; i < block; i++) {
            maxAbs = Math.max(maxAbs, Math.abs(outL[i]), Math.abs(outR[i]));
          }
        }
      }
      expect(maxAbs).toBe(0);
    }
  });

  it('switches venue listening modes (Dancefloor PA vs DJ Booth, TV Soundbar vs Hi-Fi Bookshelves) with distinct DSP curves and zero clicks', () => {
    const sr = 48000;
    const envs = require('../../shared/environments.json') as Array<{
      id: string;
      lowCutHz: number;
      highCutHz: number;
      rt60Sec: number;
      earlyReflectionGain: number;
      earlyReflectionDelaysMs: number[];
      lateReverbGain: number;
      dampingHz: number;
      stereoWidth: number;
      microDriverDrive: number;
      monoLowHz?: number;
      colorationBands: EQBand[];
      altMode?: {
        id: string;
        label: string;
        lowCutHz: number;
        highCutHz: number;
        rt60Sec: number;
        earlyReflectionGain: number;
        lateReverbGain: number;
        dampingHz: number;
        stereoWidth: number;
        monoLowHz?: number;
        microDriverDrive: number;
        colorationBands: EQBand[];
      };
    }>;

    const club = envs.find((e) => e.id === 'venue-club-pa')!;
    const tv = envs.find((e) => e.id === 'home-tv-soundbar')!;
    expect(club.altMode?.label).toBe('DJ Booth');
    expect(club.altMode?.rt60Sec).toBe(0.45);
    expect(tv.altMode?.label).toBe('Hi-Fi Bookshelves');

    const measureTone = (
      env: typeof club,
      mode: 'primary' | 'secondary',
      freqHz: number
    ) => {
      const alt = mode === 'secondary' ? env.altMode! : null;
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            environmentId: env.id,
            venueMode: mode,
            earlyReflections: 0,
            roomAmbience: 0,
            stereoWidth: alt ? alt.stereoWidth : env.stereoWidth,
            monoSum: false,
            crossfeedMode: 'off',
            crossfeedAmount: 0,
            airPreservation: 0,
            airCrossoverHz: 8000
          },
          env: {
            lowCutHz: alt ? alt.lowCutHz : env.lowCutHz,
            highCutHz: alt ? alt.highCutHz : env.highCutHz,
            colorationBands: alt ? alt.colorationBands : env.colorationBands,
            earlyReflectionGain: 0,
            earlyReflectionDelaysMs: env.earlyReflectionDelaysMs,
            lateReverbGain: 0,
            rt60Sec: alt ? alt.rt60Sec : env.rt60Sec,
            dampingHz: alt ? alt.dampingHz : env.dampingHz,
            microDriverDrive: 0,
            monoLowHz: alt ? (alt.monoLowHz ?? 0) : (env.monoLowHz ?? 0)
          },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const n = 8192;
      const sig = new Float32Array(n);
      for (let i = 0; i < n; i++) sig[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * 0.25;
      const out = runSignal(proc, sig, sig);
      return rmsDb(out.outL, 2048);
    };

    // Hi-Fi Bookshelves must be > +8 dB fuller at 60 Hz than TV Soundbar (105 Hz HPF vs 38 Hz + sub lift)
    expect(measureTone(tv, 'secondary', 60) - measureTone(tv, 'primary', 60)).toBeGreaterThan(8);

    // DJ Booth must cut 180 Hz mud and lift 2.2 kHz presence vs Dancefloor PA (now with +2.8 dB @ 2.8 kHz horns)
    expect(measureTone(club, 'secondary', 2200) - measureTone(club, 'primary', 2200)).toBeGreaterThan(0.5);
    expect(measureTone(club, 'primary', 180) - measureTone(club, 'secondary', 180)).toBeGreaterThan(1.0);
    expect(measureTone(club, 'primary', 55) - measureTone(club, 'secondary', 55)).toBeGreaterThan(2.5);

    // Mid-stream switch clicklessness between Dancefloor PA <-> DJ Booth
    const { proc } = createProductionProcessor(sr);
    const total = 128 * 40;
    const sine = new Float32Array(total);
    for (let i = 0; i < total; i++) sine[i] = Math.sin((2 * Math.PI * 300 * i) / sr) * 0.3;
    const outL = new Float32Array(total);
    const outR = new Float32Array(total);
    const send = (mode: 'primary' | 'secondary') => {
      const alt = mode === 'secondary' ? club.altMode! : null;
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: { enabled: true, environmentId: club.id, venueMode: mode, earlyReflections: 0.8, roomAmbience: 0.8, stereoWidth: alt ? alt.stereoWidth : club.stereoWidth, monoSum: false, crossfeedMode: 'off', crossfeedAmount: 0, airPreservation: 0.24, airCrossoverHz: 8000 },
          env: {
            lowCutHz: alt ? alt.lowCutHz : club.lowCutHz,
            highCutHz: alt ? alt.highCutHz : club.highCutHz,
            colorationBands: alt ? alt.colorationBands : club.colorationBands,
            earlyReflectionGain: alt ? alt.earlyReflectionGain : club.earlyReflectionGain,
            earlyReflectionDelaysMs: club.earlyReflectionDelaysMs,
            lateReverbGain: alt ? alt.lateReverbGain : club.lateReverbGain,
            rt60Sec: alt ? alt.rt60Sec : club.rt60Sec,
            dampingHz: alt ? alt.dampingHz : club.dampingHz,
            microDriverDrive: 0,
            monoLowHz: alt ? (alt.monoLowHz ?? 0) : (club.monoLowHz ?? 0)
          },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
    };
    send('primary');
    for (let b = 0; b < 40; b++) {
      if (b === 15) send('secondary');
      if (b === 30) send('primary');
      const off = b * 128;
      proc.process(
        [[sine.subarray(off, off + 128), sine.subarray(off, off + 128)]],
        [[outL.subarray(off, off + 128), outR.subarray(off, off + 128)]]
      );
    }
    let maxDelta = 0;
    for (let i = 1; i < total; i++) {
      maxDelta = Math.max(maxDelta, Math.abs(outL[i] - outL[i - 1]), Math.abs(outR[i] - outR[i - 1]));
    }
    expect(maxDelta).toBeLessThan(0.08);
  });

  it('survives rapid randomized parameter fuzzing with zero NaN, Infinity, or denormals', () => {
    const modes = ['phase-safe', 'ms-contour', 'natural', 'off'];
    const filterTypes = ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass', 'notch'];

    for (const sr of SAMPLE_RATES) {
      const rand = makePrng(sr);
      const { proc } = createProductionProcessor(sr);
      const block = 128;
      const inL = new Float32Array(block);
      const inR = new Float32Array(block);
      const outL = new Float32Array(block);
      const outR = new Float32Array(block);

      for (let step = 0; step < 120; step++) {
        const bandCount = Math.floor(rand() * 8);
        const calBands = Array.from({ length: bandCount }, () => ({
          type: filterTypes[Math.floor(rand() * filterTypes.length)],
          freq: 20 + rand() * 19500,
          gainDb: (rand() - 0.5) * 32,
          q: 0.15 + rand() * 10
        }));
        const spCount = [2, 6, 8, 12][Math.floor(rand() * 4)];

        proc.handleMessage({
          type: 'setConfig',
          payload: {
            calBands,
            room: {
              enabled: rand() > 0.3,
              earlyReflections: rand() * 1.5,
              roomAmbience: rand() * 1.5,
              stereoWidth: rand() * 1.5,
              monoSum: rand() > 0.8,
              crossfeedMode: modes[Math.floor(rand() * modes.length)],
              crossfeedAmount: rand(),
              airPreservation: rand(),
              airCrossoverHz: 3500 + rand() * 11000
            },
            env: {
              lowCutHz: 20 + rand() * 400,
              highCutHz: 6000 + rand() * 14000,
              colorationBands: [],
              earlyReflectionGain: rand() * 0.6,
              lateReverbGain: rand() * 0.4,
              rt60Sec: 0.12 + rand() * 2.0,
              dampingHz: 1500 + rand() * 9000
            },
            speakers: Array.from({ length: spCount }, (_, i) => ({
              active: rand() > 0.15,
              channelIndex: i,
              isLfe: i === 3,
              userGain: 0.2 + rand() * 1.3,
              leftGain: rand(),
              rightGain: rand(),
              leftDelayMs: rand() * 1.2,
              rightDelayMs: rand() * 1.2,
              torsoDelayMs: 0.4 + rand() * 1.2,
              torsoGain: rand() * 0.3,
              shadowFreqHz: 1500 + rand() * 2000,
              leftShadowDb: -rand() * 10,
              rightShadowDb: -rand() * 10,
              pinnaNotch1FreqHz: 5500 + rand() * 5000,
              pinnaNotch1GainDb: -rand() * 10,
              pinnaNotch2FreqHz: 9500 + rand() * 5000,
              pinnaNotch2GainDb: -rand() * 8,
              frontBackPresenceDb: (rand() - 0.5) * 4
            })),
            protection: {
              headroomDb: -rand() * 12,
              outputTrimDb: (rand() - 0.5) * 12,
              limiterEnabled: true,
              limiterCeilingDb: -0.1 - rand() * 2.0,
              loudnessMatchedBypass: rand() > 0.5,
              bypassed: rand() > 0.85
            }
          }
        });

        // Mix active noise and occasional silence to exercise denormal paths
        const isSilent = step % 6 === 5;
        for (let i = 0; i < block; i++) {
          inL[i] = isSilent ? 0 : (rand() - 0.5) * 2.4;
          inR[i] = isSilent ? 0 : (rand() - 0.5) * 2.4;
        }
        proc.process([[inL, inR]], [[outL, outR]]);

        for (let i = 0; i < block; i++) {
          expect(Number.isFinite(outL[i])).toBe(true);
          expect(Number.isFinite(outR[i])).toBe(true);
          // Assert zero denormal/subnormal spikes
          expect(outL[i] === 0 || Math.abs(outL[i]) >= 1e-25).toBe(true);
          expect(outR[i] === 0 || Math.abs(outR[i]) >= 1e-25).toBe(true);
        }
      }
    }
  });

  it('applies linear Global Output Tilt (±3.0 dB/oct @ 1 kHz), Per-Speaker Trim (±3.0 dB), and populates channelLevelsDb with 0.000% THD', () => {
    const sr = 48000;
    const N = 8192;
    const kFund = 170; // exact bin ~996 Hz for zero-leakage THD
    const measureTiltGain = (tiltDb: number, freqHz: number, speakerTrimDb = 0) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            environmentId: 'studio-mastering',
            studioSpeakerId: 'nearfields',
            venueMode: 'primary',
            earlyReflections: 0,
            roomAmbience: 0,
            stereoWidth: 1,
            monoSum: false,
            crossfeedMode: 'off',
            crossfeedAmount: 0,
            airPreservation: 0,
            airCrossoverHz: 8000,
            speakerTrimDb,
            outputTiltDb: tiltDb
          },
          env: {
            lowCutHz: 20,
            highCutHz: 20000,
            colorationBands: [],
            earlyReflectionGain: 0,
            earlyReflectionDelaysMs: [5, 8, 12, 16, 20, 25],
            lateReverbGain: 0,
            rt60Sec: 0.21,
            dampingHz: 8500,
            microDriverDrive: 0,
            monoLowHz: 0,
            makeupGainDb: 0
          },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const sig = new Float32Array(N * 2);
      const amp = Math.pow(10, -6 / 20);
      for (let i = 0; i < sig.length; i++) sig[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
      const out = runSignal(proc, sig, sig);
      const inDb = 20 * Math.log10(amp / Math.SQRT2);
      const outDb = rmsDb(out.outL, N);

      // Compute coherent harmonic distortion when freq is exact bin
      let thdPct = 0;
      if (Math.abs(freqHz - (kFund * sr) / N) < 0.01) {
        let fund = 0;
        let harm = 0;
        for (let h = 1; h <= 7; h++) {
          const hk = kFund * h;
          let re = 0;
          let im = 0;
          for (let i = 0; i < N; i++) {
            const ang = (2 * Math.PI * hk * i) / N;
            const s = out.outL[N + i];
            re += s * Math.cos(ang);
            im -= s * Math.sin(ang);
          }
          const p = re * re + im * im;
          if (h === 1) fund = p;
          else harm += p;
        }
        thdPct = Math.sqrt(harm / Math.max(1e-20, fund)) * 100;
      }
      return { gainDb: outDb - inDb, thdPct };
    };

    const f1k = (kFund * sr) / N;

    // 1) Neutral 0.0 dB tilt & 0.0 dB speaker trim -> transparent (within ±0.05 dB) & 0.000% THD
    const n100 = measureTiltGain(0, 100);
    const n1k = measureTiltGain(0, f1k);
    const n10k = measureTiltGain(0, 10000);
    expect(Math.abs(n100.gainDb)).toBeLessThan(0.1);
    expect(Math.abs(n1k.gainDb)).toBeLessThan(0.05);
    expect(Math.abs(n10k.gainDb)).toBeLessThan(0.05);
    expect(n1k.thdPct).toBeLessThan(0.001);

    // 2) +3.0 dB/oct Bright tilt -> 1 kHz pivot flat, lows cut, highs boosted, strictly linear
    const b100 = measureTiltGain(3.0, 100);
    const b1k = measureTiltGain(3.0, f1k);
    const b10k = measureTiltGain(3.0, 10000);
    expect(Math.abs(b1k.gainDb)).toBeLessThan(0.25);
    expect(b100.gainDb).toBeLessThan(-3.5);
    expect(b10k.gainDb).toBeGreaterThan(3.5);
    expect(b1k.thdPct).toBeLessThan(0.001);

    // 3) -3.0 dB/oct Warm tilt -> opposing lows boosted, highs cut, 1 kHz pivot flat
    const w100 = measureTiltGain(-3.0, 100);
    const w1k = measureTiltGain(-3.0, f1k);
    const w10k = measureTiltGain(-3.0, 10000);
    expect(Math.abs(w1k.gainDb)).toBeLessThan(0.25);
    expect(w100.gainDb).toBeGreaterThan(3.5);
    expect(w10k.gainDb).toBeLessThan(-3.5);
    expect(w1k.thdPct).toBeLessThan(0.001);

    // 4) Per-Speaker Level Trim (±3.0 dB) exact gain delta & 0.000% THD
    const tPlus = measureTiltGain(0, f1k, 3.0);
    const tMinus = measureTiltGain(0, f1k, -3.0);
    expect(tPlus.gainDb).toBeCloseTo(3.0, 1);
    expect(tMinus.gainDb).toBeCloseTo(-3.0, 1);
    expect(tPlus.thdPct).toBeLessThan(0.001);
    expect(tMinus.thdPct).toBeLessThan(0.001);

    // 5) Live per-channel metering array (12 channels) populates finite active levels
    const { proc, meters } = createProductionProcessor(sr);
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: [],
        room: {
          enabled: true,
          environmentId: 'studio-british',
          studioSpeakerId: 'nearfields',
          earlyReflections: 0,
          roomAmbience: 0,
          stereoWidth: 1,
          monoSum: false,
          crossfeedMode: 'off',
          crossfeedAmount: 0,
          airPreservation: 0,
          airCrossoverHz: 8000,
          speakerTrimDb: 0,
          outputTiltDb: 0
        },
        env: {
          lowCutHz: 20,
          highCutHz: 20000,
          colorationBands: [],
          earlyReflectionGain: 0,
          earlyReflectionDelaysMs: [5, 8, 12, 16, 20, 25],
          lateReverbGain: 0,
          rt60Sec: 0.28,
          dampingHz: 6000,
          microDriverDrive: 0,
          monoLowHz: 0,
          makeupGainDb: 0
        },
        protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
      }
    });
    const tone = new Float32Array(4096);
    for (let i = 0; i < tone.length; i++) tone[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
    runSignal(proc, tone, tone);
    const meterPayload = meters[meters.length - 1];
    expect(meterPayload?.channelLevelsDb?.length).toBe(12);
    expect(meterPayload!.channelLevelsDb![0]).toBeGreaterThan(-10);
    expect(meterPayload!.channelLevelsDb![1]).toBeGreaterThan(-10);
  });

  it('applies L/R Balance Trim (±2.0 dB) with 0.000% THD, reports L/R peaks & phase correlation, and keeps VST3 export-bypass parity', () => {
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const sr = 48000;
    const N = 8192;
    const kFund = 170;
    const f1k = (kFund * sr) / N;

    const runBalance = (balanceDb: number, invertR = false) => {
      const { proc, meters } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: false,
            environmentId: 'studio-mastering',
            studioSpeakerId: 'nearfields',
            venueMode: 'primary',
            earlyReflections: 0,
            roomAmbience: 0,
            stereoWidth: 1,
            monoSum: false,
            crossfeedMode: 'off',
            crossfeedAmount: 0,
            airPreservation: 0,
            airCrossoverHz: 8000,
            speakerTrimDb: 0,
            outputTiltDb: 0
          },
          env: {
            lowCutHz: 20,
            highCutHz: 20000,
            colorationBands: [],
            earlyReflectionGain: 0,
            earlyReflectionDelaysMs: [5, 8, 12, 16, 20, 25],
            lateReverbGain: 0,
            rt60Sec: 0.21,
            dampingHz: 8500,
            microDriverDrive: 0,
            monoLowHz: 0,
            makeupGainDb: 0
          },
          protection: {
            headroomDb: 0,
            outputTrimDb: 0,
            balanceDb,
            limiterEnabled: false,
            bypassed: false
          }
        }
      });

      const amp = 0.5;
      const sigL = new Float32Array(N * 2);
      const sigR = new Float32Array(N * 2);
      for (let i = 0; i < sigL.length; i++) {
        const v = Math.sin((2 * Math.PI * f1k * i) / sr) * amp;
        sigL[i] = v;
        sigR[i] = invertR ? -v : v;
      }
      const out = runSignal(proc, sigL, sigR);
      const lDb = rmsDb(out.outL, N);
      const rDb = rmsDb(out.outR, N);
      const inDb = 20 * Math.log10(amp / Math.SQRT2);

      let fund = 0;
      let harm = 0;
      for (let h = 1; h <= 7; h++) {
        const hk = kFund * h;
        let re = 0;
        let im = 0;
        for (let i = 0; i < N; i++) {
          const ang = (2 * Math.PI * hk * i) / N;
          const s = out.outR[N + i];
          re += s * Math.cos(ang);
          im -= s * Math.sin(ang);
        }
        const p = re * re + im * im;
        if (h === 1) fund = p;
        else harm += p;
      }
      const thdPct = Math.sqrt(harm / Math.max(1e-20, fund)) * 100;
      return {
        lGainDb: lDb - inDb,
        rGainDb: rDb - inDb,
        diffDb: rDb - lDb,
        thdPct,
        lastMeter: meters[meters.length - 1]
      };
    };

    const center = runBalance(0);
    expect(Math.abs(center.lGainDb)).toBeLessThan(0.02);
    expect(Math.abs(center.rGainDb)).toBeLessThan(0.02);
    expect(Math.abs(center.diffDb)).toBeLessThan(0.02);
    expect(center.thdPct).toBeLessThan(0.001);
    expect(center.lastMeter.phaseCorrelation).toBeGreaterThan(0.99);
    expect(center.lastMeter.outPeakLDb).toBeGreaterThan(-7);
    expect(center.lastMeter.outPeakRDb).toBeGreaterThan(-7);

    const rightHot = runBalance(2.0);
    expect(rightHot.diffDb).toBeCloseTo(2.0, 1);
    expect(rightHot.thdPct).toBeLessThan(0.001);

    const leftHot = runBalance(-2.0);
    expect(leftHot.diffDb).toBeCloseTo(-2.0, 1);
    expect(leftHot.thdPct).toBeLessThan(0.001);

    const outOfPhase = runBalance(0, true);
    expect(outOfPhase.lastMeter.phaseCorrelation).toBeLessThan(-0.99);

    // Static C++20 parity verification: hidden autoBypassOnExport removed, manual bypass & IR wiring intact
    const cppPath = path.resolve(process.cwd(), 'vst3/Source/PluginProcessor.cpp');
    const cppSrc = fs.readFileSync(cppPath, 'utf8');
    expect(cppSrc).not.toContain('autoBypassOnExport');
    expect(cppSrc).not.toContain('isNonRealtime');
    expect(cppSrc).toContain('"bypassed"');
    expect(cppSrc).toContain('loadCustomHRIRFile');
    expect(cppSrc).toContain('clearCustomHRIRFile');
    expect(cppSrc).toContain('setValueNotifyingHost(1.0f)');
    expect(cppSrc).toContain('"balanceDb"');
    expect(cppSrc).toContain('room.processBalance(wetL, wetR);');
  });

  it('verifies High-Q Detail Depth, decoupled Room Tone (0-100%), Single-Center 1-SPK mode, and C++20 parity', () => {
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const envs = require('../../shared/environments.json') as Array<{
      id: string;
      lowCutHz: number;
      highCutHz: number;
      rt60Sec: number;
      lowRt60Sec?: number;
      earlyReflectionGain: number;
      earlyReflectionDelaysMs: number[];
      lateReverbGain: number;
      dampingHz: number;
      stereoWidth: number;
      colorationBands: EQBand[];
    }>;
    const sr = 48000;
    const N = 8192;

    // 1) High-Q Detail Depth: halves gain on Q >= 2.5 && freq >= 2000 Hz without altering broad bands
    const testBands: EQBand[] = [
      { id: 'b1', enabled: true, type: 'lowshelf', freq: 100, gainDb: 6, q: 0.71 },
      { id: 'b2', enabled: true, type: 'peaking', freq: 800, gainDb: -3, q: 1.0 },
      { id: 'b3', enabled: true, type: 'peaking', freq: 6000, gainDb: 6, q: 4.0 }
    ];
    const measureEqFreq = (detailDepth: number | undefined, freqHz: number) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: testBands,
          ...(detailDepth !== undefined ? { detailDepth } : {}),
          room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0 },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const sig = new Float32Array(N * 2);
      const amp = 0.25;
      for (let i = 0; i < sig.length; i++) sig[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
      const out = runSignal(proc, sig, sig);
      return rmsDb(out.outL, N) - 20 * Math.log10(amp / Math.SQRT2);
    };

    // detailDepth = 1.0 is bit-identical to default omitted parameter
    for (const f of [100, 800, 6000]) {
      expect(Math.abs(measureEqFreq(1.0, f) - measureEqFreq(undefined, f))).toBeLessThan(0.001);
    }
    // detailDepth = 0.5 halves 6 kHz high-Q band (+6 -> +3 dB) while leaving 100 Hz & 800 Hz untouched
    const g100Full = measureEqFreq(1.0, 100);
    const g800Full = measureEqFreq(1.0, 800);
    const g6kFull = measureEqFreq(1.0, 6000);
    const g100Half = measureEqFreq(0.5, 100);
    const g800Half = measureEqFreq(0.5, 800);
    const g6kHalf = measureEqFreq(0.5, 6000);
    expect(Math.abs(g100Half - g100Full)).toBeLessThan(0.05);
    expect(Math.abs(g800Half - g800Full)).toBeLessThan(0.05);
    expect(g6kFull).toBeCloseTo(6.0, 1);
    expect(g6kHalf).toBeCloseTo(3.0, 1);

    // Matches UI evaluateChainResponse within ±0.1 dB
    const uiHalf = evaluateChainResponse(testBands, [100, 800, 6000], sr, 1.0, 0.5).magDb;
    expect(Math.abs(g100Half - uiHalf[0])).toBeLessThan(0.1);
    expect(Math.abs(g800Half - uiHalf[1])).toBeLessThan(0.1);
    expect(Math.abs(g6kHalf - uiHalf[2])).toBeLessThan(0.1);

    // 2) Decoupled Room Tone (0–100%): flattens room coloration while preserving FDN/ER tail energy & 0.000% studio THD
    const hatch = envs.find((e) => e.id === 'car-hatchback')!;
    const british = envs.find((e) => e.id === 'studio-british')!;
    const measureRoomColor = (env: typeof hatch, roomTone: number, freqHz: number) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            environmentId: env.id,
            earlyReflections: 0,
            roomAmbience: 0,
            roomTone,
            stereoWidth: 1,
            monoSum: false,
            crossfeedMode: 'off',
            crossfeedAmount: 0,
            airPreservation: 0,
            airCrossoverHz: 8000
          },
          env: { ...env, earlyReflectionGain: 0, lateReverbGain: 0, microDriverDrive: 0, makeupGainDb: 0 },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const sig = new Float32Array(N * 2);
      const amp = 0.25;
      for (let i = 0; i < sig.length; i++) sig[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
      const out = runSignal(proc, sig, sig);
      return rmsDb(out.outL, N) - 20 * Math.log10(amp / Math.SQRT2);
    };

    const hatch108Full = measureRoomColor(hatch, 1.0, 108);
    const hatch108Flat = measureRoomColor(hatch, 0.0, 108);
    expect(hatch108Full).toBeGreaterThan(3.5);
    expect(Math.abs(hatch108Flat)).toBeLessThan(0.5);

    // Tail energy (> 30 ms post-impulse) stays intact when roomTone = 0.0
    const measureTailRmsDb = (env: typeof british, roomTone: number, singleCenter = false) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            environmentId: env.id,
            earlyReflections: 1.0,
            roomAmbience: 1.0,
            roomTone,
            stereoWidth: 1.0,
            monoSum: false,
            crossfeedMode: 'phase-safe',
            crossfeedAmount: 0.8,
            airPreservation: 0.2,
            airCrossoverHz: 8000
          },
          env: { ...env, makeupGainDb: 0 },
          monitor: { singleCenterSpeaker: singleCenter },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const impL = new Float32Array(sr / 2);
      const impR = new Float32Array(sr / 2);
      impL[256] = 1.0;
      impR[256] = 0.0; // asymmetric to confirm room reflections run cleanly
      const out = runSignal(proc, impL, impR);
      return rmsDb(out.outL, Math.round(sr * 0.03));
    };

    const tailFull = measureTailRmsDb(british, 1.0);
    const tailFlat = measureTailRmsDb(british, 0.0);
    // 1-sample Dirac tail RMS over 0.5 s window is ~ -85 dBFS (well above digital silence)
    expect(tailFlat).toBeGreaterThan(-95);
    expect(Math.abs(tailFlat - tailFull)).toBeLessThan(2.0);

    // 3) True Single-Center Virtual Speaker (1-SPK): 1.000 mono correlation, zero ITD comb notch, room tail retained
    const rand = makePrng(42);
    const pL = new Float32Array(sr);
    const pR = new Float32Array(sr);
    for (let i = 0; i < sr; i++) {
      pL[i] = (rand() - 0.5) * 0.4;
      pR[i] = (rand() - 0.5) * 0.4;
    }
    const { proc: p1spk } = createProductionProcessor(sr);
    p1spk.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: [],
        room: {
          enabled: true,
          environmentId: british.id,
          earlyReflections: 0.9,
          roomAmbience: 0.85,
          roomTone: 1.0,
          stereoWidth: 1.0,
          monoSum: false,
          crossfeedMode: 'phase-safe',
          crossfeedAmount: 0.8,
          airPreservation: 0.72,
          airCrossoverHz: 8000
        },
        env: { ...british, makeupGainDb: 0 },
        monitor: { singleCenterSpeaker: true },
        protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
      }
    });
    const out1spk = runSignal(p1spk, pL, pR);
    let num = 0, dL = 0, dR = 0;
    for (let i = sr / 4; i < sr; i++) {
      num += out1spk.outL[i] * out1spk.outR[i];
      dL += out1spk.outL[i] * out1spk.outL[i];
      dR += out1spk.outR[i] * out1spk.outR[i];
    }
    const corr = num / Math.sqrt(dL * dR);
    expect(corr).toBeGreaterThanOrEqual(0.9999);
    expect(measureTailRmsDb(british, 1.0, true)).toBeGreaterThan(-95);

    // Zero ITD comb filtering at 1785 Hz / 5357 Hz vs crossfeedMode: 'off'
    const measureComb = (cfMode: string, freqHz: number) => {
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: [],
          room: {
            enabled: true,
            environmentId: british.id,
            earlyReflections: 0,
            roomAmbience: 0,
            roomTone: 1.0,
            stereoWidth: 1.0,
            monoSum: false,
            crossfeedMode: cfMode,
            crossfeedAmount: cfMode === 'off' ? 0 : 0.8,
            airPreservation: 0,
            airCrossoverHz: 8000
          },
          env: { ...british, earlyReflectionGain: 0, lateReverbGain: 0, makeupGainDb: 0 },
          monitor: { singleCenterSpeaker: true },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const sig = new Float32Array(N * 2);
      for (let i = 0; i < sig.length; i++) sig[i] = Math.sin((2 * Math.PI * freqHz * i) / sr) * 0.25;
      const out = runSignal(proc, sig, sig);
      return rmsDb(out.outL, N);
    };
    for (const f of [1785, 5357]) {
      expect(Math.abs(measureComb('natural', f) - measureComb('off', f))).toBeLessThan(0.1);
      expect(Math.abs(measureComb('phase-safe', f) - measureComb('off', f))).toBeLessThan(0.1);
    }

    // 4) Static C++20 parity verification
    const cppPath = path.resolve(process.cwd(), 'vst3/Source/PluginProcessor.cpp');
    const cppSrc = fs.readFileSync(cppPath, 'utf8');
    expect(cppSrc).toContain('"detailDepth"');
    expect(cppSrc).toContain('"roomTone"');
    expect(cppSrc).toContain('"monitorSingleCenter"');

    const bqPath = path.resolve(process.cwd(), 'vst3/Source/DSP/BiquadChain.h');
    const bqSrc = fs.readFileSync(bqPath, 'utf8');
    expect(bqSrc).toContain('band.q >= 2.5 && band.freq >= 2000.0');
  });

  it('sequential environment switching on a single processor matches standalone acousticAudit deltas within ±0.1 dB', () => {
    const envs = environmentsJson as EnvironmentPreset[];
    const speakers = studioSpeakersJson as StudioSpeakerProfile[];
    const sr = 48000;
    const totalLen = sr * 2;
    const winStart = sr / 2;
    const fftSize = 65536;

    const mkPink = (seed: number, amp = 0.25) => {
      let s = seed >>> 0;
      const rng = () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2147483648 - 1;
      };
      const buf = new Float32Array(totalLen);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < totalLen; i++) {
        const w = rng();
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        buf[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11 * amp;
        b6 = w * 0.115926;
      }
      return buf;
    };

    const fft = (re: Float64Array, im: Float64Array) => {
      const n = re.length;
      for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
          const tr = re[i]; re[i] = re[j]; re[j] = tr;
          const ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
      }
      for (let len = 2; len <= n; len <<= 1) {
        const half = len >> 1;
        const ang = (-2 * Math.PI) / len;
        const wRe = Math.cos(ang);
        const wIm = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
          let cRe = 1;
          let cIm = 0;
          for (let j = 0; j < half; j++) {
            const uRe = re[i + j];
            const uIm = im[i + j];
            const vRe = re[i + j + half] * cRe - im[i + j + half] * cIm;
            const vIm = re[i + j + half] * cIm + im[i + j + half] * cRe;
            re[i + j] = uRe + vRe;
            im[i + j] = uIm + vIm;
            re[i + j + half] = uRe - vRe;
            im[i + j + half] = uIm - vIm;
            const nRe = cRe * wRe - cIm * wIm;
            cIm = cRe * wIm + cIm * wRe;
            cRe = nRe;
          }
        }
      }
    };

    const probeBands: Array<[string, number, number]> = [
      ['Sub', 30, 60],
      ['Mid', 500, 2000],
      ['Air', 6000, 16000]
    ];

    const measureBandsDb = (L: Float32Array, R: Float32Array) => {
      const reL = new Float64Array(fftSize);
      const imL = new Float64Array(fftSize);
      const reR = new Float64Array(fftSize);
      const imR = new Float64Array(fftSize);
      for (let i = 0; i < fftSize; i++) {
        const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
        reL[i] = L[winStart + i] * w;
        reR[i] = R[winStart + i] * w;
      }
      fft(reL, imL);
      fft(reR, imR);
      return probeBands.map(([, lo, hi]) => {
        const k0 = Math.max(1, Math.floor((lo * fftSize) / sr));
        const k1 = Math.min(fftSize / 2 - 1, Math.ceil((hi * fftSize) / sr));
        let p = 0;
        for (let k = k0; k <= k1; k++) {
          p += reL[k] * reL[k] + imL[k] * imL[k] + reR[k] * reR[k] + imR[k] * imR[k];
        }
        return 10 * Math.log10(Math.max(1e-20, p / Math.max(1, k1 - k0 + 1)));
      });
    };

    const buildSwitchMsg = (envId: string, omitRoomTone = false) => {
      const env = envs.find((e) => e.id === envId)!;
      const isStudio = env.category === 'studios';
      const sp = isStudio ? speakers.find((s) => s.id === 'nearfields')! : null;
      const effEnv = sp
        ? {
            ...env,
            lowCutHz: sp.lowCutHz,
            highCutHz: sp.highCutHz,
            colorationBands: [...env.colorationBands, ...sp.colorationBands].slice(0, 8),
            microDriverDrive: 0,
            monoLowHz: 0,
            makeupGainDb: (env.makeupGainDb ?? 0) + (sp.makeupGainDb ?? 0)
          }
        : { ...env, makeupGainDb: env.makeupGainDb ?? 0 };
      const spId = sp ? sp.id : 'nearfields';
      const roomPayload: Record<string, unknown> = {
        enabled: true,
        environmentId: env.id,
        studioSpeakerId: spId,
        venueMode: 'primary',
        earlyReflections: 0.9,
        roomAmbience: 0.85,
        stereoWidth: sp ? sp.stereoWidth : env.stereoWidth,
        monoSum: sp ? sp.monoSum : env.monoSum,
        crossfeedMode: 'phase-safe',
        crossfeedAmount: 0.5,
        crossfeedGeometryScale: getCrossfeedGeometryScale(env.id, spId, 'primary'),
        airPreservation: env.defaultAirPreservation,
        airCrossoverHz: 8000,
        useStudioBRIR: false
      };
      if (!omitRoomTone) {
        roomPayload.roomTone = 1.0;
      }
      return {
        type: 'setConfig',
        payload: {
          calBands: [],
          detailDepth: 1.0,
          room: roomPayload,
          monitor: { singleCenterSpeaker: false },
          env: effEnv,
          protection: {
            headroomDb: 0,
            outputTrimDb: 0,
            limiterEnabled: false,
            limiterCeilingDb: -0.3,
            loudnessMatchedBypass: false,
            bypassed: false
          }
        }
      };
    };

    const pinkL = mkPink(1337, 0.25);
    const pinkR = mkPink(7331, 0.25);
    const dryBands = measureBandsDb(pinkL, pinkR);

    const { proc: sharedProc } = createProductionProcessor(sr);
    const sequence: Array<{ envId: string; omitRoomTone?: boolean }> = [
      { envId: 'studio-british' },
      { envId: 'phone-budget-mono', omitRoomTone: true },
      { envId: 'venue-club-pa' },
      { envId: 'cafe-ceiling' },
      { envId: 'studio-british' }
    ];

    const measuredById: Record<string, { sub: number; mid: number; air: number }> = {};
    for (const step of sequence) {
      const msg = buildSwitchMsg(step.envId, step.omitRoomTone);
      sharedProc.handleMessage(msg);
      const seqOut = runSignal(sharedProc, pinkL, pinkR);
      const seqBands = measureBandsDb(seqOut.outL, seqOut.outR).map((v, i) => v - dryBands[i]);

      const { proc: freshProc } = createProductionProcessor(sr);
      freshProc.handleMessage(msg);
      const freshOut = runSignal(freshProc, pinkL, pinkR);
      const freshBands = measureBandsDb(freshOut.outL, freshOut.outR).map((v, i) => v - dryBands[i]);

      expect(Math.abs(seqBands[0] - freshBands[0]), `${step.envId} Sub delta`).toBeLessThanOrEqual(0.1);
      expect(Math.abs(seqBands[1] - freshBands[1]), `${step.envId} Mid delta`).toBeLessThanOrEqual(0.1);
      expect(Math.abs(seqBands[2] - freshBands[2]), `${step.envId} Air delta`).toBeLessThanOrEqual(0.1);

      measuredById[step.envId] = {
        sub: seqBands[0],
        mid: seqBands[1],
        air: seqBands[2]
      };
    }

    // Confirm real spectral contrast across all 4 contrasting environments
    expect(measuredById['phone-budget-mono'].sub).toBeLessThan(-20);
    expect(measuredById['venue-club-pa'].sub).toBeGreaterThan(1.5);
    expect(measuredById['cafe-ceiling'].air).toBeLessThan(-3.5);
    expect(measuredById['studio-british'].air).toBeGreaterThan(-1.0);
  });

  it('normalizePersistedState restores roomTone=1.0 and migrates legacy snapshots safely', () => {
    const legacySnapshot = {
      selectedHeadphoneId: 'sennheiser-hd-600',
      customProfiles: [],
      activeBands: [],
      correctionDepth: 1.0,
      targetCurve: 'diffuse-field',
      unitTrim: { bassDb: 0, midDb: 0, trebleDb: 0 },
      room: {
        enabled: true,
        environmentId: 'studio-main',
        roomAmbience: 0.85,
        earlyReflections: 0.9,
        stereoWidth: 1.12,
        monoSum: false,
        crossfeedMode: 'phase-safe',
        crossfeedAmount: 0.42,
        airPreservation: 0.64,
        airCrossoverHz: 8000
      }
    } as unknown as Partial<DSPState>;

    const normalized = normalizePersistedState(legacySnapshot);
    expect(normalized.room.roomTone).toBe(1.0);
    expect(normalized.detailDepth).toBe(1.0);
    expect(normalized.room.environmentId).toBe('studio-la-pop');
    expect(normalized.room.studioSpeakerId).toBe('flush-mains');
    expect(normalized.room.venueMode).toBe('primary');
    expect(normalized.monitor.mono).toBe(false);
    expect(normalized.monitor.singleCenterSpeaker).toBe(false);
    expect(normalized.unitTrim.balanceDb).toBe(0);
    expect(normalized.room.outputTiltDb).toBe(0);
  });

  it('K-weighted Studio BRIR loader preserves 4ch True-Stereo order, resamples 44.1->48 kHz, level-matches ±0.25 dB, and bypasses synthetic crossfeed & 1-SPK', async () => {
    const sr = 48000;
    const makeKWeightBq = (type: 'highshelf' | 'highpass', freq: number, gainDb: number, q: number) => {
      const w0 = (2 * Math.PI * freq) / sr;
      const c = Math.cos(w0);
      const s = Math.sin(w0);
      const a = s / (2 * q);
      const A = Math.pow(10, gainDb / 40);
      let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
      if (type === 'highshelf') {
        const sq = 2 * Math.sqrt(A) * a;
        b0 = A * (A + 1 + (A - 1) * c + sq);
        b1 = -2 * A * (A - 1 + (A + 1) * c);
        b2 = A * (A + 1 + (A - 1) * c - sq);
        a0 = A + 1 - (A - 1) * c + sq;
        a1 = 2 * (A - 1 - (A + 1) * c);
        a2 = A + 1 - (A - 1) * c - sq;
      } else {
        b0 = (1 + c) * 0.5;
        b1 = -(1 + c);
        b2 = b0;
        a0 = 1 + a;
        a1 = -2 * c;
        a2 = 1 - a;
      }
      return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, z1: 0, z2: 0 };
    };
    const kWeightedDb = (L: Float32Array, R: Float32Array, start: number) => {
      const pL = makeKWeightBq('highshelf', 1681, 4.0, 0.71);
      const hL = makeKWeightBq('highpass', 38, 0, 0.5);
      const pR = makeKWeightBq('highshelf', 1681, 4.0, 0.71);
      const hR = makeKWeightBq('highpass', 38, 0, 0.5);
      const step = (bq: ReturnType<typeof makeKWeightBq>, x: number) => {
        const y = bq.b0 * x + bq.z1;
        bq.z1 = bq.b1 * x - bq.a1 * y + bq.z2;
        bq.z2 = bq.b2 * x - bq.a2 * y;
        return y;
      };
      let sum = 0;
      for (let i = 0; i < L.length; i++) {
        const kl = step(hL, step(pL, L[i]));
        const kr = step(hR, step(pR, R[i]));
        if (i >= start) sum += kl * kl + kr * kr;
      }
      return 10 * Math.log10(Math.max(1e-20, sum / (2 * (L.length - start))));
    };

    const pinkL = makeDeterministicPinkNoise(sr * 2, 1337);
    const pinkR = makeDeterministicPinkNoise(sr * 2, 7331);
    const dryDb = kWeightedDb(pinkL, pinkR, sr / 2);

    // 1) Synthetic 4ch True-Stereo Control Room BRIR matches dry pink noise within ±0.25 dB K-weighted
    const demoBrir = generateSyntheticStudioBRIR('Demo', sr);
    expect(demoBrir.channels).toBe(4);
    const { proc: pDemo } = createProductionProcessor(sr);
    pDemo.handleMessage({
      type: 'setStudioBRIR',
      payload: {
        leftTaps: demoBrir.leftTaps,
        rightTaps: demoBrir.rightTaps,
        lrTaps: demoBrir.lrTaps,
        rlTaps: demoBrir.rlTaps,
        enabled: true
      }
    });
    pDemo.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: [],
        room: {
          enabled: true,
          useStudioBRIR: true,
          brirWetMix: 1.0,
          brirApplySpeakerTone: false,
          crossfeedMode: 'natural',
          crossfeedAmount: 0.9,
          airPreservation: 0.7,
          stereoWidth: 0.25
        },
        env: { lowCutHz: 30, highCutHz: 20000, colorationBands: [], makeupGainDb: 4.5 },
        monitor: { singleCenterSpeaker: true },
        protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
      }
    });
    const outDemo = runSignal(pDemo, pinkL, pinkR);
    const deltaDemo = kWeightedDb(outDemo.outL, outDemo.outR, sr / 2) - dryDb;
    expect(Math.abs(deltaDemo), `Demo BRIR K-weighted delta: ${deltaDemo.toFixed(3)} dB`).toBeLessThanOrEqual(0.25);

    // 2) Build a 44.1 kHz 4-channel IEEE Float32 WAV preserving distinct LL/LR/RL/RR routing
    const srcRate = 44100;
    const frames = 2048;
    const dataBytes = frames * 4 * 4;
    const wav = new ArrayBuffer(44 + dataBytes);
    const v = new DataView(wav);
    const ws = (off: number, s: string) => {
      for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
    };
    ws(0, 'RIFF');
    v.setUint32(4, 36 + dataBytes, true);
    ws(8, 'WAVE');
    ws(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 3, true); // IEEE float32
    v.setUint16(22, 4, true); // 4ch true-stereo
    v.setUint32(24, srcRate, true);
    v.setUint32(28, srcRate * 16, true);
    v.setUint16(32, 16, true);
    v.setUint16(34, 32, true);
    ws(36, 'data');
    v.setUint32(40, dataBytes, true);
    // Distinct LL (delay 0), LR (delay 40), RL (delay 0, 0), RR (delay 0, 1.0)
    v.setFloat32(44 + 0 * 16 + 0, 1.0, true);  // LL[0] = 1
    v.setFloat32(44 + 40 * 16 + 4, 0.5, true); // LR[40] = 0.5
    v.setFloat32(44 + 0 * 16 + 12, 1.0, true); // RR[0] = 1

    const parsed = await parseWavBRIRAsync('test-44k-4ch.wav', wav, sr);
    expect(parsed.error).toBeNull();
    expect(parsed.hrir).not.toBeNull();
    const h = parsed.hrir!;
    expect(h.channels).toBe(4);
    expect(h.sampleRate).toBe(sr);
    expect(h.leftTaps.length).toBeGreaterThan(frames);
    // Verify LL/LR/RL/RR order preserved after 44.1 -> 48 kHz resampling (LR peak near sample 44, RL strictly silent)
    let lrPeakIdx = 0;
    let lrPeak = 0;
    let rlMax = 0;
    for (let i = 0; i < h.lrTaps!.length; i++) {
      if (Math.abs(h.lrTaps![i]) > lrPeak) {
        lrPeak = Math.abs(h.lrTaps![i]);
        lrPeakIdx = i;
      }
      rlMax = Math.max(rlMax, Math.abs(h.rlTaps![i]));
    }
    expect(Math.abs(lrPeakIdx - Math.round((40 * sr) / srcRate))).toBeLessThanOrEqual(2);
    expect(lrPeak).toBeGreaterThan(0.2);
    expect(rlMax).toBeLessThan(1e-6);

    // 3) Confirm synthetic crossfeed & 1-SPK are bypassed when baked BRIR is active
    // Use pure identity LL=1, RR=1, LR=0, RL=0 so hard-left input MUST remain < -80 dB in Right
    const idLen = 512;
    const idMain = new Array<number>(idLen).fill(0);
    const idZero = new Array<number>(idLen).fill(0);
    idMain[0] = 1.0;
    const { proc: pBypass } = createProductionProcessor(sr);
    pBypass.handleMessage({
      type: 'setStudioBRIR',
      payload: { leftTaps: idMain, rightTaps: idMain, lrTaps: idZero, rlTaps: idZero, enabled: true }
    });
    pBypass.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: [],
        room: {
          enabled: true,
          useStudioBRIR: true,
          brirWetMix: 1.0,
          brirApplySpeakerTone: false,
          crossfeedMode: 'natural',
          crossfeedAmount: 0.95,
          airPreservation: 0.8,
          stereoWidth: 0.0
        },
        env: { lowCutHz: 30, highCutHz: 20000, colorationBands: [], makeupGainDb: 0 },
        monitor: { singleCenterSpeaker: true },
        protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
      }
    });
    const hardL = new Float32Array(8192);
    const silentR = new Float32Array(8192);
    for (let i = 0; i < hardL.length; i++) hardL[i] = Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.5;
    const bOut = runSignal(pBypass, hardL, silentR);
    expect(rmsDb(bOut.outR, 2048) - rmsDb(bOut.outL, 2048)).toBeLessThan(-80);
  });

  it('migrates b-and-k-tilt to harman-2018, preserves remaining targets, and migrates brirBypassTargetTilt', () => {
    const bkMigrated = normalizePersistedState({
      targetCurve: 'b-and-k-tilt' as unknown as TargetCurveId,
      room: {
        brirBypassTargetTilt: true
      } as unknown as DSPState['room']
    });
    expect(bkMigrated.targetCurve).toBe('harman-2018');
    expect(bkMigrated.room.brirForceDiffuseField).toBe(true);
    expect('brirBypassTargetTilt' in bkMigrated.room).toBe(false);

    for (const preserved of ['harman-2018', 'soundguys', 'studio-flat', 'diffuse-field'] as const) {
      const n = normalizePersistedState({ targetCurve: preserved });
      expect(n.targetCurve).toBe(preserved);
    }
  });

  it('scales target trims by correctionDepth so depth=0 yields 0 dB target trim gain across all non-Harman targets', () => {
    const sr = 48000;
    const testFreqs = [50, 120, 1000, 3000, 8000, 12000];
    const impL = new Float32Array(16384);
    const impR = new Float32Array(16384);
    impL[0] = 1.0;
    impR[0] = 1.0;

    for (const tid of ['soundguys', 'studio-flat', 'diffuse-field'] as const) {
      const bandsZero = buildTargetTrimBands(tid, 0.0);
      expect(bandsZero.every((b) => b.gainDb === 0)).toBe(true);

      const calBands = buildCalibrationChainBands(
        [{ id: 'hp1', enabled: true, type: 'lowshelf', freq: 105, gainDb: 5.5, q: 0.71 }],
        0.0,
        tid,
        { bassDb: 0, midDb: 0, trebleDb: 0 },
        false
      );
      const { proc } = createProductionProcessor(sr);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands,
          room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0, stereoWidth: 1, monoSum: false },
          protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
        }
      });
      const { outL } = runSignal(proc, impL, impR);
      for (const f of testFreqs) {
        expect(Math.abs(dftMagDb(outL, f, sr))).toBeLessThanOrEqual(0.05);
      }
    }
  });

  it('brirForceDiffuseField applies Diffuse Field trims (not empty array) scaled by correctionDepth', () => {
    const sr = 48000;
    const impL = new Float32Array(16384);
    const impR = new Float32Array(16384);
    impL[0] = 1.0;
    impR[0] = 1.0;

    const fullDf = buildCalibrationChainBands([], 1.0, 'harman-2018', { bassDb: 0, midDb: 0, trebleDb: 0 }, true);
    expect(fullDf).toHaveLength(3);
    expect(fullDf[0].freq).toBe(110);
    expect(fullDf[0].gainDb).toBeCloseTo(-5.8, 5);
    expect(fullDf[1].freq).toBe(3000);
    expect(fullDf[1].gainDb).toBeCloseTo(2.2, 5);
    expect(fullDf[2].freq).toBe(8000);
    expect(fullDf[2].gainDb).toBeCloseTo(1.2, 5);

    const halfDf = buildCalibrationChainBands([], 0.5, 'harman-2018', { bassDb: 0, midDb: 0, trebleDb: 0 }, true);
    expect(halfDf[0].gainDb).toBeCloseTo(-2.9, 5);
    expect(halfDf[1].gainDb).toBeCloseTo(1.1, 5);

    const { proc } = createProductionProcessor(sr);
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: fullDf,
        room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0, stereoWidth: 1, monoSum: false },
        protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
      }
    });
    const { outL } = runSignal(proc, impL, impR);
    expect(dftMagDb(outL, 50, sr)).toBeLessThan(-4.5);
    expect(dftMagDb(outL, 3000, sr)).toBeGreaterThan(1.8);
  });

  it('preserves 12-band preset + 3 target bands + 3 unit trims (18 total) without truncation', () => {
    expect(MAX_CAL_BANDS).toBe(24);
    const sr = 48000;
    const presetBands: EQBand[] = [
      { id: 'p1', enabled: true, type: 'lowshelf', freq: 80, gainDb: 3.0, q: 0.7 },
      { id: 'p2', enabled: true, type: 'peaking', freq: 140, gainDb: -1.5, q: 1.5 },
      { id: 'p3', enabled: true, type: 'peaking', freq: 260, gainDb: 0.8, q: 2.0 },
      { id: 'p4', enabled: true, type: 'peaking', freq: 450, gainDb: -0.9, q: 2.2 },
      { id: 'p5', enabled: true, type: 'peaking', freq: 720, gainDb: 1.1, q: 1.8 },
      { id: 'p6', enabled: true, type: 'peaking', freq: 1200, gainDb: -1.2, q: 2.1 },
      { id: 'p7', enabled: true, type: 'peaking', freq: 2100, gainDb: 1.4, q: 1.9 },
      { id: 'p8', enabled: true, type: 'peaking', freq: 3400, gainDb: -1.6, q: 2.0 },
      { id: 'p9', enabled: true, type: 'peaking', freq: 5200, gainDb: 0.9, q: 2.2 },
      { id: 'p10', enabled: true, type: 'peaking', freq: 6800, gainDb: -1.1, q: 2.0 },
      { id: 'p11', enabled: true, type: 'peaking', freq: 9200, gainDb: 1.3, q: 1.8 },
      { id: 'p12', enabled: true, type: 'highshelf', freq: 12000, gainDb: -1.5, q: 0.71 }
    ];
    const unitTrim = { bassDb: 2.0, midDb: -1.5, trebleDb: 1.8 };
    const calBands = buildCalibrationChainBands(presetBands, 1.0, 'diffuse-field', unitTrim, false);
    expect(calBands).toHaveLength(18);

    const impL = new Float32Array(16384);
    const impR = new Float32Array(16384);
    impL[0] = 1.0;
    impR[0] = 1.0;
    const { proc } = createProductionProcessor(sr);
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands,
        room: { enabled: false, crossfeedMode: 'off', crossfeedAmount: 0, stereoWidth: 1, monoSum: false },
        protection: { headroomDb: 0, outputTrimDb: 0, limiterEnabled: false, bypassed: false }
      }
    });
    const { outL } = runSignal(proc, impL, impR);
    const checkFreqs = [50, 115, 500, 1100, 3000, 5200, 8000, 12000];
    const expected = evaluateChainResponse(calBands, checkFreqs, sr, 1.0).magDb;
    checkFreqs.forEach((f, idx) => {
      expect(Math.abs(dftMagDb(outL, f, sr) - expected[idx])).toBeLessThanOrEqual(0.1);
    });
  });

  it('C++20 VST3 sources mirror 24-band cap, 4 target curves, and brirForceDiffuseField parity', () => {
    const fs = require('node:fs') as typeof import('node:fs');
    const biquadH = fs.readFileSync('vst3/Source/DSP/BiquadChain.h', 'utf8');
    const roomH = fs.readFileSync('vst3/Source/DSP/PhaseSafeRoomEngine.h', 'utf8');
    const procCpp = fs.readFileSync('vst3/Source/PluginProcessor.cpp', 'utf8');
    const edCpp = fs.readFileSync('vst3/Source/PluginEditor.cpp', 'utf8');

    expect(biquadH).toContain('kMaxBands = 24');
    expect(roomH).toContain('enum class TargetCurveId');
    expect(roomH).toContain('getTargetCurveTrimBands');
    expect(roomH).toContain('120.0, -1.6, 0.71');
    expect(roomH).toContain('3000.0, -1.4, 1.20');
    expect(roomH).toContain('7500.0, 1.8, 0.71');
    expect(roomH).toContain('105.0, -5.0, 0.71');
    expect(roomH).toContain('6000.0, 0.8, 0.71');
    expect(roomH).toContain('110.0, -5.8, 0.71');
    expect(roomH).toContain('3000.0, 2.2, 1.20');
    expect(roomH).toContain('8000.0, 1.2, 0.71');
    expect(roomH).not.toContain('280.0, 2.8');

    expect(procCpp).toContain('juce::ParameterID("targetCurve", 1)');
    expect(procCpp).toContain('juce::ParameterID("brirForceDiffuseField", 1)');
    expect(procCpp).toContain('buildEffectiveBands');
    expect(edCpp).toContain('"targetCurve"');
    expect(edCpp).toContain('"brirForceDiffuseField"');
  });
});
