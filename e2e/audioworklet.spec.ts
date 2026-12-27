import { test, expect } from '@playwright/test';

test.describe('Layer 2: Headless Chromium OfflineAudioContext AudioWorklet Verification', () => {
  test('renders non-silent, non-clipped, NaN-free audio in EQ Only, Virtual Room, and HRTF 7.1.4 modes', async ({
    page
  }) => {
    await page.goto('/');

    const results = await page.evaluate(async () => {
      const sr = 48000;
      const frames = 24000; // 0.5 s stereo render per mode

      async function renderMode(mode: 'eq-only' | 'virtual-room' | 'hrtf-714') {
        const offline = new OfflineAudioContext(2, frames, sr);
        await offline.audioWorklet.addModule('./worklets/truephones-processor.js');

        // Stereo multi-tone + broadband source buffer
        const buf = offline.createBuffer(2, frames, sr);
        const l = buf.getChannelData(0);
        const r = buf.getChannelData(1);
        for (let i = 0; i < frames; i++) {
          const t = i / sr;
          l[i] =
            Math.sin(2 * Math.PI * 180 * t) * 0.25 +
            Math.sin(2 * Math.PI * 1200 * t) * 0.2 +
            Math.sin(2 * Math.PI * 6500 * t) * 0.1;
          r[i] =
            Math.sin(2 * Math.PI * 220 * t) * 0.22 +
            Math.sin(2 * Math.PI * 1500 * t) * 0.18 +
            Math.sin(2 * Math.PI * 8200 * t) * 0.08;
        }

        const src = offline.createBufferSource();
        src.buffer = buf;

        const node = new AudioWorkletNode(offline, 'truephones-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2]
        });

        const baseSpeakers20 = [
          {
            active: true, channelIndex: 0, isLfe: false, userGain: 1,
            leftGain: 0.9, rightGain: 0.55, leftDelayMs: 0, rightDelayMs: 0.26,
            torsoDelayMs: 0.7, torsoGain: 0.06, shadowFreqHz: 2200,
            leftShadowDb: 0.5, rightShadowDb: -4.5, pinnaNotch1FreqHz: 7800,
            pinnaNotch1GainDb: -3.2, pinnaNotch2FreqHz: 11800, pinnaNotch2GainDb: -2.0,
            frontBackPresenceDb: 1.2
          },
          {
            active: true, channelIndex: 1, isLfe: false, userGain: 1,
            leftGain: 0.55, rightGain: 0.9, leftDelayMs: 0.26, rightDelayMs: 0,
            torsoDelayMs: 0.7, torsoGain: 0.06, shadowFreqHz: 2200,
            leftShadowDb: -4.5, rightShadowDb: 0.5, pinnaNotch1FreqHz: 7800,
            pinnaNotch1GainDb: -3.2, pinnaNotch2FreqHz: 11800, pinnaNotch2GainDb: -2.0,
            frontBackPresenceDb: 1.2
          }
        ];

        const speakers714 = Array.from({ length: 12 }, (_, i) => ({
          ...baseSpeakers20[i % 2],
          channelIndex: i,
          isLfe: i === 3,
          leftGain: i % 2 === 0 ? 0.7 : 0.45,
          rightGain: i % 2 === 0 ? 0.45 : 0.7,
          pinnaNotch1FreqHz: i >= 8 ? 9400 : 7800
        }));

        node.port.postMessage({
          type: 'setConfig',
          payload: {
            calBands: [
              { type: 'lowshelf', freq: 105, gainDb: 5.5, q: 0.71 },
              { type: 'peaking', freq: 3158, gainDb: -1.8, q: 3.67 }
            ],
            room: {
              enabled: mode !== 'eq-only',
              earlyReflections: mode === 'eq-only' ? 0 : 0.9,
              roomAmbience: mode === 'eq-only' ? 0 : 0.85,
              stereoWidth: 1.0,
              monoSum: false,
              crossfeedMode: mode === 'eq-only' ? 'off' : 'phase-safe',
              crossfeedAmount: mode === 'eq-only' ? 0 : 0.35,
              airPreservation: 0.72,
              airCrossoverHz: 8000
            },
            env: {
              lowCutHz: 38,
              highCutHz: 20000,
              colorationBands: [],
              earlyReflectionGain: 0.24,
              earlyReflectionDelaysMs: [4.1, 6.3, 9.2, 12.7, 16.4, 21.8],
              lateReverbGain: 0.08,
              rt60Sec: 0.24,
              dampingHz: 6800
            },
            speakers: mode === 'hrtf-714' ? speakers714 : baseSpeakers20,
            multichannel: {
              upmixStereo: mode === 'hrtf-714',
              lfeGainDb: 0,
              lfeCrossoverHz: 120
            },
            protection: {
              headroomDb: -5.5,
              outputTrimDb: 0,
              limiterEnabled: true,
              limiterCeilingDb: -0.3,
              loudnessMatchedBypass: true,
              bypassed: false
            }
          }
        });

        src.connect(node);
        node.connect(offline.destination);
        src.start(0);

        const rendered = await offline.startRendering();
        const outL = rendered.getChannelData(0);
        const outR = rendered.getChannelData(1);

        let sumSq = 0;
        let peak = 0;
        let nonFinite = 0;
        for (let i = 0; i < outL.length; i++) {
          const a = outL[i];
          const b = outR[i];
          if (!Number.isFinite(a) || !Number.isFinite(b)) nonFinite++;
          sumSq += (a * a + b * b) * 0.5;
          peak = Math.max(peak, Math.abs(a), Math.abs(b));
        }
        return {
          mode,
          rms: Math.sqrt(sumSq / outL.length),
          peak,
          nonFinite
        };
      }

      return Promise.all([
        renderMode('eq-only'),
        renderMode('virtual-room'),
        renderMode('hrtf-714')
      ]);
    });

    for (const r of results) {
      expect(r.nonFinite, `${r.mode} non-finite samples`).toBe(0);
      expect(r.rms, `${r.mode} RMS (non-silent)`).toBeGreaterThan(0.01);
      expect(r.peak, `${r.mode} peak (non-silent)`).toBeGreaterThan(0.05);
      expect(r.peak, `${r.mode} peak (non-clipped <= -0.3 dBTP)`).toBeLessThanOrEqual(0.967);
    }
  });
});
