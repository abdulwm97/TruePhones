import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import environmentsJson from '../shared/environments.json';
import studioSpeakersJson from '../shared/studio-speakers.json';
import { computeEffectiveCrossfeed, getCrossfeedGeometryScale } from '../src/utils/defaults';
import type { EnvironmentPreset, StudioSpeakerProfile, VenueModeProfile } from '../src/types/audio';

const require = createRequire(import.meta.url);
const ENVIRONMENTS = environmentsJson as EnvironmentPreset[];
const STUDIO_SPEAKERS = studioSpeakersJson as StudioSpeakerProfile[];
const SR = 48000;

interface WorkletInstance {
  handleMessage: (msg: unknown) => void;
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
}

function createProc(): WorkletInstance {
  const g = globalThis as Record<string, unknown>;
  g.sampleRate = SR;
  g.AudioWorkletProcessor = class {
    port = { onmessage: null as ((e: unknown) => void) | null, postMessage: () => {} };
  };
  g.registerProcessor = () => {};
  const p = require.resolve('../public/worklets/truephones-processor.js');
  delete require.cache[p];
  const { TruePhonesProcessor } = require(p) as { TruePhonesProcessor: new () => WorkletInstance };
  return new TruePhonesProcessor();
}

function runBuf(proc: WorkletInstance, inL: Float32Array, inR: Float32Array) {
  const n = inL.length;
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let off = 0; off < n; off += 128) {
    const len = Math.min(128, n - off);
    proc.process(
      [[inL.subarray(off, off + len), inR.subarray(off, off + len)]],
      [[outL.subarray(off, off + len), outR.subarray(off, off + len)]]
    );
  }
  return { outL, outR };
}

function makePink(len: number, amp = 0.25): { L: Float32Array; R: Float32Array } {
  const mk = (seed: number) => {
    let s = seed >>> 0;
    const rng = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2147483648 - 1;
    };
    const buf = new Float32Array(len);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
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
  return { L: mk(1337), R: mk(7331) };
}

function fft(re: Float64Array, im: Float64Array, inv = false) {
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
  const sign = inv ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (2 * Math.PI * sign) / len;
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
  if (inv) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

// Causal 4th-order Butterworth biquad section (no FFT wraparound ringing)
function runCausalBiquad(sig: Float32Array, type: 'lp' | 'hp', freq: number, q: number): Float64Array {
  const w0 = (2 * Math.PI * freq) / SR;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const a = s / (2 * q);
  const a0 = 1 + a;
  const b0 = (type === 'lp' ? (1 - c) * 0.5 : (1 + c) * 0.5) / a0;
  const b1 = (type === 'lp' ? 1 - c : -(1 + c)) / a0;
  const b2 = b0;
  const a1 = (-2 * c) / a0;
  const a2 = (1 - a) / a0;
  const out = new Float64Array(sig.length);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < sig.length; i++) {
    const x = sig[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

function causalBandpass(sig: Float32Array, fLo: number, fHi: number): Float64Array {
  const hp1 = runCausalBiquad(sig, 'hp', fLo, 0.5412);
  const hp2 = runCausalBiquad(Float32Array.from(hp1), 'hp', fLo, 1.3065);
  const lp1 = runCausalBiquad(Float32Array.from(hp2), 'lp', fHi, 0.5412);
  return runCausalBiquad(Float32Array.from(lp1), 'lp', fHi, 1.3065);
}

// Measure FDN tail RT60 directly via late-tail Schroeder integration (starting past early reflections)
function measureTailRT60(ir: Float32Array, fLo: number, fHi: number, lateStartMs = 30): number {
  const filt = causalBandpass(ir, fLo, fHi);
  const n = filt.length;
  const startIdx = Math.min(n - 1, Math.round((lateStartMs / 1000) * SR));
  const edc = new Float64Array(n);
  let sum = 0;
  for (let i = n - 1; i >= startIdx; i--) {
    sum += filt[i] * filt[i];
    edc[i] = sum;
  }
  const ref = edc[startIdx];
  if (ref < 1e-14) return 0;

  let t5 = -1;
  let t25 = -1;
  let t35 = -1;
  for (let i = startIdx; i < n; i++) {
    const db = 10 * Math.log10(Math.max(1e-20, edc[i] / ref));
    if (t5 < 0 && db <= -5) t5 = i;
    if (t25 < 0 && db <= -25) t25 = i;
    if (t35 < 0 && db <= -35) {
      t35 = i;
      break;
    }
  }
  if (t5 >= 0 && t35 > t5) return ((t35 - t5) / SR) * 2.0; // T30 * 2
  if (t5 >= 0 && t25 > t5) return ((t25 - t5) / SR) * 3.0; // T20 * 3
  return 0;
}

function measureFirstReflection(ir: Float32Array, directIdx = 256): { delayMs: number; levelDb: number } {
  const directAbs = Math.max(1e-9, Math.abs(ir[directIdx]));
  const start = directIdx + Math.round(0.001 * SR); // >= 1.0 ms after direct arrival
  const end = Math.min(ir.length, directIdx + Math.round(0.04 * SR));
  let bestIdx = -1;
  let bestVal = 0;
  for (let i = start; i < end; i++) {
    const a = Math.abs(ir[i]);
    if (a > directAbs * 0.01 && a > Math.abs(ir[i - 1]) && a >= Math.abs(ir[i + 1] ?? 0)) {
      bestIdx = i;
      bestVal = a;
      break;
    }
  }
  if (bestIdx < 0) {
    // fallback: peak in ER window
    for (let i = start; i < end; i++) {
      const a = Math.abs(ir[i]);
      if (a > bestVal) {
        bestVal = a;
        bestIdx = i;
      }
    }
  }
  return {
    delayMs: +(((bestIdx - directIdx) / SR) * 1000).toFixed(2),
    levelDb: +(20 * Math.log10(Math.max(1e-9, bestVal / directAbs))).toFixed(1)
  };
}

function correlation(a: Float32Array | Float64Array, b: Float32Array | Float64Array, start = 0): number {
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = start; i < a.length; i++) {
    num += a[i] * b[i];
    da += a[i] * a[i];
    db += b[i] * b[i];
  }
  return da > 1e-18 && db > 1e-18 ? num / Math.sqrt(da * db) : 0;
}

const BANDS: Array<[string, number, number]> = [
  ['Sub', 30, 60],
  ['Bass', 60, 150],
  ['LMid', 150, 500],
  ['Mid', 500, 2000],
  ['Pres', 2000, 6000],
  ['Air', 6000, 16000]
];

function bandEnergiesDb(L: Float32Array, R: Float32Array, start: number): number[] {
  const N = 65536;
  const reL = new Float64Array(N);
  const imL = new Float64Array(N);
  const reR = new Float64Array(N);
  const imR = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
    reL[i] = L[start + i] * w;
    reR[i] = R[start + i] * w;
  }
  fft(reL, imL, false);
  fft(reR, imR, false);
  return BANDS.map(([, lo, hi]) => {
    const k0 = Math.max(1, Math.floor((lo * N) / SR));
    const k1 = Math.min(N / 2 - 1, Math.ceil((hi * N) / SR));
    let p = 0;
    for (let k = k0; k <= k1; k++) {
      p += reL[k] * reL[k] + imL[k] * imL[k] + reR[k] * reR[k] + imR[k] * imR[k];
    }
    return 10 * Math.log10(Math.max(1e-20, p / Math.max(1, k1 - k0 + 1)));
  });
}

function makeKWeightBq(type: 'highshelf' | 'highpass', freq: number, gainDb: number, q: number) {
  const w0 = (2 * Math.PI * freq) / SR;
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
}

function kWeightedDb(L: Float32Array, R: Float32Array, start: number): number {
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
}

interface AuditCase {
  label: string;
  env: EnvironmentPreset;
  sp: StudioSpeakerProfile | null;
  alt: VenueModeProfile | null;
}

function buildAllCases(): AuditCase[] {
  const out: AuditCase[] = [];
  for (const env of ENVIRONMENTS) {
    if (env.category === 'studios') {
      for (const sp of STUDIO_SPEAKERS) {
        out.push({ label: `${env.shortLabel} / ${sp.shortLabel}`, env, sp, alt: null });
      }
    } else {
      out.push({ label: env.shortLabel, env, sp: null, alt: null });
      if (env.altMode) {
        out.push({ label: `${env.shortLabel} (${env.altMode.label})`, env, sp: null, alt: env.altMode });
      }
    }
  }
  return out;
}

function buildConfig(c: AuditCase, opts?: { userCrossfeed?: number; crossfeedMode?: string; roomAmbience?: number; earlyReflections?: number }) {
  const sp = c.sp;
  const alt = c.alt;
  const makeup = sp
    ? (c.env.makeupGainDb ?? 0) + (sp.makeupGainDb ?? 0)
    : alt
      ? (alt.makeupGainDb ?? 0)
      : (c.env.makeupGainDb ?? 0);
  const effEnv = sp
    ? {
        ...c.env,
        lowCutHz: sp.lowCutHz,
        highCutHz: sp.highCutHz,
        colorationBands: [...c.env.colorationBands, ...sp.colorationBands].slice(0, 8),
        microDriverDrive: 0,
        monoLowHz: 0,
        makeupGainDb: makeup
      }
    : alt
      ? {
          ...c.env,
          ...alt,
          colorationBands: alt.colorationBands.slice(0, 8),
          makeupGainDb: makeup
        }
      : { ...c.env, makeupGainDb: makeup };

  const venueMode = alt ? 'secondary' : 'primary';
  const spId = sp ? sp.id : 'nearfields';
  const geoScale = getCrossfeedGeometryScale(c.env.id, spId, venueMode);

  return {
    type: 'setConfig',
    payload: {
      calBands: [],
      detailDepth: 1.0,
      room: {
        enabled: true,
        environmentId: c.env.id,
        studioSpeakerId: spId,
        venueMode,
        earlyReflections: opts?.earlyReflections ?? 0.9,
        roomAmbience: opts?.roomAmbience ?? 0.85,
        roomTone: 1.0,
        stereoWidth: sp ? sp.stereoWidth : alt ? alt.stereoWidth : c.env.stereoWidth,
        monoSum: sp ? sp.monoSum : c.env.monoSum,
        crossfeedMode: opts?.crossfeedMode ?? 'phase-safe',
        crossfeedAmount: opts?.userCrossfeed ?? 0.5,
        crossfeedGeometryScale: geoScale,
        airPreservation: c.env.defaultAirPreservation,
        airCrossoverHz: 8000,
        useStudioBRIR: false
      },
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
}

describe('Physically Grounded Acoustic Accuracy & Crossfeed Audit (All 41 Combos)', () => {
  const cases = buildAllCases();
  const pink = makePink(SR * 2, 0.25);
  const dryRms = kWeightedDb(pink.L, pink.R, SR / 2);
  const dryBands = bandEnergiesDb(pink.L, pink.R, SR / 2);

  interface AuditRow {
    Preset: string;
    Sub: number;
    Bass: number;
    LMid: number;
    Mid: number;
    Pres: number;
    Air: number;
    AdvRT: number;
    RTLow: number;
    RTMid: number;
    ER1ms: number;
    ER1dB: number;
    RMSdB: number;
    Corr: number;
    SubCorr: number;
    EffXF: number;
    THD: number;
  }

  const rows: AuditRow[] = [];
  const byLabel = new Map<string, AuditRow>();

  for (const c of cases) {
    const cfg = buildConfig(c);
    const p1 = createProc();
    p1.handleMessage(cfg);
    const rPink = runBuf(p1, pink.L, pink.R);
    const wetBands = bandEnergiesDb(rPink.outL, rPink.outR, SR / 2);
    const fr = wetBands.map((v, i) => +(v - dryBands[i]).toFixed(1));
    const relRms = +(kWeightedDb(rPink.outL, rPink.outR, SR / 2) - dryRms).toFixed(2);
    const corrAll = +correlation(rPink.outL, rPink.outR, SR / 2).toFixed(3);
    const subCutoff = c.alt?.monoLowHz ?? c.env.monoLowHz ?? 140;
    const subL = causalBandpass(rPink.outL.subarray(SR / 2), 30, subCutoff);
    const subR = causalBandpass(rPink.outR.subarray(SR / 2), 30, subCutoff);
    const corrSub = +correlation(subL, subR, 4096).toFixed(3);

    // Pure FDN tail impulse response (ER=0 for clean tail RT60) + ER impulse response
    const pImp = createProc();
    pImp.handleMessage(buildConfig(c, { userCrossfeed: 0, crossfeedMode: 'off' }));
    const impL = new Float32Array(SR * 2);
    const impR = new Float32Array(SR * 2);
    impL[256] = 1.0;
    impR[256] = 1.0;
    const rImp = runBuf(pImp, impL, impR);
    const er1 = measureFirstReflection(rImp.outL, 256);

    const pTail = createProc();
    pTail.handleMessage(buildConfig(c, { userCrossfeed: 0, crossfeedMode: 'off', earlyReflections: 0, roomAmbience: 1.0 }));
    const rTail = runBuf(pTail, impL, impR);
    const rtLow = +measureTailRT60(rTail.outL, 60, 200, 35).toFixed(2);
    const rtMid = +measureTailRT60(rTail.outL, 500, 4000, 35).toFixed(2);

    // Bin-exact coherent 1 kHz sine @ -1 dBFS for zero-leakage THD
    const pSine = createProc();
    pSine.handleMessage(buildConfig(c, { userCrossfeed: 0, crossfeedMode: 'off', earlyReflections: 0, roomAmbience: 0 }));
    const N = 8192;
    const kFund = 170; // 170 * 48000 / 8192 = 996.09375 Hz exact bin
    const fSine = (kFund * SR) / N;
    const amp = Math.pow(10, -1 / 20);
    const sL = new Float32Array(N * 2);
    const sR = new Float32Array(N * 2);
    for (let i = 0; i < sL.length; i++) {
      const v = Math.sin((2 * Math.PI * fSine * i) / SR) * amp;
      sL[i] = v;
      sR[i] = v;
    }
    const rSine = runBuf(pSine, sL, sR);
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = rSine.outL[N + i];
    fft(re, im, false);
    const fundP = re[kFund] * re[kFund] + im[kFund] * im[kFund];
    let harmP = 0;
    for (let h = 2; h <= 8; h++) {
      const hk = kFund * h;
      if (hk < N / 2) harmP += re[hk] * re[hk] + im[hk] * im[hk];
    }
    const thdPct = +(Math.sqrt(harmP / Math.max(1e-20, fundP)) * 100).toFixed(3);

    const effXf = +computeEffectiveCrossfeed(
      0.5,
      getCrossfeedGeometryScale(c.env.id, c.sp ? c.sp.id : 'nearfields', c.alt ? 'secondary' : 'primary'),
      'phase-safe'
    ).toFixed(3);

    const row: AuditRow = {
      Preset: c.label,
      Sub: fr[0],
      Bass: fr[1],
      LMid: fr[2],
      Mid: fr[3],
      Pres: fr[4],
      Air: fr[5],
      AdvRT: c.alt ? c.alt.rt60Sec : c.env.rt60Sec,
      RTLow: rtLow,
      RTMid: rtMid,
      ER1ms: er1.delayMs,
      ER1dB: er1.levelDb,
      RMSdB: relRms,
      Corr: corrAll,
      SubCorr: corrSub,
      EffXF: effXf,
      THD: thdPct
    };
    rows.push(row);
    byLabel.set(c.label, row);
  }

  it('prints full 41-preset acoustic physics table & keeps ALL presets loudness-matched within ±0.25 dB', () => {
    console.table(rows);
    expect(rows.length).toBe(41);
    for (const r of rows) {
      expect(
        Math.abs(r.RMSdB),
        `Loudness mismatch on ${r.Preset}: ${r.RMSdB.toFixed(2)} dB`
      ).toBeLessThanOrEqual(0.25);
    }
  });

  it('keeps studios surgically linear (THD < 0.01%) while phones/laptops/Bluetooth engage excursion limiting', () => {
    for (const r of rows.filter((x) => x.Preset.includes(' / '))) {
      expect(r.THD, `Studio monitor ${r.Preset} not linear: THD=${r.THD}%`).toBeLessThan(0.01);
    }
    for (const label of ['Flagship', 'Budget Mono', 'Laptop', 'Bluetooth']) {
      const r = byLabel.get(label)!;
      expect(r.THD, `Consumer device ${label} missing micro-driver dynamics: THD=${r.THD}%`).toBeGreaterThan(0.8);
    }
  });

  it('matches real-world studio midrange neutrality, bass decay differentiation, and speaker voicing', () => {
    const masteringNf = byLabel.get('Mastering / Nearfields')!;
    for (const band of [masteringNf.Bass, masteringNf.LMid, masteringNf.Mid, masteringNf.Pres, masteringNf.Air]) {
      expect(Math.abs(band)).toBeLessThanOrEqual(1.2);
    }

    for (const studio of [
      'British / Nearfields',
      'LA Pop / Nearfields',
      'Mastering / Nearfields',
      'Home Studio / Nearfields',
      'Classic Large / Nearfields'
    ]) {
      const r = byLabel.get(studio)!;
      for (const midBand of [r.LMid, r.Mid, r.Pres]) {
        expect(Math.abs(midBand), `${studio} midrange exceeded ±2 dB`).toBeLessThanOrEqual(2.0);
      }
    }

    // Classic Large-Room Studio warm decay & console reflection profile
    const classicLarge = byLabel.get('Classic Large / Nearfields')!;
    expect(classicLarge.RTLow).toBeGreaterThanOrEqual(0.38);
    expect(classicLarge.RTMid).toBeGreaterThanOrEqual(0.34);
    expect(classicLarge.ER1ms).toBeGreaterThanOrEqual(7.0);
    expect(classicLarge.THD).toBe(0);

    // Over-Ear ANC, Classic Studio Closed-Backs, Outdoor Festival, Café Ceiling envelopes
    const anc = byLabel.get('Over-Ear ANC')!;
    expect(anc.Bass).toBeGreaterThan(2.5);
    expect(anc.Pres).toBeLessThan(-1.0);
    expect(anc.THD).toBeGreaterThan(0.6);
    expect(anc.THD).toBeLessThan(1.6);

    const closed = byLabel.get('Closed-Backs')!;
    expect(closed.Sub).toBeGreaterThan(1.0);
    expect(closed.Bass).toBeGreaterThan(closed.Mid);
    expect(closed.Air).toBeGreaterThan(0.5);
    expect(closed.THD).toBeLessThan(0.3);

    const festival = byLabel.get('Festival PA')!;
    const clubPa = byLabel.get('Club PA')!;
    expect(festival.Sub).toBeGreaterThanOrEqual(4.5);
    expect(festival.Bass).toBeLessThanOrEqual(1.5);
    expect(festival.LMid).toBeLessThanOrEqual(-1.0);
    expect(festival.Air).toBeLessThanOrEqual(-3.3);
    expect(festival.Air).toBeGreaterThanOrEqual(-4.8);
    expect(festival.Air).toBeLessThan(clubPa.Air - 1.5);
    expect(festival.RTMid).toBeLessThanOrEqual(0.28);
    expect(festival.RTLow).toBeGreaterThan(festival.RTMid);
    expect(festival.EffXF).toBeCloseTo(0.575, 2);
    expect(festival.THD).toBeGreaterThan(0.8);
    expect(festival.THD).toBeLessThan(1.8);

    expect(clubPa.Bass).toBeGreaterThanOrEqual(3.5);
    expect(clubPa.Bass).toBeGreaterThan(festival.Bass + 2.0);
    expect(clubPa.Pres).toBeGreaterThanOrEqual(1.2);
    expect(clubPa.RTMid).toBeGreaterThanOrEqual(0.90);

    const cafe = byLabel.get('Café Ceiling')!;
    expect(cafe.Sub).toBeLessThan(-10.0);
    expect(cafe.Pres).toBeGreaterThan(0.5);
    expect(cafe.RTMid).toBeGreaterThanOrEqual(0.55);
    expect(cafe.THD).toBeGreaterThan(1.8);
    expect(cafe.THD).toBeLessThan(3.5);

    // Home Project Studio has modest bass overhang vs tight Linear Mastering
    const homeNf = byLabel.get('Home Studio / Nearfields')!;
    expect(homeNf.RTLow).toBeGreaterThan(masteringNf.RTLow + 0.12);
    expect(homeNf.ER1ms).toBeLessThan(byLabel.get('LA Pop / Nearfields')!.ER1ms);

    // Studio speaker physical voicing contrast
    const ns = byLabel.get('British / White-Cone (NS)')!;
    const mains = byLabel.get('British / Flush Mains')!;
    const cube = byLabel.get('British / Mono Cube')!;
    expect(ns.Sub).toBeLessThan(mains.Sub - 5.0);
    expect(ns.Mid).toBeGreaterThan(mains.Mid);
    expect(cube.Sub).toBeLessThan(-10.0);
    expect(cube.Air).toBeLessThan(-5.0);

    // Consumer translation physical envelopes
    expect(byLabel.get('SUV w/ Sub')!.Sub).toBeGreaterThan(byLabel.get('Hatchback')!.Sub + 4.0);
    expect(byLabel.get('Hatchback')!.Bass).toBeGreaterThan(byLabel.get('Luxury Car')!.Bass + 1.0);
    expect(byLabel.get('Budget Mono')!.Bass).toBeLessThan(-10.0);
    expect(byLabel.get('Flagship')!.Bass).toBeLessThan(-8.0);
    expect(byLabel.get('Bluetooth')!.Bass).toBeGreaterThan(3.0);
    expect(byLabel.get('Earbuds')!.Sub).toBeGreaterThan(1.5);
    expect(byLabel.get('Earbuds')!.Air).toBeGreaterThan(1.0);
    expect(byLabel.get('Earbuds')!.RTMid).toBeLessThan(0.12);
  });

  it('enforces true mono, Nightclub <140 Hz mono-sub, Soundbar vs Bookshelves width, and 0% Earbuds crossfeed', () => {
    for (const label of [
      'British / Mono Cube',
      'LA Pop / Mono Cube',
      'Mastering / Mono Cube',
      'Home Studio / Mono Cube',
      'Classic Large / Mono Cube',
      'Budget Mono',
      'Café Ceiling'
    ]) {
      const r = byLabel.get(label)!;
      expect(r.Corr, `${label} not true mono`).toBeGreaterThanOrEqual(0.99);
      expect(r.SubCorr, `${label} sub not true mono`).toBeGreaterThanOrEqual(0.995);
    }

    const festival = byLabel.get('Festival PA')!;
    expect(festival.SubCorr).toBeGreaterThanOrEqual(0.98);
    expect(festival.Corr).toBeLessThan(0.85);

    const clubPa = byLabel.get('Club PA')!;
    const djBooth = byLabel.get('Club PA (DJ Booth)')!;
    expect(clubPa.SubCorr).toBeGreaterThanOrEqual(0.99);
    expect(clubPa.Corr).toBeLessThan(0.85);
    expect(clubPa.RTMid).toBeGreaterThan(djBooth.RTMid + 0.3);
    expect(djBooth.SubCorr).toBeGreaterThanOrEqual(0.98);

    const soundbar = byLabel.get('TV Soundbar')!;
    const hifi = byLabel.get('TV Soundbar (Hi-Fi Bookshelves)')!;
    expect(soundbar.Corr).toBeGreaterThan(hifi.Corr + 0.08);
    expect(hifi.Sub).toBeGreaterThan(soundbar.Sub + 8.0);

    // Sealed headphones (Earbuds, Over-Ear ANC, Closed-Backs): 0% crossfeed -> hard-left 200 Hz bleed < -80 dB
    for (const hpLabel of ['Earbuds', 'Over-Ear ANC', 'Closed-Backs']) {
      const hpRow = byLabel.get(hpLabel)!;
      expect(hpRow.EffXF, `${hpLabel} EffXF not 0`).toBe(0);
      expect(Math.abs(hpRow.Corr), `${hpLabel} Corr`).toBeLessThan(0.08);
      expect(Math.abs(hpRow.SubCorr), `${hpLabel} SubCorr`).toBeLessThan(0.08);

      const hpCase = cases.find((c) => c.label === hpLabel)!;
      const pHp = createProc();
      pHp.handleMessage(buildConfig(hpCase, { userCrossfeed: 0.95, crossfeedMode: 'phase-safe' }));
      const hardL = new Float32Array(SR / 2);
      const silentR = new Float32Array(SR / 2);
      for (let i = 0; i < hardL.length; i++) hardL[i] = Math.sin((2 * Math.PI * 200 * i) / SR) * 0.5;
      const rHp = runBuf(pHp, hardL, silentR);
      let rPower = 0;
      for (let i = SR / 4; i < rHp.outR.length; i++) rPower += rHp.outR[i] * rHp.outR[i];
      const rBleedDb = 10 * Math.log10(Math.max(1e-20, rPower / (rHp.outR.length - SR / 4)));
      expect(rBleedDb, `${hpLabel} 200 Hz crosstalk`).toBeLessThan(-80);
    }
  });

  it('scales crossfeed strictly by speaker geometry without mutating user crossfeedAmount', () => {
    const userCf = 0.5;
    const measureBleedDb = (label: string) => {
      const c = cases.find((x) => x.label === label)!;
      const p = createProc();
      const baseCfg = buildConfig(c, { userCrossfeed: userCf, crossfeedMode: 'phase-safe', earlyReflections: 0, roomAmbience: 0 });
      // Normalize stereoWidth=1.0 to isolate pure speaker-geometry crossfeed scaling multiplier
      baseCfg.payload.room.stereoWidth = 1.0;
      p.handleMessage(baseCfg);
      const L = new Float32Array(SR / 2);
      const R = new Float32Array(SR / 2);
      for (let i = 0; i < L.length; i++) L[i] = Math.sin((2 * Math.PI * 200 * i) / SR) * 0.5;
      const out = runBuf(p, L, R);
      let lP = 0;
      let rP = 0;
      for (let i = SR / 4; i < L.length; i++) {
        lP += out.outL[i] * out.outL[i];
        rP += out.outR[i] * out.outR[i];
      }
      return 10 * Math.log10(Math.max(1e-20, rP) / Math.max(1e-20, lP));
    };

    const bleedMains = measureBleedDb('British / Flush Mains');
    const bleedMid = measureBleedDb('British / Midfields');
    const bleedNf = measureBleedDb('British / Nearfields');
    const bleedLaptop = measureBleedDb('Laptop');
    const bleedEarbuds = measureBleedDb('Earbuds');

    expect(bleedMains).toBeGreaterThan(bleedMid);
    expect(bleedMid).toBeGreaterThan(bleedNf);
    expect(bleedNf).toBeGreaterThan(bleedLaptop);
    expect(bleedEarbuds).toBeLessThan(-80);
  });
});
