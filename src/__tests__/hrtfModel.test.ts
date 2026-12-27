import { describe, it, expect } from 'vitest';
import {
  DEFAULT_HRTF_CONFIG,
  computeMaxItdMicroseconds,
  computeSpeakerHRTF
} from '../dsp/hrtfModel';
import { generateSyntheticStudioBRIR, parseWavBRIR } from '../dsp/sofaParser';

describe('Personalized HRTF model', () => {
  it('scales maximum ITD proportionally with head width', () => {
    const small = computeMaxItdMicroseconds(13.5);
    const medium = computeMaxItdMicroseconds(15.6);
    const large = computeMaxItdMicroseconds(18.5);
    expect(small).toBeLessThan(medium);
    expect(medium).toBeLessThan(large);
    expect(medium).toBeGreaterThan(500);
    expect(medium).toBeLessThan(800);
  });

  it('delays contralateral ear for left/right sources', () => {
    const leftSrc = computeSpeakerHRTF(-90, 0, 2.0, DEFAULT_HRTF_CONFIG);
    expect(leftSrc.rightDelayMs).toBeGreaterThan(leftSrc.leftDelayMs);
    expect(leftSrc.leftGain).toBeGreaterThan(leftSrc.rightGain);
    expect(leftSrc.rightShadowDb).toBeLessThan(0);

    const rightSrc = computeSpeakerHRTF(90, 0, 2.0, DEFAULT_HRTF_CONFIG);
    expect(rightSrc.leftDelayMs).toBeGreaterThan(rightSrc.rightDelayMs);
    expect(rightSrc.rightGain).toBeGreaterThan(rightSrc.leftGain);
  });

  it('shifts pinna notch upward for overhead height speakers', () => {
    const earLevel = computeSpeakerHRTF(-45, 0, 2.4, DEFAULT_HRTF_CONFIG);
    const elevated = computeSpeakerHRTF(-45, 40, 2.4, DEFAULT_HRTF_CONFIG);
    expect(elevated.pinnaNotch1FreqHz).toBeGreaterThan(earLevel.pinnaNotch1FreqHz);
    expect(elevated.torsoGain).toBeGreaterThan(earLevel.torsoGain);
  });

  it('decodes 4-channel WAVE_FORMAT_EXTENSIBLE Float32 true-stereo BRIRs and resamples cleanly', () => {
    const frames = 256;
    const ch = 4;
    const sr = 44100;
    const fmtSize = 40;
    const dataSize = frames * ch * 4;
    const buf = new ArrayBuffer(12 + 8 + fmtSize + 8 + dataSize);
    const view = new DataView(buf);
    const writeTag = (off: number, s: string) => {
      for (let i = 0; i < 4; i++) view.setUint8(off + i, s.charCodeAt(i));
    };
    writeTag(0, 'RIFF');
    view.setUint32(4, buf.byteLength - 8, true);
    writeTag(8, 'WAVE');
    writeTag(12, 'fmt ');
    view.setUint32(16, fmtSize, true);
    view.setUint16(20, 0xfffe, true); // WAVE_FORMAT_EXTENSIBLE
    view.setUint16(22, ch, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * ch * 4, true);
    view.setUint16(32, ch * 4, true);
    view.setUint16(34, 32, true);
    view.setUint16(36, 22, true); // cbSize
    view.setUint16(38, 32, true); // validBitsPerSample
    view.setUint32(40, 0, true); // channelMask
    view.setUint16(44, 3, true); // SubFormat = IEEE Float32
    writeTag(60, 'data');
    view.setUint32(64, dataSize, true);

    // Write distinct impulse per matrix channel (LL, LR, RL, RR)
    const setFrame = (f: number, ll: number, lr: number, rl: number, rr: number) => {
      const base = 68 + f * ch * 4;
      view.setFloat32(base, ll, true);
      view.setFloat32(base + 4, lr, true);
      view.setFloat32(base + 8, rl, true);
      view.setFloat32(base + 12, rr, true);
    };
    setFrame(0, 0.9, 0.0, 0.0, 0.8);
    setFrame(12, 0.0, 0.35, -0.3, 0.0);

    const parsed = parseWavBRIR('test-true-stereo.wav', buf, 48000);
    expect(parsed.error).toBeNull();
    expect(parsed.hrir).not.toBeNull();
    expect(parsed.hrir!.channels).toBe(4);
    expect(parsed.hrir!.sampleRate).toBe(48000);
    expect(parsed.hrir!.lrTaps).toBeDefined();
    expect(parsed.hrir!.rlTaps).toBeDefined();
    expect(parsed.hrir!.leftTaps.length).toBeGreaterThan(frames);

    const demo = generateSyntheticStudioBRIR('Demo', 48000);
    expect(demo.channels).toBe(4);
    expect(demo.leftTaps.length).toBeGreaterThan(10000);
  });
});
