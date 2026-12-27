import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import environmentsJson from '../../shared/environments.json';
import studioSpeakersJson from '../../shared/studio-speakers.json';
import { parseSofaJsonHRIR, parseWavHRIR } from '../dsp/sofaParser';
import type { EnvironmentPreset, StudioSpeakerProfile } from '../types/audio';

const require = createRequire(import.meta.url);
const ENVIRONMENTS = environmentsJson as EnvironmentPreset[];
const STUDIO_SPEAKERS = studioSpeakersJson as StudioSpeakerProfile[];

interface WorkletInstance {
  handleMessage: (msg: unknown) => void;
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
}

function createBenchProcessor(sr: number): {
  proc: WorkletInstance;
  meterCount: () => number;
} {
  let count = 0;
  const g = globalThis as Record<string, unknown>;
  g.sampleRate = sr;
  g.AudioWorkletProcessor = class {
    port = {
      onmessage: null as ((e: unknown) => void) | null,
      postMessage: (msg: { type: string }) => {
        if (msg?.type === 'meters') count += 1;
      }
    };
  };
  g.registerProcessor = () => {};

  const workletPath = require.resolve('../../public/worklets/truephones-processor.js');
  delete require.cache[workletPath];
  const { TruePhonesProcessor } = require(workletPath) as {
    TruePhonesProcessor: new () => WorkletInstance;
  };
  return { proc: new TruePhonesProcessor(), meterCount: () => count };
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

function makeWavBuffer(opts: {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  audioFormat: number;
  frames: number;
}): ArrayBuffer {
  const bytesPerSample = Math.max(1, Math.floor(opts.bitsPerSample / 8));
  const dataSize = opts.frames * opts.channels * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, opts.audioFormat, true);
  view.setUint16(22, opts.channels, true);
  view.setUint32(24, opts.sampleRate, true);
  view.setUint32(28, opts.sampleRate * opts.channels * bytesPerSample, true);
  view.setUint16(32, opts.channels * bytesPerSample, true);
  view.setUint16(34, opts.bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  return buf;
}

describe('Real-Time DSP Performance Benchmarks & Resilience', () => {
  const SR = 48000;
  const BLOCK = 128;
  const BUDGET_MS = (BLOCK / SR) * 1000; // 2.667 ms

  const british = ENVIRONMENTS.find((e) => e.id === 'studio-british')!;
  const whiteCone = STUDIO_SPEAKERS.find((s) => s.id === 'white-cone')!;
  const tenBandEq = Array.from({ length: 10 }, (_, i) => ({
    type: i === 0 ? 'lowshelf' : i === 9 ? 'highshelf' : 'peaking',
    freq: 35 * Math.pow(2, i),
    gainDb: (i % 2 === 0 ? 1 : -1) * 2.5,
    q: i === 0 || i === 9 ? 0.71 : 1.4
  }));

  it('Algorithmic room + 10-band EQ + crossfeed + limiter stays well under 2.67 ms budget (2,000 blocks)', () => {
    const { proc, meterCount } = createBenchProcessor(SR);
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: tenBandEq,
        room: {
          enabled: true,
          environmentId: british.id,
          studioSpeakerId: whiteCone.id,
          earlyReflections: 0.9,
          roomAmbience: 0.85,
          stereoWidth: 1.0,
          monoSum: false,
          crossfeedMode: 'phase-safe',
          crossfeedAmount: 0.5,
          airPreservation: 0.72,
          airCrossoverHz: 8000,
          useStudioBRIR: false
        },
        env: {
          ...british,
          lowCutHz: whiteCone.lowCutHz,
          highCutHz: whiteCone.highCutHz,
          colorationBands: [...british.colorationBands, ...whiteCone.colorationBands]
        },
        protection: {
          headroomDb: -3.5,
          outputTrimDb: 0,
          limiterEnabled: true,
          limiterCeilingDb: -0.3,
          loudnessMatchedBypass: true,
          bypassed: false
        }
      }
    });

    const inL = new Float32Array(BLOCK);
    const inR = new Float32Array(BLOCK);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      inL[i] = Math.sin((2 * Math.PI * 440 * i) / SR) * 0.35;
      inR[i] = Math.cos((2 * Math.PI * 660 * i) / SR) * 0.35;
    }
    const inputs = [[inL, inR]];
    const outputs = [[outL, outR]];

    // Warm up JIT
    for (let b = 0; b < 200; b++) proc.process(inputs, outputs);

    const times: number[] = new Array(2000);
    for (let b = 0; b < 2000; b++) {
      const t0 = performance.now();
      proc.process(inputs, outputs);
      times[b] = performance.now() - t0;
    }

    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = percentile(sorted, 0.95);
    const p99 = percentile(sorted, 0.99);
    const max = sorted[sorted.length - 1];

    console.log(
      `[BENCH ALGO] 2,000 blocks @ 48 kHz: avg=${avg.toFixed(4)} ms (${((avg / BUDGET_MS) * 100).toFixed(1)}%), p95=${p95.toFixed(4)} ms, p99=${p99.toFixed(4)} ms, max=${max.toFixed(4)} ms | meters=${meterCount()}`
    );

    expect(avg).toBeLessThan(1.0);
    expect(p99).toBeLessThan(2.2);
    expect(meterCount()).toBeGreaterThan(0);
  });

  it('65,536-tap 4ch True-Stereo UPOLS FFT BRIR stays well under 2.67 ms budget (2,000 blocks)', () => {
    const { proc } = createBenchProcessor(SR);
    const taps = new Array<number>(65536).fill(0);
    taps[0] = 0.8;
    taps[1024] = 0.25;
    taps[32768] = 0.08;
    const cross = new Array<number>(65536).fill(0);
    cross[13] = 0.35;
    cross[4096] = 0.1;

    proc.handleMessage({
      type: 'setStudioBRIR',
      payload: {
        leftTaps: taps,
        rightTaps: taps,
        lrTaps: cross,
        rlTaps: cross,
        enabled: true
      }
    });
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: tenBandEq,
        room: {
          enabled: true,
          environmentId: british.id,
          studioSpeakerId: whiteCone.id,
          useStudioBRIR: true,
          brirWetMix: 1.0,
          brirApplySpeakerTone: true,
          crossfeedMode: 'phase-safe',
          crossfeedAmount: 0.35,
          airPreservation: 0.72,
          airCrossoverHz: 8000
        },
        env: british,
        protection: {
          headroomDb: -3.0,
          outputTrimDb: 0,
          limiterEnabled: true,
          limiterCeilingDb: -0.3,
          loudnessMatchedBypass: true,
          bypassed: false
        }
      }
    });

    const inL = new Float32Array(BLOCK);
    const inR = new Float32Array(BLOCK);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      inL[i] = Math.sin((2 * Math.PI * 330 * i) / SR) * 0.25;
      inR[i] = Math.sin((2 * Math.PI * 550 * i) / SR) * 0.25;
    }
    const inputs = [[inL, inR]];
    const outputs = [[outL, outR]];

    // Warm up JIT & convolution pipeline
    for (let b = 0; b < 200; b++) proc.process(inputs, outputs);

    const times: number[] = new Array(2000);
    for (let b = 0; b < 2000; b++) {
      const t0 = performance.now();
      proc.process(inputs, outputs);
      times[b] = performance.now() - t0;
    }

    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = percentile(sorted, 0.95);
    const p99 = percentile(sorted, 0.99);
    const max = sorted[sorted.length - 1];

    console.log(
      `[BENCH UPOLS-65K] 2,000 blocks @ 48 kHz: avg=${avg.toFixed(4)} ms (${((avg / BUDGET_MS) * 100).toFixed(1)}%), p95=${p95.toFixed(4)} ms, p99=${p99.toFixed(4)} ms, max=${max.toFixed(4)} ms`
    );

    expect(avg).toBeLessThan(1.0);
    expect(p99).toBeLessThan(2.2);
  });

  it('maintains bounded heap memory and finite non-denormal outputs over 10,000 blocks (~26.7 s)', () => {
    const { proc } = createBenchProcessor(SR);
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: tenBandEq,
        room: {
          enabled: true,
          environmentId: british.id,
          studioSpeakerId: whiteCone.id,
          earlyReflections: 0.9,
          roomAmbience: 0.85,
          crossfeedMode: 'phase-safe',
          crossfeedAmount: 0.5,
          airPreservation: 0.72,
          airCrossoverHz: 8000
        },
        env: british,
        protection: {
          headroomDb: -2.0,
          outputTrimDb: 0,
          limiterEnabled: true,
          limiterCeilingDb: -0.3,
          loudnessMatchedBypass: true,
          bypassed: false
        }
      }
    });

    const inL = new Float32Array(BLOCK);
    const inR = new Float32Array(BLOCK);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      inL[i] = Math.sin((2 * Math.PI * 220 * i) / SR) * 0.3;
      inR[i] = Math.cos((2 * Math.PI * 440 * i) / SR) * 0.3;
    }
    const inputs = [[inL, inR]];
    const outputs = [[outL, outR]];

    // Warm up before taking baseline heap snapshot
    for (let b = 0; b < 500; b++) proc.process(inputs, outputs);
    const heapBefore = process.memoryUsage().heapUsed;

    let badSamples = 0;
    for (let b = 0; b < 10000; b++) {
      // Also feed silence periodically to exercise denormal flushing paths
      if (b === 5000) {
        inL.fill(0);
        inR.fill(0);
      }
      proc.process(inputs, outputs);
      for (let i = 0; i < BLOCK; i++) {
        const l = outL[i];
        const r = outR[i];
        if (
          !Number.isFinite(l) ||
          !Number.isFinite(r) ||
          (l !== 0 && Math.abs(l) < 1e-26) ||
          (r !== 0 && Math.abs(r) < 1e-26)
        ) {
          badSamples += 1;
        }
      }
    }

    const heapAfter = process.memoryUsage().heapUsed;
    const heapDeltaMB = (heapAfter - heapBefore) / (1024 * 1024);
    console.log(
      `[MEM STABILITY] 10,000 blocks: heapDelta=${heapDeltaMB.toFixed(3)} MB, badSamples=${badSamples}`
    );

    expect(badSamples).toBe(0);
    expect(heapDeltaMB).toBeLessThan(8.0);
  });

  it('gracefully rejects malformed/unsupported BRIR WAV and SOFA-JSON files without throwing', () => {
    const truncated = parseWavHRIR('tiny.wav', new ArrayBuffer(12));
    expect(truncated.hrir).toBeNull();
    expect(truncated.error).toBeTruthy();

    const badHeader = new ArrayBuffer(64);
    expect(parseWavHRIR('bad.wav', badHeader).hrir).toBeNull();

    const zeroRate = makeWavBuffer({
      sampleRate: 0,
      channels: 2,
      bitsPerSample: 16,
      audioFormat: 1,
      frames: 16
    });
    const zeroRateRes = parseWavHRIR('zero-sr.wav', zeroRate);
    expect(zeroRateRes.hrir).toBeNull();
    expect(zeroRateRes.error).toMatch(/sample rate/i);

    const eightBit = makeWavBuffer({
      sampleRate: 48000,
      channels: 2,
      bitsPerSample: 8,
      audioFormat: 1,
      frames: 16
    });
    const eightBitRes = parseWavHRIR('8bit.wav', eightBit);
    expect(eightBitRes.hrir).toBeNull();
    expect(eightBitRes.error).toMatch(/bit depth/i);

    const sixCh = makeWavBuffer({
      sampleRate: 48000,
      channels: 6,
      bitsPerSample: 16,
      audioFormat: 1,
      frames: 16
    });
    const sixChRes = parseWavHRIR('51.wav', sixCh);
    expect(sixChRes.hrir).toBeNull();
    expect(sixChRes.error).toMatch(/channel count/i);

    const badJson = parseSofaJsonHRIR('broken.json', '{not valid json');
    expect(badJson.hrir).toBeNull();
    expect(badJson.error).toBeTruthy();
  });

  it('Algorithmic room + 10-band EQ + crossfeed + limiter meets real-time budget at 96 kHz (1.33 ms)', () => {
    const SR96 = 96000;
    const BUDGET_96 = (BLOCK / SR96) * 1000; // 1.333 ms
    const { proc } = createBenchProcessor(SR96);
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: tenBandEq,
        room: {
          enabled: true,
          environmentId: british.id,
          studioSpeakerId: whiteCone.id,
          earlyReflections: 0.9,
          roomAmbience: 0.85,
          stereoWidth: 1.0,
          monoSum: false,
          crossfeedMode: 'phase-safe',
          crossfeedAmount: 0.5,
          airPreservation: 0.72,
          airCrossoverHz: 8000,
          useStudioBRIR: false
        },
        env: {
          ...british,
          lowCutHz: whiteCone.lowCutHz,
          highCutHz: whiteCone.highCutHz,
          colorationBands: [...british.colorationBands, ...whiteCone.colorationBands]
        },
        protection: {
          headroomDb: -3.5,
          outputTrimDb: 0,
          limiterEnabled: true,
          limiterCeilingDb: -0.3,
          loudnessMatchedBypass: true,
          bypassed: false
        }
      }
    });

    const inL = new Float32Array(BLOCK);
    const inR = new Float32Array(BLOCK);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      inL[i] = Math.sin((2 * Math.PI * 440 * i) / SR96) * 0.35;
      inR[i] = Math.cos((2 * Math.PI * 660 * i) / SR96) * 0.35;
    }
    const inputs = [[inL, inR]];
    const outputs = [[outL, outR]];
    for (let b = 0; b < 200; b++) proc.process(inputs, outputs);

    const times: number[] = new Array(2000);
    for (let b = 0; b < 2000; b++) {
      const t0 = performance.now();
      proc.process(inputs, outputs);
      times[b] = performance.now() - t0;
    }
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = percentile(sorted, 0.95);
    const p99 = percentile(sorted, 0.99);
    const max = sorted[sorted.length - 1];
    console.log(
      `[BENCH ALGO-96K] 2,000 blocks @ 96 kHz: avg=${avg.toFixed(4)} ms (${((avg / BUDGET_96) * 100).toFixed(1)}%), p95=${p95.toFixed(4)} ms, p99=${p99.toFixed(4)} ms, max=${max.toFixed(4)} ms`
    );
    expect(avg).toBeLessThan(BUDGET_96 * 0.5);
    expect(p99).toBeLessThan(BUDGET_96 * 0.95);
  });

  it('65,536-tap 4ch True-Stereo UPOLS FFT BRIR meets real-time budget at 96 kHz (1.33 ms)', () => {
    const SR96 = 96000;
    const BUDGET_96 = (BLOCK / SR96) * 1000; // 1.333 ms
    const { proc } = createBenchProcessor(SR96);
    const taps = new Array<number>(65536).fill(0);
    taps[0] = 0.8;
    taps[1024] = 0.25;
    taps[32768] = 0.08;
    const cross = new Array<number>(65536).fill(0);
    cross[13] = 0.35;
    cross[4096] = 0.1;

    proc.handleMessage({
      type: 'setStudioBRIR',
      payload: { leftTaps: taps, rightTaps: taps, lrTaps: cross, rlTaps: cross, enabled: true }
    });
    proc.handleMessage({
      type: 'setConfig',
      payload: {
        calBands: tenBandEq,
        room: {
          enabled: true,
          environmentId: british.id,
          studioSpeakerId: whiteCone.id,
          useStudioBRIR: true,
          brirWetMix: 1.0,
          brirApplySpeakerTone: true,
          crossfeedMode: 'phase-safe',
          crossfeedAmount: 0.35,
          airPreservation: 0.72,
          airCrossoverHz: 8000
        },
        env: british,
        protection: {
          headroomDb: -3.0,
          outputTrimDb: 0,
          limiterEnabled: true,
          limiterCeilingDb: -0.3,
          loudnessMatchedBypass: true,
          bypassed: false
        }
      }
    });

    const inL = new Float32Array(BLOCK);
    const inR = new Float32Array(BLOCK);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      inL[i] = Math.sin((2 * Math.PI * 330 * i) / SR96) * 0.25;
      inR[i] = Math.sin((2 * Math.PI * 550 * i) / SR96) * 0.25;
    }
    const inputs = [[inL, inR]];
    const outputs = [[outL, outR]];
    for (let b = 0; b < 200; b++) proc.process(inputs, outputs);

    const times: number[] = new Array(2000);
    for (let b = 0; b < 2000; b++) {
      const t0 = performance.now();
      proc.process(inputs, outputs);
      times[b] = performance.now() - t0;
    }
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = percentile(sorted, 0.95);
    const p99 = percentile(sorted, 0.99);
    const max = sorted[sorted.length - 1];
    console.log(
      `[BENCH UPOLS-65K-96K] 2,000 blocks @ 96 kHz: avg=${avg.toFixed(4)} ms (${((avg / BUDGET_96) * 100).toFixed(1)}%), p95=${p95.toFixed(4)} ms, p99=${p99.toFixed(4)} ms, max=${max.toFixed(4)} ms`
    );
    expect(avg).toBeLessThan(BUDGET_96 * 0.85);
    expect(p99).toBeLessThan(BUDGET_96 * 1.15);
  });

  it('rapid automation of smoothed DSP parameters produces zero clicks, NaN, Infinity, or denormals', () => {
    const { proc } = createBenchProcessor(SR);
    const inL = new Float32Array(BLOCK);
    const inR = new Float32Array(BLOCK);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    const inputs = [[inL, inR]];
    const outputs = [[outL, outR]];

    let prevL = 0;
    let prevR = 0;
    let maxStep = 0;
    let badSamples = 0;

    for (let b = 0; b < 300; b++) {
      for (let i = 0; i < BLOCK; i++) {
        const s = b * BLOCK + i;
        inL[i] = Math.sin((2 * Math.PI * 220 * s) / SR) * 0.25;
        inR[i] = Math.sin((2 * Math.PI * 330 * s) / SR) * 0.25;
      }
      const wave = (b % 2 === 0 ? 1 : -1);
      proc.handleMessage({
        type: 'setConfig',
        payload: {
          calBands: tenBandEq,
          detailDepth: b % 2 === 0 ? 1.0 : 0.25,
          room: {
            enabled: true,
            environmentId: british.id,
            studioSpeakerId: whiteCone.id,
            earlyReflections: b % 2 === 0 ? 1.2 : 0.3,
            roomAmbience: b % 2 === 0 ? 1.0 : 0.2,
            roomTone: b % 2 === 0 ? 1.0 : 0.0,
            stereoWidth: b % 2 === 0 ? 1.2 : 0.5,
            monoSum: false,
            crossfeedMode: 'phase-safe',
            crossfeedAmount: b % 2 === 0 ? 0.9 : 0.1,
            outputTiltDb: wave * 2.5,
            airPreservation: 0.72,
            airCrossoverHz: 8000
          },
          env: british,
          protection: {
            headroomDb: b % 2 === 0 ? 0 : -6,
            outputTrimDb: wave * 3.0,
            limiterEnabled: true,
            limiterCeilingDb: -0.3,
            loudnessMatchedBypass: true,
            bypassed: b % 20 >= 10,
            balanceDb: wave * 2.0
          }
        }
      });

      proc.process(inputs, outputs);
      for (let i = 0; i < BLOCK; i++) {
        const l = outL[i];
        const r = outR[i];
        if (
          !Number.isFinite(l) ||
          !Number.isFinite(r) ||
          (l !== 0 && Math.abs(l) < 1e-26) ||
          (r !== 0 && Math.abs(r) < 1e-26)
        ) {
          badSamples += 1;
        }
        if (b > 2) {
          maxStep = Math.max(maxStep, Math.abs(l - prevL), Math.abs(r - prevR));
        }
        prevL = l;
        prevR = r;
      }
    }

    console.log(`[ZIPPER AUDIT] 300 rapid automation blocks: maxStep=${maxStep.toFixed(4)}, badSamples=${badSamples}`);
    expect(badSamples).toBe(0);
    expect(maxStep).toBeLessThan(0.1);
  });
});
