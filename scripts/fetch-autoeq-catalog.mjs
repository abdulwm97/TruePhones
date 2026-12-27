import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, '../shared/headphones-catalog.json');
const RAW_BASE = 'https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results';

// Curated popular studio, audiophile, and reference models with verified Oratory1990 AutoEq paths
// Format: [brand, model, type, impedanceOhms, autoEqRelativeDir]
const TARGET_MODELS = [
  // Over-ear (Sennheiser / Drop)
  ['Sennheiser', 'HD 600', 'open-back', 300, 'oratory1990/over-ear/Sennheiser HD 600'],
  ['Sennheiser', 'HD 650', 'open-back', 300, 'oratory1990/over-ear/Sennheiser HD 650'],
  ['Sennheiser', 'HD 660S', 'open-back', 150, 'oratory1990/over-ear/Sennheiser HD 660S'],
  ['Sennheiser', 'HD 660S2', 'open-back', 300, 'oratory1990/over-ear/Sennheiser HD 660S2'],
  ['Sennheiser', 'HD 560S', 'open-back', 120, 'oratory1990/over-ear/Sennheiser HD 560S'],
  ['Sennheiser', 'HD 800 S', 'open-back', 300, 'oratory1990/over-ear/Sennheiser HD 800 S'],
  ['Sennheiser', 'HD 800', 'open-back', 300, 'oratory1990/over-ear/Sennheiser HD 800'],
  ['Sennheiser', 'HD 820', 'closed-back', 300, 'oratory1990/over-ear/Sennheiser HD 820'],
  ['Sennheiser', 'HD 599', 'open-back', 50, 'oratory1990/over-ear/Sennheiser HD 599'],
  ['Sennheiser', 'HD 280 Pro', 'closed-back', 64, 'oratory1990/over-ear/Sennheiser HD 280 Pro'],
  ['Sennheiser', 'HD 25', 'closed-back', 70, 'oratory1990/over-ear/Sennheiser HD 25'],
  ['Drop + Sennheiser', 'HD 6XX', 'open-back', 300, 'oratory1990/over-ear/Sennheiser HD 6XX'],
  ['Drop + Sennheiser', 'HD 58X Jubilee', 'open-back', 150, 'oratory1990/over-ear/Sennheiser HD 58X'],

  // Beyerdynamic
  ['Beyerdynamic', 'DT 770 Pro (80 Ohm)', 'closed-back', 80, 'oratory1990/over-ear/Beyerdynamic DT 770 Pro 80 Ohm'],
  ['Beyerdynamic', 'DT 770 Pro (250 Ohm)', 'closed-back', 250, 'oratory1990/over-ear/Beyerdynamic DT 770 Pro 250 Ohm'],
  ['Beyerdynamic', 'DT 880 (250 Ohm)', 'open-back', 250, 'oratory1990/over-ear/Beyerdynamic DT 880 250 Ohm'],
  ['Beyerdynamic', 'DT 990 Pro (250 Ohm)', 'open-back', 250, 'oratory1990/over-ear/Beyerdynamic DT 990 Pro 250 Ohm'],
  ['Beyerdynamic', 'DT 700 Pro X', 'closed-back', 48, 'oratory1990/over-ear/Beyerdynamic DT 700 Pro X'],
  ['Beyerdynamic', 'DT 900 Pro X', 'open-back', 48, 'oratory1990/over-ear/Beyerdynamic DT 900 Pro X'],
  ['Beyerdynamic', 'DT 1770 Pro', 'closed-back', 250, 'oratory1990/over-ear/Beyerdynamic DT 1770 Pro'],
  ['Beyerdynamic', 'DT 1990 Pro (Analytical)', 'open-back', 250, 'oratory1990/over-ear/Beyerdynamic DT 1990 Pro (analytical earpads)'],
  ['Beyerdynamic', 'DT 1990 Pro (Balanced)', 'open-back', 250, 'oratory1990/over-ear/Beyerdynamic DT 1990 Pro (balanced earpads)'],

  // Audio-Technica
  ['Audio-Technica', 'ATH-M50x', 'closed-back', 38, 'oratory1990/over-ear/Audio-Technica ATH-M50x'],
  ['Audio-Technica', 'ATH-M40x', 'closed-back', 35, 'oratory1990/over-ear/Audio-Technica ATH-M40x'],
  ['Audio-Technica', 'ATH-M70x', 'closed-back', 35, 'oratory1990/over-ear/Audio-Technica ATH-M70x'],
  ['Audio-Technica', 'ATH-R70x', 'open-back', 470, 'oratory1990/over-ear/Audio-Technica ATH-R70x'],

  // AKG
  ['AKG', 'K701', 'open-back', 62, 'oratory1990/over-ear/AKG K701'],
  ['AKG', 'K702', 'open-back', 62, 'oratory1990/over-ear/AKG K702'],
  ['AKG', 'K712 Pro', 'open-back', 62, 'oratory1990/over-ear/AKG K712 Pro'],
  ['AKG', 'K612 Pro', 'open-back', 120, 'oratory1990/over-ear/AKG K612 Pro'],
  ['AKG', 'K371', 'closed-back', 32, 'oratory1990/over-ear/AKG K371'],
  ['AKG', 'K361', 'closed-back', 32, 'oratory1990/over-ear/AKG K361'],
  ['AKG', 'K240 Studio', 'open-back', 55, 'oratory1990/over-ear/AKG K240 Studio'],

  // Sony
  ['Sony', 'MDR-7506', 'closed-back', 63, 'oratory1990/over-ear/Sony MDR-7506'],
  ['Sony', 'MDR-CD900ST', 'closed-back', 63, 'oratory1990/over-ear/Sony MDR-CD900ST'],
  ['Sony', 'WH-1000XM4', 'closed-back', 47, 'oratory1990/over-ear/Sony WH-1000XM4'],
  ['Sony', 'WH-1000XM5', 'closed-back', 48, 'oratory1990/over-ear/Sony WH-1000XM5'],

  // Focal
  ['Focal', 'Clear', 'open-back', 55, 'oratory1990/over-ear/Focal Clear'],
  ['Focal', 'Clear Mg', 'open-back', 55, 'oratory1990/over-ear/Focal Clear Mg'],
  ['Focal', 'Utopia', 'open-back', 80, 'oratory1990/over-ear/Focal Utopia'],
  ['Focal', 'Elegia', 'closed-back', 35, 'oratory1990/over-ear/Focal Elegia'],

  // Audeze
  ['Audeze', 'LCD-X (2021)', 'open-back', 20, 'oratory1990/over-ear/Audeze LCD-X (2021 revision)'],
  ['Audeze', 'LCD-2 Classic', 'open-back', 70, 'oratory1990/over-ear/Audeze LCD-2 Classic'],
  ['Audeze', 'LCD-5', 'open-back', 14, 'oratory1990/over-ear/Audeze LCD-5'],

  // HiFiMAN
  ['HiFiMAN', 'Sundara', 'open-back', 32, 'oratory1990/over-ear/HIFIMAN Sundara (2020 revised earpads)'],
  ['HiFiMAN', 'Ananda', 'open-back', 25, 'oratory1990/over-ear/HIFIMAN Ananda'],
  ['HiFiMAN', 'Ananda Stealth', 'open-back', 27, 'oratory1990/over-ear/HIFIMAN Ananda Stealth'],
  ['HiFiMAN', 'Edition XS', 'open-back', 18, 'oratory1990/over-ear/HIFIMAN Edition XS'],
  ['HiFiMAN', 'Arya', 'open-back', 32, 'oratory1990/over-ear/HIFIMAN Arya'],
  ['HiFiMAN', 'HE400se', 'open-back', 25, 'oratory1990/over-ear/HIFIMAN HE400se'],

  // Neumann / Shure / Austrian Audio / Philips / Rode / Koss / Apple
  ['Neumann', 'NDH 20', 'closed-back', 150, 'oratory1990/over-ear/Neumann NDH 20'],
  ['Neumann', 'NDH 30', 'open-back', 120, 'oratory1990/over-ear/Neumann NDH 30'],
  ['Shure', 'SRH440', 'closed-back', 44, 'oratory1990/over-ear/Shure SRH440'],
  ['Shure', 'SRH840', 'closed-back', 44, 'oratory1990/over-ear/Shure SRH840'],
  ['Shure', 'SRH1540', 'closed-back', 46, 'oratory1990/over-ear/Shure SRH1540'],
  ['Shure', 'SRH1840', 'open-back', 65, 'oratory1990/over-ear/Shure SRH1840'],
  ['Austrian Audio', 'Hi-X55', 'closed-back', 25, 'oratory1990/over-ear/Austrian Audio Hi-X55'],
  ['Austrian Audio', 'Hi-X65', 'open-back', 25, 'oratory1990/over-ear/Austrian Audio Hi-X65'],
  ['Philips', 'SHP9500', 'open-back', 32, 'oratory1990/over-ear/Philips SHP9500'],
  ['Philips', 'Fidelio X2HR', 'open-back', 30, 'oratory1990/over-ear/Philips Fidelio X2HR'],
  ['RODE', 'NTH-100', 'closed-back', 32, 'oratory1990/over-ear/Rode NTH-100'],
  ['Koss', 'Porta Pro', 'open-back', 60, 'oratory1990/over-ear/Koss Porta Pro'],
  ['Koss', 'KSC75', 'open-back', 60, 'oratory1990/over-ear/Koss KSC75'],
  ['Apple', 'AirPods Max', 'closed-back', 32, 'oratory1990/over-ear/Apple AirPods Max'],

  // In-Ear Monitors (genuine Oratory1990 measurements)
  ['Apple', 'AirPods Pro (2nd Gen)', 'iem', 16, 'oratory1990/in-ear/Apple AirPods Pro 2'],
  ['Etymotic', 'ER2XR', 'iem', 15, 'oratory1990/in-ear/Etymotic ER2XR'],
  ['Etymotic', 'ER4XR', 'iem', 45, 'oratory1990/in-ear/Etymotic ER4XR'],
  ['Moondrop', 'Blessing 2', 'iem', 22, 'oratory1990/in-ear/Moondrop Blessing 2'],
  ['Moondrop', 'Aria', 'iem', 32, 'oratory1990/in-ear/Moondrop Aria'],
  ['Sennheiser', 'IE 600', 'iem', 18, 'oratory1990/in-ear/Sennheiser IE 600']
];

function mapType(code) {
  switch (code.toUpperCase()) {
    case 'LSC':
    case 'LS':
      return 'lowshelf';
    case 'HSC':
    case 'HS':
      return 'highshelf';
    case 'LPQ':
    case 'LP':
      return 'lowpass';
    case 'HPQ':
    case 'HP':
      return 'highpass';
    default:
      return 'peaking';
  }
}

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function parseParametricEQ(text, slug) {
  let preampDb = 0;
  const bands = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const pm = line.match(/^Preamp:\s*([+-]?\d+(?:\.\d+)?)\s*dB/i);
    if (pm) {
      preampDb = parseFloat(pm[1]);
      continue;
    }
    const fm = line.match(
      /^Filter\s+\d+:\s*(ON|OFF)\s+([A-Z]+)\s+Fc\s+([\d.]+)\s*Hz\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB\s+Q\s+([\d.]+)/i
    );
    if (fm) {
      bands.push({
        id: `${slug}-b${bands.length + 1}`,
        enabled: fm[1].toUpperCase() === 'ON',
        type: mapType(fm[2]),
        freq: parseFloat(fm[3]),
        gainDb: parseFloat(fm[4]),
        q: parseFloat(fm[5])
      });
    }
  }
  return { preampDb, bands };
}

async function fetchOne([brand, model, type, impedanceOhms, relDir]) {
  const folderName = relDir.split('/').pop();
  const encodedRel = relDir
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const encodedFile = encodeURIComponent(`${folderName} ParametricEQ.txt`);
  const url = `${RAW_BASE}/${encodedRel}/${encodedFile}`;

  const res = await fetch(url);
  if (!res.ok) {
    return { ok: false, brand, model, status: res.status, url };
  }
  const text = await res.text();
  const slug = slugify(`${brand}-${model}`);
  const { preampDb, bands } = parseParametricEQ(text, slug);
  if (bands.length === 0) {
    return { ok: false, brand, model, status: 'NO_BANDS', url };
  }

  return {
    ok: true,
    profile: {
      id: slug,
      brand,
      model,
      type,
      impedanceOhms,
      target: type === 'iem' ? 'Harman IE 2019' : 'Harman OE 2018',
      source: 'AutoEQ / Oratory1990',
      measurementUrl: url,
      preampDb,
      bands
    }
  };
}

async function main() {
  const results = [];
  const concurrency = 8;
  for (let i = 0; i < TARGET_MODELS.length; i += concurrency) {
    const batch = TARGET_MODELS.slice(i, i + concurrency);
    const out = await Promise.all(batch.map((spec) => fetchOne(spec).catch((e) => ({ ok: false, brand: spec[0], model: spec[1], status: String(e) }))));
    results.push(...out);
  }

  const fetched = results.filter((r) => r.ok).map((r) => r.profile);
  const failed = results.filter((r) => !r.ok);

  const catalog = [
    {
      id: 'flat-bypass',
      brand: 'Reference',
      model: 'Flat / Uncorrected (Bypass EQ)',
      type: 'open-back',
      impedanceOhms: 0,
      target: 'Studio Flat',
      source: 'Built-in',
      preampDb: 0,
      bands: []
    },
    ...fetched
  ];

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  console.log(`Saved ${fetched.length} genuine AutoEQ/Oratory1990 profiles (+ Flat reference = ${catalog.length} total) -> ${outPath}`);
  if (failed.length) {
    console.log(`Skipped ${failed.length} unmatched upstream paths:`);
    failed.forEach((f) => console.log(`  - ${f.brand} ${f.model}: ${f.status}`));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
