import type { EQBand, TargetCurveId } from '../types/audio';

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface FreqPointResponse {
  magDb: number;
  phaseRad: number;
}

export const UNITY_BIQUAD: BiquadCoeffs = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

/**
 * Computes RBJ Audio EQ Cookbook biquad coefficients normalized by a0.
 */
export function computeBiquadCoeffs(
  band: Pick<EQBand, 'enabled' | 'type' | 'freq' | 'gainDb' | 'q'>,
  sampleRate: number,
  depthScale = 1
): BiquadCoeffs {
  if (!band.enabled) return UNITY_BIQUAD;
  const nyquist = sampleRate * 0.49;
  const freq = Math.max(10, Math.min(nyquist, band.freq));
  const q = Math.max(0.1, Math.min(20, band.q));
  const gainDb = Math.max(-24, Math.min(24, band.gainDb * depthScale));

  if (
    Math.abs(gainDb) < 1e-4 &&
    (band.type === 'peaking' || band.type === 'lowshelf' || band.type === 'highshelf')
  ) {
    return UNITY_BIQUAD;
  }

  const w0 = (2 * Math.PI * freq) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (band.type) {
    case 'peaking': {
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
      break;
    }
    case 'lowshelf': {
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
      b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (A - 1 + (A + 1) * cosW0);
      a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'highshelf': {
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
      b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (A - 1 - (A + 1) * cosW0);
      a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'lowpass': {
      b0 = (1 - cosW0) * 0.5;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case 'highpass': {
      b0 = (1 + cosW0) * 0.5;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case 'notch': {
      b0 = 1;
      b1 = -2 * cosW0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case 'allpass': {
      b0 = 1 - alpha;
      b1 = -2 * cosW0;
      b2 = 1 + alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
  }

  if (!Number.isFinite(a0) || Math.abs(a0) < 1e-9) {
    return UNITY_BIQUAD;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0
  };
}

/**
 * Evaluates complex frequency response H(e^{jω}) of a biquad at freqHz.
 */
export function evaluateBiquadResponse(
  coeffs: BiquadCoeffs,
  freqHz: number,
  sampleRate: number
): FreqPointResponse {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);

  const numRe = coeffs.b0 + coeffs.b1 * cos1 + coeffs.b2 * cos2;
  const numIm = -(coeffs.b1 * sin1 + coeffs.b2 * sin2);
  const denRe = 1 + coeffs.a1 * cos1 + coeffs.a2 * cos2;
  const denIm = -(coeffs.a1 * sin1 + coeffs.a2 * sin2);

  const denMagSq = denRe * denRe + denIm * denIm;
  if (denMagSq < 1e-18) {
    return { magDb: 0, phaseRad: 0 };
  }

  const hRe = (numRe * denRe + numIm * denIm) / denMagSq;
  const hIm = (numIm * denRe - numRe * denIm) / denMagSq;
  const mag = Math.sqrt(hRe * hRe + hIm * hIm);
  const magDb = 20 * Math.log10(Math.max(1e-6, mag));
  const phaseRad = Math.atan2(hIm, hRe);

  return { magDb, phaseRad };
}

export const MAX_CAL_BANDS = 24;

export interface UnitTrimValues {
  bassDb: number;
  midDb: number;
  trebleDb: number;
}

/**
 * Resolves the effective target curve taking into account the BRIR
 * "Force Diffuse Field" override when a custom Studio BRIR is active.
 */
export function resolveEffectiveTargetCurve(
  targetCurve: TargetCurveId,
  brirForceDiffuseFieldActive: boolean
): TargetCurveId {
  return brirForceDiffuseFieldActive ? 'diffuse-field' : targetCurve;
}

/**
 * Exact parametric biquad chain defining each target curve relative to Harman OE 2018.
 * Both the AudioWorklet DSP engine AND the UI SVG Target Offset curve read from this
 * single source of truth so they match to < 0.001 dB.
 * Pass `depthScale` (e.g. `state.correctionDepth`) so target trims scale cleanly down to 0 dB
 * when correction depth is 0%.
 */
export function buildTargetTrimBands(
  targetId: TargetCurveId,
  depthScale = 1.0
): EQBand[] {
  const s = Number.isFinite(depthScale) ? depthScale : 1.0;
  switch (targetId) {
    case 'harman-2018':
      return [];
    case 'soundguys':
      // SoundGuys 5128 Headphone Preference Curve relative to Harman OE 2018:
      // Moderate bass (~-1.5 dB @ 50 Hz), smoother 3 kHz ear gain (~-1.4 dB), more open upper treble (~+1.4 dB @ 10 kHz)
      return [
        { id: 'tgt-ls', enabled: true, type: 'lowshelf', freq: 120, gainDb: -1.6 * s, q: 0.71 },
        { id: 'tgt-pk', enabled: true, type: 'peaking', freq: 3000, gainDb: -1.4 * s, q: 1.2 },
        { id: 'tgt-hs', enabled: true, type: 'highshelf', freq: 7500, gainDb: 1.8 * s, q: 0.71 }
      ];
    case 'studio-flat':
      // Removes Harman OE 2018 bass shelf (~ -4.6 dB @ 50 Hz) with slight top-end lift (~ +0.7 dB @ 10 kHz)
      return [
        { id: 'tgt-ls', enabled: true, type: 'lowshelf', freq: 105, gainDb: -5.0 * s, q: 0.71 },
        { id: 'tgt-hs', enabled: true, type: 'highshelf', freq: 6000, gainDb: 0.8 * s, q: 0.71 }
      ];
    case 'diffuse-field':
      // Classic diffuse-field: lean bass (~ -5.4 dB @ 50 Hz), strong 3 kHz ear presence (~ +2.3 dB @ 3 kHz)
      return [
        { id: 'tgt-ls', enabled: true, type: 'lowshelf', freq: 110, gainDb: -5.8 * s, q: 0.71 },
        { id: 'tgt-pk', enabled: true, type: 'peaking', freq: 3000, gainDb: 2.2 * s, q: 1.2 },
        { id: 'tgt-hs', enabled: true, type: 'highshelf', freq: 8000, gainDb: 1.2 * s, q: 0.71 }
      ];
  }
}

/**
 * Single source of truth for building the full calibration biquad chain sent to
 * the AudioWorklet and used for auto-headroom / UI curve parity.
 */
export function buildCalibrationChainBands(
  activeBands: EQBand[],
  correctionDepth: number,
  targetCurve: TargetCurveId,
  unitTrim: UnitTrimValues,
  brirForceDiffuseFieldActive = false
): EQBand[] {
  const scaledCalBands: EQBand[] = activeBands
    .filter((b) => b.enabled)
    .map((b) => ({
      ...b,
      gainDb: b.gainDb * correctionDepth
    }));

  const effectiveTarget = resolveEffectiveTargetCurve(
    targetCurve,
    brirForceDiffuseFieldActive
  );
  const targetBands = buildTargetTrimBands(effectiveTarget, correctionDepth);

  const unitBands: EQBand[] = [];
  if (Math.abs(unitTrim.bassDb) > 0.05) {
    unitBands.push({
      id: 'ut-bass',
      enabled: true,
      type: 'lowshelf',
      freq: 115,
      gainDb: unitTrim.bassDb,
      q: 0.71
    });
  }
  if (Math.abs(unitTrim.midDb) > 0.05) {
    unitBands.push({
      id: 'ut-mid',
      enabled: true,
      type: 'peaking',
      freq: 1100,
      gainDb: unitTrim.midDb,
      q: 0.9
    });
  }
  if (Math.abs(unitTrim.trebleDb) > 0.05) {
    unitBands.push({
      id: 'ut-treble',
      enabled: true,
      type: 'highshelf',
      freq: 5200,
      gainDb: unitTrim.trebleDb,
      q: 0.71
    });
  }

  return [...scaledCalBands, ...targetBands, ...unitBands].slice(0, MAX_CAL_BANDS);
}

/**
 * Evaluates the exact relative offset (in dB) of the chosen target curve compared
 * to Harman OE 2018 directly from buildTargetTrimBands().
 */
export function getTargetCurveOffsetDb(
  targetId: TargetCurveId,
  freqHz: number,
  sampleRate = 48000
): number {
  const bands = buildTargetTrimBands(targetId);
  if (bands.length === 0) return 0;
  return evaluateChainResponse(bands, [freqHz], sampleRate, 1.0).magDb[0];
}

export function buildLogFrequencies(count = 160, minHz = 20, maxHz = 20000): number[] {
  const freqs: number[] = [];
  const logMin = Math.log10(minHz);
  const logMax = Math.log10(maxHz);
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    freqs.push(Math.pow(10, logMin + t * (logMax - logMin)));
  }
  return freqs;
}

export function isHighQResonanceBand(band: Pick<EQBand, 'freq' | 'q'>): boolean {
  return band.q >= 2.5 && band.freq >= 2000;
}

export function getEffectiveBandDepth(
  band: Pick<EQBand, 'freq' | 'q'>,
  correctionDepth: number,
  detailDepth = 1
): number {
  return isHighQResonanceBand(band) ? correctionDepth * detailDepth : correctionDepth;
}

export function evaluateChainResponse(
  bands: EQBand[],
  freqs: number[],
  sampleRate = 48000,
  depthScale = 1,
  detailDepth = 1
): { magDb: number[]; phaseRad: number[] } {
  const coeffsList = bands.map((b) =>
    computeBiquadCoeffs(b, sampleRate, getEffectiveBandDepth(b, depthScale, detailDepth))
  );
  const magDb = new Array<number>(freqs.length).fill(0);
  const phaseRad = new Array<number>(freqs.length).fill(0);

  for (let i = 0; i < freqs.length; i++) {
    let sumDb = 0;
    let sumPhase = 0;
    for (let j = 0; j < coeffsList.length; j++) {
      const r = evaluateBiquadResponse(coeffsList[j], freqs[i], sampleRate);
      sumDb += r.magDb;
      sumPhase += r.phaseRad;
    }
    magDb[i] = sumDb;
    phaseRad[i] = sumPhase;
  }

  return { magDb, phaseRad };
}

/**
 * Returns the maximum positive boost (in dB) of the EQ chain across 20 Hz - 20 kHz.
 * Used for automatic zero-clipping headroom compensation.
 */
export function computePeakBoostDb(
  bands: EQBand[],
  sampleRate = 48000,
  depthScale = 1
): number {
  const freqs = buildLogFrequencies(180, 20, 20000);
  const { magDb } = evaluateChainResponse(bands, freqs, sampleRate, depthScale);
  let maxDb = 0;
  for (let i = 0; i < magDb.length; i++) {
    if (magDb[i] > maxDb) maxDb = magDb[i];
  }
  return Math.max(0, maxDb);
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function formatFreq(hz: number): string {
  if (hz >= 1000) {
    return `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2).replace(/\.00$/, '')} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}
