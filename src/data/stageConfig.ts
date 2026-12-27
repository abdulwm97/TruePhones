import type { StudioSpeakerId, VenueMode } from '../types/audio';

export type HitboxRect = [number, number, number, number]; // [x%, y%, w%, h%]

export interface StageSpeakerBox {
  rect: HitboxRect;
  side?: 'left' | 'right' | 'center';
  accent?: 'cyan' | 'amber';
}

export type SpeakerArchId =
  | 'flush-mains'
  | 'midfields'
  | 'mastering-towers'
  | 'nearfields'
  | 'white-cone'
  | 'mono-cube'
  | 'dancefloor-pa'
  | 'dj-booth'
  | 'tv-soundbar'
  | 'hifi-bookshelves';

export interface StageSpeakerGroup {
  id: string;
  label: string; // Tooltip / full name
  dockLabel: string; // Concise dock button label
  speakerId?: StudioSpeakerId; // Syncs directly with studio DSP speaker profile
  venueMode?: VenueMode; // Syncs directly with dual-mode venue DSP profile
  archId?: SpeakerArchId; // Technical driver schematic identifier
  archSubtitle?: string; // Concise driver architecture description
  accent?: 'cyan' | 'amber';
  boxes: StageSpeakerBox[];
}

export interface EnvironmentStageConfig {
  envId: string;
  stageTitle: string;
  imageBase: string;
  defaultGroupId: string;
  groups: StageSpeakerGroup[];
}

export const STAGE_CONFIGS: Record<string, EnvironmentStageConfig> = {
  // ── STUDIOS (4) ──────────────────────────────────────────────────────────
  'studio-british': {
    envId: 'studio-british',
    stageTitle: 'Soho Console A',
    imageBase: 'british-console',
    defaultGroupId: 'midfields',
    groups: [
      {
        id: 'flush-mains',
        label: 'Flush Mains',
        dockLabel: 'Mains',
        speakerId: 'flush-mains',
        archId: 'flush-mains',
        archSubtitle: '2×15" + Horn · Soffit',
        boxes: [
          { rect: [18, 14, 18, 25], side: 'left' },
          { rect: [64, 14, 18, 25], side: 'right' }
        ]
      },
      {
        id: 'midfields',
        label: 'Midfields',
        dockLabel: 'Midfields',
        speakerId: 'midfields',
        archId: 'midfields',
        archSubtitle: '3-Way Midfield',
        boxes: [
          { rect: [11, 42, 10, 30], side: 'left' },
          { rect: [79, 42, 10, 30], side: 'right' }
        ]
      },
      {
        id: 'white-cone',
        label: 'White-Cone NS-10',
        dockLabel: 'White-Cone',
        speakerId: 'white-cone',
        archId: 'white-cone',
        archSubtitle: '2-Way White-Cone',
        boxes: [
          { rect: [32, 53, 9, 13], side: 'left' },
          { rect: [59, 53, 9, 13], side: 'right' }
        ]
      },
      {
        id: 'mono-cube',
        label: 'Mono Cube',
        dockLabel: 'Mono',
        speakerId: 'mono-cube',
        archId: 'mono-cube',
        archSubtitle: '5" Mono Cube',
        accent: 'amber',
        boxes: [{ rect: [47.5, 55, 5, 11], side: 'center' }]
      }
    ]
  },

  'studio-la-pop': {
    envId: 'studio-la-pop',
    stageTitle: 'Sunset Mains',
    imageBase: 'la-pop-mains',
    defaultGroupId: 'flush-mains',
    groups: [
      {
        id: 'flush-mains',
        label: 'Flush Mains',
        dockLabel: 'Mains',
        speakerId: 'flush-mains',
        archId: 'flush-mains',
        archSubtitle: '2×15" + Horn · Soffit',
        boxes: [
          { rect: [13, 19, 18, 26], side: 'left' },
          { rect: [69, 19, 18, 26], side: 'right' }
        ]
      },
      {
        id: 'midfields',
        label: 'Midfields',
        dockLabel: 'Midfields',
        speakerId: 'midfields',
        archId: 'midfields',
        archSubtitle: '3-Way Midfield',
        boxes: [
          { rect: [13, 58, 15, 18], side: 'left' },
          { rect: [72, 58, 15, 18], side: 'right' }
        ]
      },
      {
        id: 'nearfields',
        label: 'Active Nearfields',
        dockLabel: 'Nearfields',
        speakerId: 'nearfields',
        archId: 'nearfields',
        archSubtitle: '2-Way Active',
        boxes: [
          { rect: [30.5, 60.5, 5, 16], side: 'left' },
          { rect: [64.5, 60.5, 5, 16], side: 'right' }
        ]
      },
      {
        id: 'white-cone',
        label: 'White-Cone NS-10',
        dockLabel: 'White-Cone',
        speakerId: 'white-cone',
        archId: 'white-cone',
        archSubtitle: '2-Way White-Cone',
        boxes: [
          { rect: [35.5, 65, 7.5, 11], side: 'left' },
          { rect: [57, 65, 7.5, 11], side: 'right' }
        ]
      },
      {
        id: 'mono-cube',
        label: 'Mono Cube',
        dockLabel: 'Mono',
        speakerId: 'mono-cube',
        archId: 'mono-cube',
        archSubtitle: '5" Mono Cube',
        accent: 'amber',
        boxes: [{ rect: [47, 68, 6, 11], side: 'center' }]
      }
    ]
  },

  'studio-mastering': {
    envId: 'studio-mastering',
    stageTitle: 'Linear Mastering',
    imageBase: 'mastering-suite',
    defaultGroupId: 'midfields',
    groups: [
      {
        id: 'flush-mains',
        label: 'Flush Mains',
        dockLabel: 'Mains',
        speakerId: 'flush-mains',
        archId: 'flush-mains',
        archSubtitle: '2×15" + Horn · Soffit',
        boxes: [
          { rect: [24, 21, 12, 17], side: 'left' },
          { rect: [64, 21, 12, 17], side: 'right' }
        ]
      },
      {
        id: 'midfields',
        label: 'Mastering Towers',
        dockLabel: 'Towers',
        speakerId: 'midfields',
        archId: 'mastering-towers',
        archSubtitle: '3-Way Floor Tower',
        boxes: [
          { rect: [17, 45, 10, 52], side: 'left' },
          { rect: [73, 45, 10, 52], side: 'right' }
        ]
      },
      {
        id: 'nearfields',
        label: 'Secondary Nearfields',
        dockLabel: 'Nearfields',
        speakerId: 'nearfields',
        archId: 'nearfields',
        archSubtitle: '2-Way Active',
        boxes: [
          { rect: [28, 49, 8.5, 14], side: 'left' },
          { rect: [63.5, 49, 8.5, 14], side: 'right' }
        ]
      },
      {
        id: 'mono-cube',
        label: 'Mono Cube',
        dockLabel: 'Mono',
        speakerId: 'mono-cube',
        archId: 'mono-cube',
        archSubtitle: '5" Mono Cube',
        accent: 'amber',
        boxes: [{ rect: [47.5, 52, 5, 11], side: 'center' }]
      }
    ]
  },

  'studio-home': {
    envId: 'studio-home',
    stageTitle: 'Project Desk',
    imageBase: 'home-studio',
    defaultGroupId: 'nearfields',
    groups: [
      {
        id: 'midfields',
        label: 'Midfields',
        dockLabel: 'Midfields',
        speakerId: 'midfields',
        archId: 'midfields',
        archSubtitle: '3-Way Midfield',
        boxes: [
          { rect: [13, 44, 10, 36], side: 'left' },
          { rect: [77, 44, 10, 36], side: 'right' }
        ]
      },
      {
        id: 'white-cone',
        label: 'White-Cone Nearfields',
        dockLabel: 'White-Cone',
        speakerId: 'white-cone',
        archId: 'white-cone',
        archSubtitle: '2-Way White-Cone',
        boxes: [
          { rect: [26, 54, 8, 28], side: 'left' },
          { rect: [66, 54, 8, 28], side: 'right' }
        ]
      },
      {
        id: 'nearfields',
        label: 'Active Nearfields',
        dockLabel: 'Nearfields',
        speakerId: 'nearfields',
        archId: 'nearfields',
        archSubtitle: '2-Way Active',
        boxes: [
          { rect: [33, 53, 8, 28], side: 'left' },
          { rect: [59, 53, 8, 28], side: 'right' }
        ]
      },
      {
        id: 'mono-cube',
        label: 'Mono Cube',
        dockLabel: 'Mono',
        speakerId: 'mono-cube',
        archId: 'mono-cube',
        archSubtitle: '5" Mono Cube',
        accent: 'amber',
        boxes: [{ rect: [47, 72, 6, 14], side: 'center' }]
      }
    ]
  },

  // ── CARS (3) — Clean single-system backdrops (no fake hitboxes/dock) ────
  'car-luxury': {
    envId: 'car-luxury',
    stageTitle: 'Luxury Sedan',
    imageBase: 'luxury-sedan',
    defaultGroupId: '',
    groups: []
  },

  'car-hatchback': {
    envId: 'car-hatchback',
    stageTitle: 'Compact Hatchback',
    imageBase: 'compact-hatchback',
    defaultGroupId: '',
    groups: []
  },

  'car-suv-sub': {
    envId: 'car-suv-sub',
    stageTitle: 'SUV w/ Trunk Sub',
    imageBase: 'suv-trunk-sub',
    defaultGroupId: '',
    groups: []
  },

  // ── PHONES & PORTABLE (4) — Clean single-system backdrops ───────────────
  'phone-flagship': {
    envId: 'phone-flagship',
    stageTitle: 'Flagship Stereo Phone',
    imageBase: 'flagship-stereo-phone',
    defaultGroupId: '',
    groups: []
  },

  'phone-budget-mono': {
    envId: 'phone-budget-mono',
    stageTitle: 'Budget Mono Phone',
    imageBase: 'budget-mono-phone',
    defaultGroupId: '',
    groups: []
  },

  'portable-laptop': {
    envId: 'portable-laptop',
    stageTitle: 'Laptop Speakers',
    imageBase: 'laptop-speakers',
    defaultGroupId: '',
    groups: []
  },

  'portable-bluetooth': {
    envId: 'portable-bluetooth',
    stageTitle: 'Bluetooth Speaker',
    imageBase: 'bluetooth-speaker',
    defaultGroupId: '',
    groups: []
  },

  // ── CLUB & HOME (3) — 2 real DSP-wired listening modes on PA & TV ───────
  'venue-club-pa': {
    envId: 'venue-club-pa',
    stageTitle: 'Nightclub PA',
    imageBase: 'nightclub-pa',
    defaultGroupId: 'dancefloor-pa',
    groups: [
      {
        id: 'dancefloor-pa',
        label: 'Dancefloor PA',
        dockLabel: 'Dancefloor PA',
        venueMode: 'primary',
        archId: 'dancefloor-pa',
        archSubtitle: 'Line Array + Dual Subs',
        boxes: [
          { rect: [23, 9, 10, 32], side: 'left', accent: 'cyan' },
          { rect: [68, 9, 10, 32], side: 'right', accent: 'cyan' },
          { rect: [19, 56, 14, 31], side: 'left', accent: 'amber' },
          { rect: [67, 56, 14, 31], side: 'right', accent: 'amber' }
        ]
      },
      {
        id: 'dj-booth',
        label: 'DJ Booth',
        dockLabel: 'DJ Booth',
        venueMode: 'secondary',
        archId: 'dj-booth',
        archSubtitle: 'Booth Monitors',
        accent: 'amber',
        boxes: [
          { rect: [32, 61, 6, 9], side: 'left' },
          { rect: [62, 61, 6, 9], side: 'right' }
        ]
      }
    ]
  },

  'home-tv-soundbar': {
    envId: 'home-tv-soundbar',
    stageTitle: 'Living Room TV / Soundbar',
    imageBase: 'living-room-soundbar',
    defaultGroupId: 'tv-soundbar',
    groups: [
      {
        id: 'tv-soundbar',
        label: 'TV Soundbar',
        dockLabel: 'TV Soundbar',
        venueMode: 'primary',
        archId: 'tv-soundbar',
        archSubtitle: 'Multi-Driver Bar',
        boxes: [{ rect: [38, 67, 24, 6], side: 'center', accent: 'cyan' }]
      },
      {
        id: 'hifi-bookshelves',
        label: 'Hi-Fi Bookshelves',
        dockLabel: 'Hi-Fi Bookshelves',
        venueMode: 'secondary',
        archId: 'hifi-bookshelves',
        archSubtitle: 'Bookshelf + Floor Sub',
        boxes: [
          { rect: [24, 52, 7, 41], side: 'left', accent: 'cyan' },
          { rect: [69, 52, 7, 41], side: 'right', accent: 'cyan' },
          { rect: [14, 73, 10, 20], side: 'left', accent: 'amber' },
          { rect: [76, 73, 10, 20], side: 'right', accent: 'amber' }
        ]
      }
    ]
  },

  'home-earbuds': {
    envId: 'home-earbuds',
    stageTitle: 'Consumer Earbuds',
    imageBase: 'consumer-earbuds',
    defaultGroupId: '',
    groups: []
  },

  // ── 5 NEW ENVIRONMENTS ──────────────────────────────────────────────────
  'classic-large-studio': {
    envId: 'classic-large-studio',
    stageTitle: 'Classic Large-Room Studio',
    imageBase: 'classic-large-studio',
    defaultGroupId: 'midfields',
    groups: [
      {
        id: 'flush-mains',
        label: 'Flush Mains',
        dockLabel: 'Mains',
        speakerId: 'flush-mains',
        archId: 'flush-mains',
        archSubtitle: '2×15" + Horn · Soffit',
        boxes: [
          { rect: [22, 23, 13, 21], side: 'left' },
          { rect: [65, 23, 13, 21], side: 'right' }
        ]
      },
      {
        id: 'midfields',
        label: 'Midfields',
        dockLabel: 'Midfields',
        speakerId: 'midfields',
        archId: 'midfields',
        archSubtitle: '3-Way Midfield',
        boxes: [
          { rect: [35, 45, 6, 21], side: 'left' },
          { rect: [60, 45, 6, 21], side: 'right' }
        ]
      },
      {
        id: 'white-cone',
        label: 'White-Cone Nearfields',
        dockLabel: 'White-Cone',
        speakerId: 'white-cone',
        archId: 'white-cone',
        archSubtitle: '2-Way White-Cone',
        boxes: [
          { rect: [27, 56, 8, 11], side: 'left' },
          { rect: [65, 56, 8, 11], side: 'right' }
        ]
      },
      {
        id: 'mono-cube',
        label: 'Mono Cube',
        dockLabel: 'Mono',
        speakerId: 'mono-cube',
        archId: 'mono-cube',
        archSubtitle: '5" Mono Cube',
        accent: 'amber',
        boxes: [{ rect: [48, 59, 4, 8], side: 'center' }]
      }
    ]
  },

  'over-ear-anc': {
    envId: 'over-ear-anc',
    stageTitle: 'Over-Ear ANC Headphones',
    imageBase: 'over-ear-anc',
    defaultGroupId: '',
    groups: []
  },

  'studio-closed-back': {
    envId: 'studio-closed-back',
    stageTitle: 'Classic Studio Closed-Backs',
    imageBase: 'studio-closed-back',
    defaultGroupId: '',
    groups: []
  },

  'outdoor-festival': {
    envId: 'outdoor-festival',
    stageTitle: 'Outdoor Festival Mainstage',
    imageBase: 'outdoor-festival',
    defaultGroupId: '',
    groups: []
  },

  'cafe-ceiling': {
    envId: 'cafe-ceiling',
    stageTitle: 'Café / Retail Ceiling Speakers',
    imageBase: 'cafe-ceiling',
    defaultGroupId: '',
    groups: []
  }
};

/**
 * Ensures the active StudioSpeakerId always maps to a speaker group
 * physically present in the target studio photograph.
 */
export function resolveStudioSpeakerForRoom(
  envId: string,
  currentSpeakerId: StudioSpeakerId
): StudioSpeakerId {
  const cfg = STAGE_CONFIGS[envId];
  if (!cfg) return currentSpeakerId;
  const available = cfg.groups
    .map((g) => g.speakerId)
    .filter((id): id is StudioSpeakerId => Boolean(id));
  if (available.length === 0) return currentSpeakerId;
  if (available.includes(currentSpeakerId)) return currentSpeakerId;

  // Smart semantic fallback when switching between studios
  if (currentSpeakerId === 'nearfields' && available.includes('white-cone')) {
    return 'white-cone';
  }
  if (currentSpeakerId === 'white-cone' && available.includes('nearfields')) {
    return 'nearfields';
  }
  if (currentSpeakerId === 'flush-mains' && available.includes('midfields')) {
    return 'midfields';
  }
  const defGroup = cfg.groups.find((g) => g.id === cfg.defaultGroupId);
  return defGroup?.speakerId || available[0];
}
