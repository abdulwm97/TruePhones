import { describe, it, expect } from 'vitest';
import catalogJson from '../../shared/headphones-catalog.json';
import layoutsJson from '../../shared/speaker-layouts.json';
import environmentsJson from '../../shared/environments.json';
import studioSpeakersJson from '../../shared/studio-speakers.json';

describe('Shared studio data integrity', () => {
  it('contains only genuine measured AutoEQ/Oratory1990 profiles (+ Flat reference)', () => {
    const measured = catalogJson.filter((hp) => hp.id !== 'flat-bypass');
    expect(measured.length).toBeGreaterThanOrEqual(40);

    const ids = new Set<string>();
    for (const hp of catalogJson) {
      expect(ids.has(hp.id)).toBe(false);
      ids.add(hp.id);
      if (hp.id !== 'flat-bypass') {
        expect(hp.source).toBe('AutoEQ / Oratory1990');
        expect((hp as { measurementUrl?: string }).measurementUrl).toMatch(
          /^https:\/\/raw\.githubusercontent\.com\/jaakkopasanen\/AutoEq\//
        );
        expect(hp.bands.length).toBeGreaterThan(0);
      }
      for (const b of hp.bands) {
        expect(b.freq).toBeGreaterThanOrEqual(20);
        expect(b.freq).toBeLessThanOrEqual(20000);
        expect(b.q).toBeGreaterThan(0);
      }
    }
  });

  it('defines 2.0, 5.1, 7.1, and 7.1.4 speaker layouts cleanly', () => {
    expect(layoutsJson['2.0'].speakers.length).toBe(2);
    expect(layoutsJson['5.1'].speakers.length).toBe(6);
    expect(layoutsJson['7.1'].speakers.length).toBe(8);
    expect(layoutsJson['7.1.4'].speakers.length).toBe(12);
    const heights = layoutsJson['7.1.4'].speakers.filter((s) => s.elevationDeg > 20);
    expect(heights.length).toBe(4);
  });

  it('defines 19 categorized environments (5 Studios, 3 Cars, 6 Phones & Portable, 5 Club & Home) and 5 studio speaker pairs', () => {
    const studios = environmentsJson.filter((e) => e.category === 'studios');
    const cars = environmentsJson.filter((e) => e.category === 'cars');
    const portable = environmentsJson.filter((e) => e.category === 'phones-portable');
    const clubHome = environmentsJson.filter((e) => e.category === 'club-home');

    expect(environmentsJson.length).toBe(19);
    expect(studios.length).toBe(5);
    expect(cars.length).toBe(3);
    expect(portable.length).toBe(6);
    expect(clubHome.length).toBe(5);

    // Studios must have zero micro-driver distortion; consumer/portable must engage > 0
    for (const st of studios) {
      expect(st.microDriverDrive).toBe(0);
    }
    for (const c of [...cars, ...portable, ...clubHome]) {
      expect(c.microDriverDrive).toBeGreaterThan(0);
    }

    // Nightclub PA and Outdoor Festival specify monoLowHz: 140 crossover
    const club = clubHome.find((e) => e.id === 'venue-club-pa');
    const fest = clubHome.find((e) => e.id === 'outdoor-festival');
    expect(club?.monoLowHz).toBe(140);
    expect(fest?.monoLowHz).toBe(140);

    // 5 decoupled studio speaker pairs
    expect(studioSpeakersJson.map((s) => s.id)).toEqual([
      'nearfields',
      'white-cone',
      'midfields',
      'flush-mains',
      'mono-cube'
    ]);
    const monoCube = studioSpeakersJson.find((s) => s.id === 'mono-cube');
    expect(monoCube?.monoSum).toBe(true);
  });
});
