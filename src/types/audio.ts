export type EQFilterType =
  | 'peaking'
  | 'lowshelf'
  | 'highshelf'
  | 'lowpass'
  | 'highpass'
  | 'notch'
  | 'allpass';

export interface EQBand {
  id: string;
  enabled: boolean;
  type: EQFilterType;
  freq: number;
  gainDb: number;
  q: number;
}

export type HeadphoneType = 'open-back' | 'closed-back' | 'iem';

export interface HeadphoneProfile {
  id: string;
  brand: string;
  model: string;
  type: HeadphoneType;
  impedanceOhms: number;
  target: string;
  source?: string;
  measurementUrl?: string;
  preampDb: number;
  bands: EQBand[];
  isCustom?: boolean;
}

export type TargetCurveId =
  | 'harman-2018'
  | 'soundguys'
  | 'studio-flat'
  | 'diffuse-field';

export interface RoomSizeMeters {
  width: number;
  length: number;
  height: number;
}

export type EnvironmentCategory = 'studios' | 'cars' | 'phones-portable' | 'club-home';

export type StudioSpeakerId =
  | 'nearfields'
  | 'white-cone'
  | 'midfields'
  | 'flush-mains'
  | 'mono-cube';

export interface StudioSpeakerProfile {
  id: StudioSpeakerId;
  name: string;
  shortLabel: string;
  description: string;
  lowCutHz: number;
  highCutHz: number;
  stereoWidth: number;
  monoSum: boolean;
  dispersionAngleDeg: number;
  makeupGainDb?: number;
  colorationBands: EQBand[];
}

export type VenueMode = 'primary' | 'secondary';

export interface FavoriteCombo {
  id: string;
  environmentId: string;
  studioSpeakerId?: StudioSpeakerId;
  venueMode: VenueMode;
}

export interface VenueModeProfile {
  id: string;
  label: string;
  lowCutHz: number;
  highCutHz: number;
  rt60Sec: number;
  lowRt60Sec?: number;
  earlyReflectionGain: number;
  lateReverbGain: number;
  dampingHz: number;
  stereoWidth: number;
  monoLowHz?: number;
  microDriverDrive: number;
  makeupGainDb?: number;
  colorationBands: EQBand[];
}

export interface EnvironmentPreset {
  id: string;
  name: string;
  category: EnvironmentCategory;
  shortLabel: string;
  description: string;
  backdropKey: string;
  lowCutHz: number;
  highCutHz: number;
  colorationBands: EQBand[];
  roomSizeMeters: RoomSizeMeters;
  rt60Sec: number;
  lowRt60Sec?: number;
  earlyReflectionGain: number;
  earlyReflectionDelaysMs: number[];
  lateReverbGain: number;
  dampingHz: number;
  defaultCrossfeed: number;
  defaultAirPreservation: number;
  stereoWidth: number;
  monoSum: boolean;
  microDriverDrive: number; // 0 for studios, 0.15..0.72 for consumer/portable
  monoLowHz?: number; // e.g., 140 for Nightclub PA
  makeupGainDb?: number;
  altMode?: VenueModeProfile;
}

export interface HRTFConfig {
  headWidthCm: number;
  pinnaNotch1Hz: number;
  pinnaNotch2Hz: number;
  pinnaDepthDb: number;
  torsoBounce: number; // 0..1
  frontBackContrast: number; // 0..1
  useCustomIR: boolean;
}

export interface CustomHRIR {
  name: string;
  format: 'wav' | 'sofa-json';
  sampleRate: number;
  channels: 1 | 2 | 4;
  leftTaps: number[]; // LL in true-stereo, L in stereo
  rightTaps: number[]; // RR in true-stereo, R in stereo
  lrTaps?: number[]; // L_in -> R_ear (4-ch true-stereo)
  rlTaps?: number[]; // R_in -> L_ear (4-ch true-stereo)
  azimuthCount?: number;
}

export interface SpeakerNode {
  id: string;
  label: string;
  channelIndex: number;
  azimuthDeg: number; // 0 front, negative left, positive right
  elevationDeg: number; // 0 ear-level, +35..+45 height
  distanceMeters: number;
  isLfe: boolean;
  defaultGainDb: number;
}

export type SpeakerLayoutId = '2.0' | '5.1' | '7.1' | '7.1.4';

export interface SpeakerLayout {
  id: SpeakerLayoutId;
  name: string;
  shortName: string;
  description: string;
  speakers: SpeakerNode[];
}

export interface SpeakerOverride {
  azimuthDeg: number;
  distanceMeters: number;
  gainDb: number;
  muted: boolean;
  solo: boolean;
}

export type CrossfeedMode = 'phase-safe' | 'ms-contour' | 'natural' | 'off';

export interface RoomSettings {
  enabled: boolean;
  environmentId: string;
  studioSpeakerId: StudioSpeakerId;
  venueMode: VenueMode;
  roomAmbience: number; // 0..1.5
  earlyReflections: number; // 0..1.5
  roomTone: number; // 0..1 (scales room/speaker EQ coloration independently from FDN/ER)
  stereoWidth: number; // 0..1.5
  monoSum: boolean;
  crossfeedMode: CrossfeedMode;
  crossfeedAmount: number; // 0..1
  airPreservation: number; // 0..1 (HF crossover bypass to prevent smearing)
  airCrossoverHz: number; // 4000..14000
  useStudioBRIR: boolean;
  brirWetMix: number; // 0..1
  brirApplySpeakerTone: boolean;
  brirForceDiffuseField: boolean; // force Diffuse Field target when auditioning pre-DF-equalized BRIR sets
  speakerTrims: Record<string, number>; // `${envId}:${groupId}` -> -3.0..+3.0 dB
  outputTiltDb: number; // -3.0..+3.0 dB/oct centered at 1 kHz
}

export interface ProtectionSettings {
  autoHeadroom: boolean;
  limiterEnabled: boolean;
  limiterCeilingDb: number; // -3.0 .. -0.1
  loudnessMatchedBypass: boolean;
  bypassed: boolean;
  outputTrimDb: number;
}

export interface MultichannelSettings {
  layoutId: SpeakerLayoutId;
  upmixStereo: boolean;
  lfeGainDb: number;
  lfeCrossoverHz: 80 | 120;
  speakerOverrides: Record<string, SpeakerOverride>;
}

export interface UnitVarianceTrim {
  bassDb: number;
  midDb: number;
  trebleDb: number;
  balanceDb: number; // -2.0 .. +2.0 dB L/R balance trim
}

export type MonitorSoloChannel = 'none' | 'left' | 'right';
export type MonitorBandSolo = 'off' | 'low' | 'mid' | 'high';

export interface MonitorControllerSettings {
  mono: boolean;
  singleCenterSpeaker: boolean; // True single virtual center speaker (0°, bypasses ±30° ITD crossfeed)
  dim: boolean;
  sideOnly: boolean;
  soloChannel: MonitorSoloChannel;
  swapLR: boolean;
  polarityInvert: boolean;
  bandSolo: MonitorBandSolo;
}

export interface DSPState {
  selectedHeadphoneId: string;
  customProfiles: HeadphoneProfile[];
  activeBands: EQBand[];
  correctionDepth: number; // 0..1
  detailDepth: number; // 0..1 (scales Q >= 2.5 && freq >= 2000 Hz bands only)
  targetCurve: TargetCurveId;
  unitTrim: UnitVarianceTrim;
  room: RoomSettings;
  hrtf: HRTFConfig;
  customHRIR: CustomHRIR | null;
  studioBRIR: CustomHRIR | null;
  multichannel: MultichannelSettings;
  protection: ProtectionSettings;
  monitor: MonitorControllerSettings;
}

export interface SnapshotSlot {
  label: string;
  populated: boolean;
  state: DSPState | null;
}

export interface MeterSnapshot {
  inLufs: number;
  outLufs: number;
  inPeakDb: number;
  outPeakDb: number;
  gainReductionDb: number;
  loudnessDeltaDb: number;
  headroomDb: number;
  latencyMs: number;
  clipped: boolean;
  inputChannels: number;
  outPeakLDb?: number;
  outPeakRDb?: number;
  phaseCorrelation?: number;
  channelLevelsDb?: number[];
}

export type AudioSourceMode =
  | 'system-loopback'
  | 'live-input'
  | 'pink-noise'
  | 'sine-sweep'
  | 'file';

export type AppTab = 'calibration' | 'room' | 'hrtf' | 'multichannel';
