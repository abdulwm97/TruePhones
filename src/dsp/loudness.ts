import type { EQBand } from '../types/audio';
import { computePeakBoostDb } from './biquad';

/**
 * Computes safe pre-attenuation headroom (negative or zero dB) so heavy calibration
 * boosts or speaker coloration curves never clip internally.
 */
export function computeAutoHeadroomDb(
  calibrationBands: EQBand[],
  colorationBands: EQBand[],
  correctionDepth: number,
  sampleRate = 48000
): number {
  const calPeak = computePeakBoostDb(calibrationBands, sampleRate, correctionDepth);
  const colPeak = computePeakBoostDb(colorationBands, sampleRate, 1);
  // Reserve an additional 0.5 dB safety margin for inter-sample peaks
  const totalBoost = calPeak + colPeak * 0.75 + (calPeak > 0.1 || colPeak > 0.1 ? 0.5 : 0);
  return -Math.min(18, Math.round(totalBoost * 10) / 10);
}

/**
 * Calculates loudness-match gain adjustment (in dB) to match processed audio to dry RMS
 * (or vice versa) without excessive pumping.
 */
export function computeLoudnessMatchGainDb(
  dryRms: number,
  wetRms: number,
  maxAdjustDb = 12
): number {
  const safeDry = Math.max(1e-5, dryRms);
  const safeWet = Math.max(1e-5, wetRms);
  const rawDb = 20 * Math.log10(safeWet / safeDry);
  return Math.max(-maxAdjustDb, Math.min(maxAdjustDb, rawDb));
}

/**
 * Pure reference lookahead peak limiter matching the AudioWorklet safety stage.
 * Guarantees every output sample stays <= ceilingDb (linear amplitude).
 */
export function simulateTruePeakLimit(
  input: Float32Array,
  ceilingDb = -0.3,
  sampleRate = 48000
): { output: Float32Array; maxReductionDb: number } {
  const ceiling = Math.pow(10, Math.min(-0.05, ceilingDb) / 20);
  const lookaheadSamples = Math.max(1, Math.round(sampleRate * 0.002));
  const releaseCoeff = Math.exp(-1 / (sampleRate * 0.065));
  const attackCoeff = Math.exp(-1 / (sampleRate * 0.001));

  const out = new Float32Array(input.length);
  const ring = new Float32Array(lookaheadSamples);
  let idx = 0;
  let gain = 1;
  let maxReductionDb = 0;

  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const delayed = ring[idx];
    ring[idx] = x;
    idx = (idx + 1) % lookaheadSamples;

    const absX = Math.abs(x);
    const targetGain = absX > ceiling ? ceiling / absX : 1;
    if (targetGain < gain) {
      gain = attackCoeff * gain + (1 - attackCoeff) * targetGain;
    } else {
      gain = releaseCoeff * gain + (1 - releaseCoeff) * targetGain;
    }

    // Hard safety clamp on delayed sample to strictly prevent any overshoot
    let y = delayed * gain;
    if (y > ceiling) y = ceiling;
    else if (y < -ceiling) y = -ceiling;

    out[i] = y;
    const grDb = -20 * Math.log10(Math.max(1e-6, gain));
    if (grDb > maxReductionDb) maxReductionDb = grDb;
  }

  return { output: out, maxReductionDb };
}

export function linearToDb(linear: number): number {
  if (linear <= 1e-6) return -96;
  return Math.max(-96, 20 * Math.log10(linear));
}

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}
