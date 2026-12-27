import { describe, it, expect } from 'vitest';
import {
  computeAutoHeadroomDb,
  computeLoudnessMatchGainDb,
  dbToLinear,
  simulateTruePeakLimit
} from '../dsp/loudness';

describe('Loudness matching & zero-clipping safety', () => {
  it('computes negative headroom when positive boosts are active', () => {
    const hr = computeAutoHeadroomDb(
      [{ id: '1', enabled: true, type: 'lowshelf', freq: 105, gainDb: 6, q: 0.71 }],
      [],
      1.0
    );
    expect(hr).toBeLessThan(-5.5);
  });

  it('matches wet vs dry RMS accurately within bounds', () => {
    const delta = computeLoudnessMatchGainDb(0.25, 0.5);
    expect(delta).toBeCloseTo(6.02, 1);
    expect(computeLoudnessMatchGainDb(0.01, 1.0, 12)).toBe(12);
  });

  it('strictly enforces peak limiter ceiling on loud transients', () => {
    const sr = 48000;
    const input = new Float32Array(1024);
    for (let i = 0; i < input.length; i++) {
      input[i] = Math.sin((2 * Math.PI * 1000 * i) / sr) * 2.5; // +8 dBFS overload
    }
    const ceilingDb = -0.3;
    const ceilingLin = dbToLinear(ceilingDb);
    const res = simulateTruePeakLimit(input, ceilingDb, sr);
    let maxAbs = 0;
    for (let i = 0; i < res.output.length; i++) {
      maxAbs = Math.max(maxAbs, Math.abs(res.output[i]));
    }
    expect(maxAbs).toBeLessThanOrEqual(ceilingLin + 1e-6);
    expect(res.maxReductionDb).toBeGreaterThan(5);
  });
});
