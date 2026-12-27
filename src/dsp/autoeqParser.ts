import type { EQBand, EQFilterType, HeadphoneProfile } from '../types/audio';

export interface ParseAutoEQResult {
  profile: HeadphoneProfile | null;
  warnings: string[];
}

function mapFilterCode(code: string): EQFilterType | null {
  switch (code.toUpperCase()) {
    case 'PK':
    case 'PEQ':
    case 'PEAKING':
      return 'peaking';
    case 'LS':
    case 'LSC':
    case 'LSQ':
    case 'LOWSHELF':
      return 'lowshelf';
    case 'HS':
    case 'HSC':
    case 'HSQ':
    case 'HIGHSHELF':
      return 'highshelf';
    case 'LP':
    case 'LPQ':
    case 'LOWPASS':
      return 'lowpass';
    case 'HP':
    case 'HPQ':
    case 'HIGHPASS':
      return 'highpass';
    case 'NO':
    case 'NOTCH':
      return 'notch';
    case 'AP':
    case 'ALLPASS':
      return 'allpass';
    default:
      return null;
  }
}

function toApoFilterCode(type: EQFilterType): string {
  switch (type) {
    case 'peaking':
      return 'PK';
    case 'lowshelf':
      return 'LSC';
    case 'highshelf':
      return 'HSC';
    case 'lowpass':
      return 'LPQ';
    case 'highpass':
      return 'HPQ';
    case 'notch':
      return 'NO';
    case 'allpass':
      return 'AP';
  }
}

/**
 * Parses EqualizerAPO / AutoEQ / Oratory1990 ParametricEQ.txt, GraphicEQ.txt,
 * or TruePhones JSON profile text into a HeadphoneProfile.
 */
export function parseAutoEQText(text: string, fallbackName = 'Imported Profile'): ParseAutoEQResult {
  const warnings: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) {
    return { profile: null, warnings: ['File or text is empty.'] };
  }

  // JSON format support
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Partial<HeadphoneProfile>;
      if (Array.isArray(obj.bands)) {
        const bands: EQBand[] = obj.bands.slice(0, 16).map((b, i) => ({
          id: b.id || `imp-${i + 1}`,
          enabled: b.enabled !== false,
          type: b.type || 'peaking',
          freq: Math.max(20, Math.min(20000, Number(b.freq) || 1000)),
          gainDb: Math.max(-18, Math.min(18, Number(b.gainDb) || 0)),
          q: Math.max(0.1, Math.min(15, Number(b.q) || 1.0))
        }));
        const cleanName = (obj.model || fallbackName).trim();
        return {
          profile: {
            id: `custom-${slugify(cleanName)}-${Date.now().toString(36)}`,
            brand: obj.brand || 'Custom Import',
            model: cleanName,
            type: obj.type || 'open-back',
            impedanceOhms: obj.impedanceOhms || 0,
            target: obj.target || 'Custom Target',
            source: 'JSON Import',
            preampDb: typeof obj.preampDb === 'number' ? obj.preampDb : computeSuggestedPreamp(bands),
            bands,
            isCustom: true
          },
          warnings
        };
      }
    } catch {
      warnings.push('Input started with "{" but was not valid JSON; trying AutoEQ text parser.');
    }
  }

  // GraphicEQ format: "GraphicEQ: 25 -3.4; 40 -2.1; ..."
  const graphicMatch = trimmed.match(/GraphicEQ\s*:\s*(.+)/i);
  if (graphicMatch) {
    const pairs = graphicMatch[1]
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((pair) => {
        const parts = pair.split(/\s+/);
        return { freq: parseFloat(parts[0]), gainDb: parseFloat(parts[1]) };
      })
      .filter((p) => Number.isFinite(p.freq) && Number.isFinite(p.gainDb));

    if (pairs.length >= 2) {
      // Sample 10 ISO octave-band centers for clean parametric approximation
      const isoCenters = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
      const bands: EQBand[] = isoCenters.map((fc, i) => {
        let closest = pairs[0];
        let bestDist = Infinity;
        for (const p of pairs) {
          const d = Math.abs(Math.log2(p.freq / fc));
          if (d < bestDist) {
            bestDist = d;
            closest = p;
          }
        }
        return {
          id: `geq-${i + 1}`,
          enabled: true,
          type: i === 0 ? 'lowshelf' : i === isoCenters.length - 1 ? 'highshelf' : 'peaking',
          freq: fc,
          gainDb: Math.round(Math.max(-18, Math.min(18, closest.gainDb)) * 10) / 10,
          q: i === 0 || i === isoCenters.length - 1 ? 0.71 : 1.41
        };
      });
      warnings.push(
        `Converted ${pairs.length}-point GraphicEQ curve into 10 octave-spaced parametric bands.`
      );
      const cleanName = fallbackName.replace(/\.txt$/i, '');
      return {
        profile: {
          id: `custom-${slugify(cleanName)}-${Date.now().toString(36)}`,
          brand: 'AutoEQ Import',
          model: cleanName,
          type: 'open-back',
          impedanceOhms: 0,
          target: 'Harman OE 2018',
          source: 'GraphicEQ Import',
          preampDb: computeSuggestedPreamp(bands),
          bands,
          isCustom: true
        },
        warnings
      };
    }
  }

  // Standard EqualizerAPO / AutoEQ / Oratory1990 ParametricEQ format
  let preampDb: number | null = null;
  const bands: EQBand[] = [];
  const lines = trimmed.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const preampMatch = line.match(/^Preamp\s*:\s*([+-]?\d+(?:\.\d+)?)\s*dB/i);
    if (preampMatch) {
      preampDb = parseFloat(preampMatch[1]);
      continue;
    }

    const filterMatch = line.match(
      /^Filter(?:\s+\d+)?\s*:\s*(ON|OFF)\s+([A-Z]+)\s+Fc\s+([\d.]+)\s*Hz(?:\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB)?(?:\s+Q\s+([\d.]+))?/i
    );
    if (filterMatch) {
      const enabled = filterMatch[1].toUpperCase() === 'ON';
      const mappedType = mapFilterCode(filterMatch[2]);
      if (!mappedType) {
        warnings.push(`Line ${idx + 1}: Unsupported filter type "${filterMatch[2]}", skipped.`);
        continue;
      }
      const freq = Math.max(20, Math.min(20000, parseFloat(filterMatch[3])));
      const gainDb =
        filterMatch[4] !== undefined
          ? Math.max(-18, Math.min(18, parseFloat(filterMatch[4])))
          : 0;
      const q =
        filterMatch[5] !== undefined
          ? Math.max(0.1, Math.min(15, parseFloat(filterMatch[5])))
          : mappedType === 'lowshelf' || mappedType === 'highshelf'
            ? 0.71
            : 1.41;

      if (bands.length >= 16) {
        warnings.push('Profile exceeded 16 bands; extra bands were ignored.');
        break;
      }

      bands.push({
        id: `aeq-${bands.length + 1}`,
        enabled,
        type: mappedType,
        freq: Math.round(freq * 10) / 10,
        gainDb: Math.round(gainDb * 100) / 100,
        q: Math.round(q * 1000) / 1000
      });
    }
  }

  if (bands.length === 0) {
    return {
      profile: null,
      warnings: [
        'No valid EqualizerAPO / AutoEQ / Oratory1990 filters found. Expected lines like "Filter 1: ON PK Fc 105 Hz Gain 5.5 dB Q 0.71".'
      ]
    };
  }

  const cleanName = fallbackName.replace(/\.(txt|json)$/i, '').replace(/ParametricEQ/i, '').trim() || 'Imported EQ';

  return {
    profile: {
      id: `custom-${slugify(cleanName)}-${Date.now().toString(36)}`,
      brand: 'AutoEQ Import',
      model: cleanName,
      type: 'open-back',
      impedanceOhms: 0,
      target: 'Imported Curve',
      source: 'AutoEQ / Oratory1990',
      preampDb: preampDb ?? computeSuggestedPreamp(bands),
      bands,
      isCustom: true
    },
    warnings
  };
}

export function exportToAutoEQText(
  name: string,
  bands: EQBand[],
  preampDb: number
): string {
  const lines = [
    `# TruePhones Export: ${name}`,
    `Preamp: ${preampDb.toFixed(1)} dB`
  ];
  bands.forEach((b, i) => {
    const state = b.enabled ? 'ON' : 'OFF';
    const code = toApoFilterCode(b.type);
    const freqStr = b.freq >= 100 ? Math.round(b.freq).toString() : b.freq.toFixed(1);
    lines.push(
      `Filter ${i + 1}: ${state} ${code} Fc ${freqStr} Hz Gain ${b.gainDb.toFixed(2)} dB Q ${b.q.toFixed(2)}`
    );
  });
  return lines.join('\n') + '\n';
}

function computeSuggestedPreamp(bands: EQBand[]): number {
  const maxPos = bands.reduce((m, b) => (b.enabled ? Math.max(m, b.gainDb) : m), 0);
  return -Math.round((maxPos + 0.5) * 10) / 10;
}

function slugify(str: string): string {
  return (
    str
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || 'custom'
  );
}
