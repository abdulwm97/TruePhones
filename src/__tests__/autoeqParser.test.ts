import { describe, it, expect } from 'vitest';
import { exportToAutoEQText, parseAutoEQText } from '../dsp/autoeqParser';

describe('AutoEQ / Oratory1990 parser', () => {
  it('parses EqualizerAPO ParametricEQ.txt format accurately', () => {
    const text = `
      Preamp: -6.2 dB
      Filter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.71
      Filter 2: ON PK Fc 190 Hz Gain -1.3 dB Q 0.95
      Filter 3: OFF PK Fc 1200 Hz Gain 2.0 dB Q 2.0
      Filter 4: ON HSC Fc 10500 Hz Gain 1.5 dB Q 0.71
    `;
    const res = parseAutoEQText(text, 'HD600_Oratory.txt');
    expect(res.profile).not.toBeNull();
    expect(res.profile!.preampDb).toBeCloseTo(-6.2, 1);
    expect(res.profile!.bands.length).toBe(4);
    expect(res.profile!.bands[0].type).toBe('lowshelf');
    expect(res.profile!.bands[2].enabled).toBe(false);
    expect(res.profile!.bands[3].type).toBe('highshelf');
  });

  it('converts GraphicEQ format to 10 parametric bands', () => {
    const text =
      'GraphicEQ: 25 4.2; 50 3.1; 100 1.2; 250 -1.5; 500 -0.4; 1000 0.2; 2000 1.8; 4000 -2.1; 8000 -3.2; 16000 1.0';
    const res = parseAutoEQText(text, 'CustomGEQ.txt');
    expect(res.profile).not.toBeNull();
    expect(res.profile!.bands.length).toBe(10);
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it('round-trips through exportToAutoEQText', () => {
    const bands = [
      { id: '1', enabled: true, type: 'lowshelf' as const, freq: 105, gainDb: 5.5, q: 0.71 },
      { id: '2', enabled: true, type: 'peaking' as const, freq: 3400, gainDb: -2.2, q: 2.5 }
    ];
    const exported = exportToAutoEQText('Test HP', bands, -6.0);
    const reParsed = parseAutoEQText(exported, 'Test HP');
    expect(reParsed.profile).not.toBeNull();
    expect(reParsed.profile!.bands.length).toBe(2);
    expect(reParsed.profile!.bands[1].gainDb).toBeCloseTo(-2.2, 1);
  });
});
