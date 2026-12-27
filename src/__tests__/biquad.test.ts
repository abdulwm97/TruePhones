import { describe, it, expect } from 'vitest';
import {
  computeBiquadCoeffs,
  evaluateBiquadResponse,
  evaluateChainResponse,
  computePeakBoostDb,
  getTargetCurveOffsetDb
} from '../dsp/biquad';

describe('biquad DSP math', () => {
  it('computes accurate peaking EQ gain at center frequency', () => {
    const coeffs = computeBiquadCoeffs(
      { enabled: true, type: 'peaking', freq: 1000, gainDb: 6, q: 1.41 },
      48000
    );
    const res = evaluateBiquadResponse(coeffs, 1000, 48000);
    expect(res.magDb).toBeCloseTo(6.0, 1);

    const far = evaluateBiquadResponse(coeffs, 50, 48000);
    expect(Math.abs(far.magDb)).toBeLessThan(0.2);
  });

  it('scales chain response by correctionDepth', () => {
    const bands = [
      { id: 'b1', enabled: true, type: 'lowshelf' as const, freq: 105, gainDb: 6, q: 0.71 }
    ];
    const full = evaluateChainResponse(bands, [30], 48000, 1.0);
    const half = evaluateChainResponse(bands, [30], 48000, 0.5);
    expect(full.magDb[0]).toBeGreaterThan(5.0);
    expect(half.magDb[0]).toBeCloseTo(full.magDb[0] * 0.5, 0);
  });

  it('computes peak boost for auto-headroom safely', () => {
    const bands = [
      { id: 'b1', enabled: true, type: 'peaking' as const, freq: 500, gainDb: 5.5, q: 2.0 },
      { id: 'b2', enabled: true, type: 'peaking' as const, freq: 4000, gainDb: -4.0, q: 2.0 }
    ];
    const peak = computePeakBoostDb(bands, 48000, 1.0);
    expect(peak).toBeGreaterThan(5.2);
    expect(peak).toBeLessThan(6.0);
  });

  it('differentiates studio target curves cleanly', () => {
    expect(getTargetCurveOffsetDb('harman-2018', 50)).toBe(0);
    expect(getTargetCurveOffsetDb('soundguys', 50)).toBeLessThan(-1.0);
    expect(getTargetCurveOffsetDb('soundguys', 3000)).toBeLessThan(-1.0);
    expect(getTargetCurveOffsetDb('soundguys', 10000)).toBeGreaterThan(1.0);
    expect(getTargetCurveOffsetDb('studio-flat', 50)).toBeLessThan(-2.5);
    expect(getTargetCurveOffsetDb('diffuse-field', 50)).toBeLessThan(-3.5);
  });
});
