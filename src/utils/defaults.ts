import headphonesJson from '@shared/headphones-catalog.json';
import environmentsJson from '@shared/environments.json';
import studioSpeakersJson from '@shared/studio-speakers.json';
import speakerLayoutsJson from '@shared/speaker-layouts.json';
import type {
  CrossfeedMode,
  DSPState,
  EnvironmentPreset,
  FavoriteCombo,
  HeadphoneProfile,
  MeterSnapshot,
  SnapshotSlot,
  SpeakerLayout,
  SpeakerLayoutId,
  StudioSpeakerId,
  StudioSpeakerProfile,
  TargetCurveId,
  VenueMode
} from '../types/audio';
import { DEFAULT_HRTF_CONFIG } from '../dsp/hrtfModel';
import { STAGE_CONFIGS, resolveStudioSpeakerForRoom } from '../data/stageConfig';

export const HEADPHONES_CATALOG = headphonesJson as HeadphoneProfile[];
export const ENVIRONMENTS = environmentsJson as EnvironmentPreset[];
export const STUDIO_SPEAKERS = studioSpeakersJson as StudioSpeakerProfile[];
export const SPEAKER_LAYOUTS = speakerLayoutsJson as Record<SpeakerLayoutId, SpeakerLayout>;

export function migrateEnvironmentId(id: string): {
  environmentId: string;
  studioSpeakerId?: StudioSpeakerId;
} {
  if (ENVIRONMENTS.some((e) => e.id === id)) {
    return { environmentId: id };
  }
  const legacyMap: Record<string, { environmentId: string; studioSpeakerId?: StudioSpeakerId }> = {
    'studio-nearfield': { environmentId: 'studio-british', studioSpeakerId: 'nearfields' },
    'studio-midfield': { environmentId: 'studio-british', studioSpeakerId: 'midfields' },
    'studio-main': { environmentId: 'studio-la-pop', studioSpeakerId: 'flush-mains' },
    'studio-auratone': { environmentId: 'studio-british', studioSpeakerId: 'mono-cube' },
    'consumer-car': { environmentId: 'car-luxury' },
    'consumer-smartphone': { environmentId: 'phone-flagship' }
  };
  return legacyMap[id] || { environmentId: ENVIRONMENTS[0].id };
}

const VALID_TARGET_CURVES: ReadonlySet<TargetCurveId> = new Set<TargetCurveId>([
  'harman-2018',
  'soundguys',
  'studio-flat',
  'diffuse-field'
]);

export function migrateTargetCurveId(id: string | undefined | null): TargetCurveId {
  if (id && VALID_TARGET_CURVES.has(id as TargetCurveId)) {
    return id as TargetCurveId;
  }
  return 'harman-2018';
}

export function normalizePersistedState(
  loaded: Partial<DSPState> | null | undefined,
  fallback: DSPState = createDefaultState()
): DSPState {
  if (!loaded) return fallback;
  const migrated = migrateEnvironmentId(
    loaded.room?.environmentId || ENVIRONMENTS[0].id
  );
  const targetEnv =
    ENVIRONMENTS.find((e) => e.id === migrated.environmentId) || ENVIRONMENTS[0];
  const rawSp =
    migrated.studioSpeakerId ||
    loaded.room?.studioSpeakerId ||
    fallback.room.studioSpeakerId;
  const syncedSpeakerId =
    targetEnv.category === 'studios'
      ? resolveStudioSpeakerForRoom(targetEnv.id, rawSp)
      : rawSp;
  const safeVenueMode: VenueMode =
    loaded.room?.venueMode === 'secondary' && Boolean(targetEnv.altMode)
      ? 'secondary'
      : 'primary';

  const rawRoom = (loaded.room || {}) as Partial<DSPState['room']> & {
    brirBypassTargetTilt?: boolean;
  };
  const { brirBypassTargetTilt: legacyBrirBypass, ...cleanRawRoom } = rawRoom;
  const migratedForceDf = Boolean(
    cleanRawRoom.brirForceDiffuseField ?? legacyBrirBypass
  );

  return {
    ...fallback,
    ...loaded,
    targetCurve: migrateTargetCurveId(loaded.targetCurve),
    room: {
      ...fallback.room,
      ...cleanRawRoom,
      environmentId: migrated.environmentId,
      studioSpeakerId: syncedSpeakerId,
      venueMode: safeVenueMode,
      useStudioBRIR: loaded.studioBRIR ? Boolean(cleanRawRoom.useStudioBRIR) : false,
      brirForceDiffuseField: migratedForceDf,
      speakerTrims: { ...(cleanRawRoom.speakerTrims || {}) },
      roomTone:
        typeof cleanRawRoom.roomTone === 'number' &&
        Number.isFinite(cleanRawRoom.roomTone)
          ? Math.max(0, Math.min(1, cleanRawRoom.roomTone))
          : 1.0,
      outputTiltDb:
        typeof cleanRawRoom.outputTiltDb === 'number' &&
        Number.isFinite(cleanRawRoom.outputTiltDb)
          ? Math.max(-3, Math.min(3, cleanRawRoom.outputTiltDb))
          : 0
    },
    detailDepth:
      typeof loaded.detailDepth === 'number' && Number.isFinite(loaded.detailDepth)
        ? Math.max(0, Math.min(1, loaded.detailDepth))
        : 1.0,
    hrtf: { ...fallback.hrtf, ...(loaded.hrtf || {}) },
    multichannel: { ...fallback.multichannel, ...(loaded.multichannel || {}) },
    protection: { ...fallback.protection, ...(loaded.protection || {}) },
    unitTrim: {
      ...fallback.unitTrim,
      ...(loaded.unitTrim || {}),
      balanceDb:
        typeof loaded.unitTrim?.balanceDb === 'number' &&
        Number.isFinite(loaded.unitTrim.balanceDb)
          ? Math.max(-2, Math.min(2, loaded.unitTrim.balanceDb))
          : 0
    },
    monitor: { ...fallback.monitor, ...(loaded.monitor || {}) }
  };
}

export const DEFAULT_METERS: MeterSnapshot = {
  inLufs: -70,
  outLufs: -70,
  inPeakDb: -96,
  outPeakDb: -96,
  gainReductionDb: 0,
  loudnessDeltaDb: 0,
  headroomDb: 0,
  latencyMs: 0,
  clipped: false,
  inputChannels: 2,
  outPeakLDb: -96,
  outPeakRDb: -96,
  phaseCorrelation: 0,
  channelLevelsDb: new Array(12).fill(-96)
};

export const STUDIO_DEFAULT_SPEAKERS: Record<string, StudioSpeakerId> = {
  'studio-british': 'midfields',
  'studio-la-pop': 'flush-mains',
  'studio-mastering': 'midfields', // Mastering Towers group (archId: 'mastering-towers')
  'studio-home': 'nearfields',
  'classic-large-studio': 'midfields'
};

export function getDefaultSpeakerForStudio(envId: string): StudioSpeakerId {
  return STUDIO_DEFAULT_SPEAKERS[envId] || 'nearfields';
}

export function createDefaultState(): DSPState {
  const defaultHp =
    HEADPHONES_CATALOG.find((h) => h.id === 'sennheiser-hd-600') || HEADPHONES_CATALOG[0];
  const defaultEnv = ENVIRONMENTS[0];
  const defaultSpId = getDefaultSpeakerForStudio(defaultEnv.id);
  const defaultSp = STUDIO_SPEAKERS.find((s) => s.id === defaultSpId);

  return {
    selectedHeadphoneId: defaultHp.id,
    customProfiles: [],
    activeBands: defaultHp.bands.map((b) => ({ ...b })),
    correctionDepth: 1.0,
    detailDepth: 1.0,
    targetCurve: 'harman-2018',
    unitTrim: { bassDb: 0, midDb: 0, trebleDb: 0, balanceDb: 0 },
    room: {
      enabled: true,
      environmentId: defaultEnv.id,
      studioSpeakerId: defaultSpId,
      venueMode: 'primary',
      roomAmbience: 0.85,
      earlyReflections: 0.9,
      roomTone: 1.0,
      stereoWidth: defaultSp ? defaultSp.stereoWidth : defaultEnv.stereoWidth,
      monoSum: defaultSp ? defaultSp.monoSum : defaultEnv.monoSum,
      crossfeedMode: 'phase-safe',
      crossfeedAmount: defaultEnv.defaultCrossfeed,
      airPreservation: defaultEnv.defaultAirPreservation,
      airCrossoverHz: 8000,
      useStudioBRIR: false,
      brirWetMix: 1.0,
      brirApplySpeakerTone: false,
      brirForceDiffuseField: false,
      speakerTrims: {},
      outputTiltDb: 0
    },
    hrtf: { ...DEFAULT_HRTF_CONFIG },
    customHRIR: null,
    studioBRIR: null,
    multichannel: {
      layoutId: '2.0',
      upmixStereo: false,
      lfeGainDb: 0,
      lfeCrossoverHz: 120,
      speakerOverrides: {}
    },
    protection: {
      autoHeadroom: true,
      limiterEnabled: true,
      limiterCeilingDb: -0.3,
      loudnessMatchedBypass: true,
      bypassed: false,
      outputTrimDb: 0
    },
    monitor: {
      mono: false,
      singleCenterSpeaker: false,
      dim: false,
      sideOnly: false,
      soloChannel: 'none',
      swapLR: false,
      polarityInvert: false,
      bandSolo: 'off'
    }
  };
}

export function createEmptySnapshots(): SnapshotSlot[] {
  return ['A', 'B', 'C', 'D'].map((label) => ({
    label,
    populated: false,
    state: null
  }));
}

/**
 * Physical speaker-geometry multiplier applied to the user's crossfeed amount
 * without overwriting the user's slider or preset selection.
 */
export function getCrossfeedGeometryScale(
  envId: string,
  speakerId: StudioSpeakerId,
  venueMode: VenueMode
): number {
  // Check zero-crossfeed profiles first so 'studio-closed-back' never matches startsWith('studio-')
  if (
    envId === 'home-earbuds' ||
    envId === 'over-ear-anc' ||
    envId === 'studio-closed-back'
  ) {
    return 0.0; // sealed headphone/in-ear: zero acoustic crosstalk
  }
  if (envId === 'phone-budget-mono' || envId === 'cafe-ceiling') {
    return 0.0; // mono-summed 0° center
  }
  if (envId === 'phone-flagship' || envId === 'portable-laptop' || envId === 'portable-bluetooth') {
    return 0.85;
  }
  if (envId === 'home-tv-soundbar') {
    return venueMode === 'secondary' ? 1.05 : 0.85; // Hi-Fi Bookshelves vs TV Soundbar
  }
  if (envId === 'venue-club-pa') {
    return venueMode === 'secondary' ? 1.05 : 1.15; // DJ Booth vs Dancefloor PA
  }
  if (envId === 'outdoor-festival') {
    return 1.15; // wide open-air FOH line arrays
  }
  if (envId === 'classic-large-studio' || envId.startsWith('studio-')) {
    if (envId === 'studio-mastering' && speakerId === 'midfields') return 1.15; // Mastering Towers
    if (speakerId === 'flush-mains') return 1.15;
    if (speakerId === 'midfields') return 1.05;
    if (speakerId === 'mono-cube') return 0.0; // mono-summed 0° center
    return 1.0; // nearfields / white-cone
  }
  // Cars
  return 1.0;
}

export function computeEffectiveCrossfeed(
  userAmount: number,
  geometryScale: number,
  mode: CrossfeedMode
): number {
  if (mode === 'off') return 0;
  return Math.min(1, Math.max(0, userAmount * geometryScale));
}

export const FAVORITES_STORAGE_KEY = 'truephones_favorites_v1';
export const ADVANCED_DSP_STORAGE_KEY = 'truephones_advanced_dsp_v1';

export const DEFAULT_FAVORITES: FavoriteCombo[] = [
  {
    id: 'studio-british:white-cone:primary',
    environmentId: 'studio-british',
    studioSpeakerId: 'white-cone',
    venueMode: 'primary'
  },
  {
    id: 'car-suv-sub::primary',
    environmentId: 'car-suv-sub',
    venueMode: 'primary'
  },
  {
    id: 'phone-flagship::primary',
    environmentId: 'phone-flagship',
    venueMode: 'primary'
  },
  {
    id: 'venue-club-pa::primary',
    environmentId: 'venue-club-pa',
    venueMode: 'primary'
  }
];

export function makeFavoriteId(
  envId: string,
  speakerId?: StudioSpeakerId,
  venueMode: VenueMode = 'primary'
): string {
  const env = ENVIRONMENTS.find((e) => e.id === envId);
  const isStudio = env?.category === 'studios';
  return `${envId}:${isStudio ? speakerId || 'nearfields' : ''}:${isStudio ? 'primary' : venueMode}`;
}

export function getFavoriteLabel(fav: FavoriteCombo): string {
  const env = ENVIRONMENTS.find((e) => e.id === fav.environmentId);
  if (!env) return fav.environmentId;
  if (env.category === 'studios') {
    const spId = fav.studioSpeakerId || 'nearfields';
    const sp = STUDIO_SPEAKERS.find((s) => s.id === spId);
    const stageGroup = STAGE_CONFIGS[env.id]?.groups.find((g) => g.speakerId === spId);
    const roomPrefix =
      env.id === 'studio-british'
        ? 'Soho'
        : env.id === 'studio-la-pop'
          ? 'Sunset'
          : env.id === 'studio-mastering'
            ? 'Master'
            : env.id === 'studio-home'
              ? 'Home'
              : env.id === 'classic-large-studio'
                ? 'Classic'
                : env.shortLabel;
    return `${roomPrefix} · ${stageGroup?.dockLabel || sp?.shortLabel || spId}`;
  }
  if (fav.venueMode === 'secondary' && env.altMode) {
    return `${env.shortLabel} · ${env.altMode.label}`;
  }
  return env.shortLabel;
}

export function formatSnapshotSummary(snapState: DSPState | null): string {
  if (!snapState) return 'Empty';
  if (!snapState.room.enabled) return 'EQ Only (Room Off)';
  if (snapState.room.useStudioBRIR && snapState.studioBRIR) {
    return `BRIR · ${snapState.studioBRIR.name}`;
  }
  const env = ENVIRONMENTS.find((e) => e.id === snapState.room.environmentId);
  if (!env) return 'Unknown Room';
  const stageCfg = STAGE_CONFIGS[env.id];
  const baseName = stageCfg?.stageTitle || env.name;
  if (env.category === 'studios') {
    const spId = snapState.room.studioSpeakerId;
    const sp = STUDIO_SPEAKERS.find((s) => s.id === spId);
    const stageGroup = stageCfg?.groups.find((g) => g.speakerId === spId);
    return `${baseName} · ${stageGroup?.dockLabel || sp?.shortLabel || spId}`;
  }
  if (snapState.room.venueMode === 'secondary' && env.altMode) {
    return `${baseName} · ${env.altMode.label}`;
  }
  return baseName;
}

export function loadFavorites(): FavoriteCombo[] {
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return DEFAULT_FAVORITES.map((f) => ({ ...f }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_FAVORITES.map((f) => ({ ...f }));
    const valid = parsed
      .filter(
        (item): item is FavoriteCombo =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.environmentId === 'string' &&
          ENVIRONMENTS.some((e) => e.id === item.environmentId)
      )
      .slice(0, 6)
      .map((item) => ({
        id: item.id,
        environmentId: item.environmentId,
        studioSpeakerId: item.studioSpeakerId,
        venueMode: item.venueMode === 'secondary' ? ('secondary' as VenueMode) : ('primary' as VenueMode)
      }));
    return valid;
  } catch {
    return DEFAULT_FAVORITES.map((f) => ({ ...f }));
  }
}

export function saveFavorites(favorites: FavoriteCombo[]): void {
  try {
    window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites.slice(0, 6)));
  } catch {
    // ignore storage errors
  }
}

export interface QuickSwitchTarget {
  id: string;
  envId: string;
  envName: string;
  shortLabel: string;
  category: EnvironmentPreset['category'];
  categoryLabel: string;
  speakerId?: StudioSpeakerId;
  speakerLabel?: string;
  venueMode: VenueMode;
  rt60Sec: number;
  searchText: string;
}

const CATEGORY_LABEL_MAP: Record<EnvironmentPreset['category'], string> = {
  studios: 'Studios',
  cars: 'Cars',
  'phones-portable': 'Phones & Portable',
  'club-home': 'Club & Home'
};

export function buildAllQuickSwitchTargets(): QuickSwitchTarget[] {
  const targets: QuickSwitchTarget[] = [];
  for (const env of ENVIRONMENTS) {
    const categoryLabel = CATEGORY_LABEL_MAP[env.category];
    const stageCfg = STAGE_CONFIGS[env.id];
    const baseName = stageCfg?.stageTitle || env.name;
    if (env.category === 'studios') {
      for (const sp of STUDIO_SPEAKERS) {
        const group = stageCfg?.groups.find((g) => g.speakerId === sp.id);
        const spLabel = group?.label || sp.name;
        const dockLabel = group?.dockLabel || sp.shortLabel;
        targets.push({
          id: `${env.id}:${sp.id}:primary`,
          envId: env.id,
          envName: env.name,
          shortLabel: baseName,
          category: env.category,
          categoryLabel,
          speakerId: sp.id,
          speakerLabel: dockLabel,
          venueMode: 'primary',
          rt60Sec: env.rt60Sec,
          searchText: `${env.name} ${env.shortLabel} ${baseName} ${categoryLabel} ${sp.name} ${sp.shortLabel} ${spLabel} ${dockLabel}`.toLowerCase()
        });
      }
    } else {
      targets.push({
        id: `${env.id}::primary`,
        envId: env.id,
        envName: env.name,
        shortLabel: env.shortLabel,
        category: env.category,
        categoryLabel,
        venueMode: 'primary',
        rt60Sec: env.rt60Sec,
        searchText: `${env.name} ${env.shortLabel} ${baseName} ${categoryLabel} ${env.description}`.toLowerCase()
      });
      if (env.altMode) {
        targets.push({
          id: `${env.id}::secondary`,
          envId: env.id,
          envName: env.name,
          shortLabel: env.shortLabel,
          category: env.category,
          categoryLabel,
          speakerLabel: env.altMode.label,
          venueMode: 'secondary',
          rt60Sec: env.altMode.rt60Sec,
          searchText: `${env.name} ${env.shortLabel} ${baseName} ${categoryLabel} ${env.altMode.label}`.toLowerCase()
        });
      }
    }
  }
  return targets;
}
