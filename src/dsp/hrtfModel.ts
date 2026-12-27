import type { HRTFConfig } from '../types/audio';

export const SPEED_OF_SOUND_M_S = 343;

export const DEFAULT_HRTF_CONFIG: HRTFConfig = {
  headWidthCm: 15.6,
  pinnaNotch1Hz: 7800,
  pinnaNotch2Hz: 11800,
  pinnaDepthDb: 7.5,
  torsoBounce: 0.42,
  frontBackContrast: 0.65,
  useCustomIR: false
};

export interface SpeakerHRTFParams {
  azimuthDeg: number;
  elevationDeg: number;
  distanceMeters: number;
  itdMs: number;
  leftDelayMs: number;
  rightDelayMs: number;
  leftGain: number;
  rightGain: number;
  leftShadowDb: number;
  rightShadowDb: number;
  shadowFreqHz: number;
  pinnaNotch1FreqHz: number;
  pinnaNotch1GainDb: number;
  pinnaNotch2FreqHz: number;
  pinnaNotch2GainDb: number;
  frontBackPresenceDb: number;
  torsoDelayMs: number;
  torsoGain: number;
}

/**
 * Computes maximum horizontal ITD (in microseconds) using Woodworth's spherical head formula.
 */
export function computeMaxItdMicroseconds(headWidthCm: number): number {
  const radiusM = Math.max(0.055, Math.min(0.11, headWidthCm / 200));
  const maxItdSec = (radiusM / SPEED_OF_SOUND_M_S) * (1 + Math.PI / 2);
  return Math.round(maxItdSec * 1_000_000);
}

/**
 * Computes personalized per-speaker binaural cues using:
 * - Woodworth-Schlosberg ITD (scaled by headWidthCm)
 * - Frequency-dependent head shadow ILD shelf
 * - Dual pinna elevation / front-back notches
 * - Subtle shoulder / torso bounce
 * - Distance inverse-law attenuation (normalized to 2.0 m reference)
 */
export function computeSpeakerHRTF(
  azimuthDeg: number,
  elevationDeg: number,
  distanceMeters: number,
  config: HRTFConfig
): SpeakerHRTFParams {
  // Wrap azimuth to [-180, 180]
  let az = ((azimuthDeg + 180) % 360 + 360) % 360 - 180;
  const el = Math.max(-45, Math.min(85, elevationDeg));
  const dist = Math.max(0.5, Math.min(12, distanceMeters));

  const azRad = (az * Math.PI) / 180;
  const elRad = (el * Math.PI) / 180;
  const absAzRad = Math.abs(azRad);

  // Project horizontal ear angle accounting for elevation (0 at zenith)
  const lateralAngle = Math.asin(Math.max(0, Math.min(1, Math.sin(absAzRad) * Math.cos(elRad))));
  const effectiveAbsAz = absAzRad > Math.PI / 2 ? Math.PI - lateralAngle : lateralAngle;

  // Woodworth ITD
  const radiusM = Math.max(0.055, Math.min(0.11, config.headWidthCm / 200));
  const itdFactor =
    effectiveAbsAz <= Math.PI / 2
      ? Math.sin(effectiveAbsAz) + effectiveAbsAz
      : Math.sin(Math.PI - effectiveAbsAz) + (Math.PI - effectiveAbsAz);
  const itdMs = ((radiusM / SPEED_OF_SOUND_M_S) * itdFactor) * 1000 * Math.cos(elRad * 0.75);

  const isRight = az > 0;
  const leftDelayMs = isRight ? itdMs : 0;
  const rightDelayMs = isRight ? 0 : itdMs;

  // Distance attenuation normalized to 2.0m
  const distAtten = Math.min(1.4, Math.max(0.35, 2.0 / dist));

  // Broadband ILD
  const latFactor = Math.sin(Math.abs(azRad)) * Math.cos(elRad); // 0 center/front/rear, 1 side
  const ildBroadbandDb = 4.2 * latFactor;
  const leftGain = distAtten * Math.pow(10, (isRight ? -ildBroadbandDb : ildBroadbandDb * 0.25) / 20);
  const rightGain = distAtten * Math.pow(10, (isRight ? ildBroadbandDb * 0.25 : -ildBroadbandDb) / 20);

  // Head-shadow high-frequency shelf on contralateral ear
  const shadowDb = -9.5 * latFactor;
  const leftShadowDb = isRight ? shadowDb : 1.0 * latFactor;
  const rightShadowDb = isRight ? 1.0 * latFactor : shadowDb;
  const shadowFreqHz = 1800 + (1 - latFactor) * 1400;

  // Front/Back contrast (-1 = pure rear, +1 = pure front)
  const frontness = Math.cos(azRad) * Math.cos(elRad);
  const fb = config.frontBackContrast;

  // Pinna notch 1 & 2 shift upward with elevation (classic Blauert / Shaw cue)
  const elShiftRatio = Math.pow(2, (el / 90) * 0.42);
  const fbShiftRatio = frontness < 0 ? 0.91 : 1.0;
  const pinnaNotch1FreqHz = Math.max(
    4500,
    Math.min(12000, config.pinnaNotch1Hz * elShiftRatio * fbShiftRatio)
  );
  const pinnaNotch2FreqHz = Math.max(
    8000,
    Math.min(16500, config.pinnaNotch2Hz * (1 + (el / 90) * 0.22))
  );

  // Deeper notches when sound is elevated or behind the listener
  const rearBoost = frontness < 0 ? Math.abs(frontness) * 0.55 * fb : 0;
  const elBoost = Math.max(0, el / 60) * 0.4;
  const pinnaNotch1GainDb = -config.pinnaDepthDb * (0.45 + rearBoost + elBoost);
  const pinnaNotch2GainDb = -config.pinnaDepthDb * (0.3 + Math.max(0, -el / 60) * 0.35 + (frontness > 0 ? 0.25 : 0.1));

  // Front speakers get subtle concha presence boost (~3.2 kHz), rear speakers get slight dip
  const frontBackPresenceDb = frontness * 2.2 * fb;

  // Torso / shoulder bounce delay increases with elevation
  const torsoDelayMs = 0.65 + Math.max(0, el / 90) * 0.75;
  const torsoGain = config.torsoBounce * (0.14 + 0.12 * Math.max(0, Math.sin(elRad)));

  return {
    azimuthDeg: az,
    elevationDeg: el,
    distanceMeters: dist,
    itdMs,
    leftDelayMs,
    rightDelayMs,
    leftGain,
    rightGain,
    leftShadowDb,
    rightShadowDb,
    shadowFreqHz,
    pinnaNotch1FreqHz,
    pinnaNotch1GainDb,
    pinnaNotch2FreqHz,
    pinnaNotch2GainDb,
    frontBackPresenceDb,
    torsoDelayMs,
    torsoGain
  };
}
