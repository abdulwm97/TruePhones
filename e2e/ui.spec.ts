import { test, expect } from '@playwright/test';
import fs from 'node:fs';

test.describe('Layer 3: UI E2E Verification', () => {
  test('AutoEQ .txt import -> node/band edit -> export round-trip', async ({ page }) => {
    await page.goto('/');

    // Open Paste modal
    await page.getByRole('button', { name: /Paste/i }).click();
    await page.getByPlaceholder(/Profile Name/i).fill('Playwright HD Test');
    await page.getByPlaceholder(/Preamp:/i).fill(
      [
        'Preamp: -6.3 dB',
        'Filter 1: ON LSC Fc 105 Hz Gain 6.5 dB Q 0.70',
        'Filter 2: ON PK Fc 3158 Hz Gain -1.8 dB Q 3.67'
      ].join('\n')
    );
    await page.getByRole('button', { name: 'Import Profile' }).click();

    // Verify imported profile heading & badge
    await expect(page.getByText('AutoEQ Import Playwright HD Test')).toBeVisible();
    await expect(page.getByText('Imported Measurement')).toBeVisible();

    // Edit Band 1 Gain in the Parametric EQ table from 6.5 -> 3.2
    const firstRowGainInput = page.locator('tbody tr').first().locator('input[type="number"]').nth(1);
    await firstRowGainInput.fill('3.2');
    await firstRowGainInput.blur();

    // Trigger Export and inspect downloaded EqualizerAPO .txt
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export/i }).click();
    const download = await downloadPromise;
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const exportedText = fs.readFileSync(filePath!, 'utf8');

    expect(exportedText).toContain('Filter 1: ON LSC Fc 105 Hz Gain 3.20 dB Q 0.70');
    expect(exportedText).toContain('Filter 2: ON PK Fc 3158 Hz Gain -1.80 dB Q 3.67');
  });

  test('A/B/C/D snapshots store, recall, and persist across page reload', async ({ page }) => {
    await page.goto('/');

    // Select Studio Flat and store into Snapshot A
    await page.getByRole('button', { name: 'Studio Flat' }).click();
    const snapA = page.getByRole('button', { name: 'A', exact: true });
    await snapA.click({ modifiers: ['Shift'] });

    // Switch to Diffuse Field and store into Snapshot B
    await page.getByRole('button', { name: 'Diffuse Field' }).click();
    const snapB = page.getByRole('button', { name: 'B', exact: true });
    await snapB.click({ modifiers: ['Shift'] });

    // Wait for debounced localStorage save
    await page.waitForTimeout(500);

    // Recall Snapshot A -> Studio Flat should be active (purple border/bg) + verify rich hover tooltip
    await snapA.click();
    await expect(page.getByRole('button', { name: 'Studio Flat' })).toHaveClass(/border-purple-500/);
    await expect(snapA).toHaveAttribute('title', /Slot A:.*Soho Console A/i);

    // Recall Snapshot B -> Diffuse Field should be active
    await snapB.click();
    await expect(page.getByRole('button', { name: 'Diffuse Field' })).toHaveClass(/border-purple-500/);
    await expect(snapB).toHaveAttribute('title', /Slot B:.*Soho Console A/i);

    // Wait for save, reload, and verify Snapshot B + Diffuse Field persisted
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Diffuse Field' })).toHaveClass(/border-purple-500/);

    // Verify Snapshot A still recalls Studio Flat after reload
    await page.getByRole('button', { name: 'A', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Studio Flat' })).toHaveClass(/border-purple-500/);
  });

  test('feedback-loop warning banner appears for same physical output and clears on distinct device', async ({
    page
  }) => {
    await page.addInitScript(() => {
      const fakeDevices = [
        { deviceId: 'default', kind: 'audiooutput', label: 'Default - Speakers (Audient iD14)', groupId: 'grp-audient', toJSON() { return this; } },
        { deviceId: 'hw-audient', kind: 'audiooutput', label: 'Speakers (Audient iD14)', groupId: 'grp-audient', toJSON() { return this; } },
        { deviceId: 'hw-realtek', kind: 'audiooutput', label: 'Headphones (Realtek Audio)', groupId: 'grp-realtek', toJSON() { return this; } }
      ];
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          enumerateDevices: async () => fakeDevices,
          addEventListener: () => {},
          removeEventListener: () => {},
          getDisplayMedia: async () => {
            const ctx = new AudioContext();
            const dest = ctx.createMediaStreamDestination();
            return dest.stream;
          },
          getUserMedia: async () => {
            const ctx = new AudioContext();
            const dest = ctx.createMediaStreamDestination();
            return dest.stream;
          }
        }
      });
    });

    await page.goto('/');

    // Select Win Audio (Loopback) with Out: System Default -> warning visible
    const sourceSelect = page.locator('footer select[title="Audio input source"]');
    await sourceSelect.selectOption('system-loopback');
    await expect(page.getByText(/Feedback loop warning/i)).toBeVisible();

    // Select physical device sharing the same groupId as Windows default -> STILL visible
    const outputSelect = page.locator('footer select[title="Output device for processed headphone audio"]');
    await outputSelect.selectOption('hw-audient');
    await expect(page.getByText(/Feedback loop warning/i)).toBeVisible();

    // Select distinct physical output -> warning disappears
    await outputSelect.selectOption('hw-realtek');
    await expect(page.getByText(/Feedback loop warning/i)).toHaveCount(0);
  });

  test('header bar stays crisp at 1280px and restores full layout at 1920px', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    // Pick HiFiMAN Ananda Stealth to test a long headphone model name at 1280px
    await page.locator('header button[title="Open headphone picker & AutoEQ importer"]').click();
    await page.getByPlaceholder(/Search/i).fill('Ananda Stealth');
    const anandaOption = page.getByRole('button', { name: /Ananda Stealth/i }).first();
    if (await anandaOption.isVisible().catch(() => false)) {
      await anandaOption.click();
    } else {
      await page.keyboard.press('Escape');
    }

    // Toggle virtual room off so we verify the "Room Off / EQ Only" pill directly
    await page.getByRole('button', { name: /Room & Translation/i }).click();
    const roomSwitch = page.locator('[role="switch"]').first();
    if ((await roomSwitch.getAttribute('aria-checked')) === 'true') {
      await roomSwitch.click();
    }
    await expect(page.locator('header').getByText('EQ Only')).toBeVisible();

    const headerMetrics1280 = await page.evaluate(() => {
      const header = document.querySelector('header')!;
      const hpBtn = header.querySelector(
        'button[title="Open headphone picker & AutoEQ importer"]'
      )!;
      const hpLines = hpBtn.querySelectorAll('div > div');
      const modelEl = hpLines[hpLines.length - 1] as HTMLElement;
      const roomBtn = Array.from(header.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('EQ Only')
      )!;
      const roomLines = Array.from(roomBtn.querySelectorAll('div > div')).map((el) => ({
        text: el.textContent?.trim(),
        height: el.getBoundingClientRect().height
      }));
      const tabIconsVisible = Array.from(header.querySelectorAll('nav svg')).some(
        (svg) => getComputedStyle(svg).display !== 'none'
      );
      return {
        overflow: header.scrollWidth > header.clientWidth,
        scrollWidth: header.scrollWidth,
        clientWidth: header.clientWidth,
        roomBtnHeight: roomBtn.getBoundingClientRect().height,
        roomLines,
        modelText: modelEl.textContent?.trim(),
        modelTruncated: modelEl.scrollWidth > modelEl.clientWidth,
        modelScrollW: modelEl.scrollWidth,
        modelClientW: modelEl.clientWidth,
        tabIconsVisible
      };
    });

    expect(headerMetrics1280.overflow).toBe(false);
    expect(headerMetrics1280.roomBtnHeight).toBeLessThanOrEqual(44);
    for (const line of headerMetrics1280.roomLines) {
      expect(line.height).toBeLessThanOrEqual(16);
    }
    expect(headerMetrics1280.modelTruncated).toBe(false);
    expect(headerMetrics1280.tabIconsVisible).toBe(false);

    // Check 1920x1080 fullscreen restores tab icons and Auto-Headroom badge without overflow
    await page.setViewportSize({ width: 1920, height: 1080 });
    const headerMetrics1920 = await page.evaluate(() => {
      const header = document.querySelector('header')!;
      const tabIconsVisible = Array.from(header.querySelectorAll('nav svg')).every(
        (svg) => getComputedStyle(svg).display !== 'none'
      );
      const headroomBadge = header.querySelector(
        '[title="Automatic headroom pre-attenuation + 2ms lookahead true-peak limiter"]'
      );
      const headroomVisible = headroomBadge
        ? getComputedStyle(headroomBadge).display !== 'none'
        : false;
      return {
        overflow: header.scrollWidth > header.clientWidth,
        tabIconsVisible,
        headroomVisible
      };
    });

    expect(headerMetrics1920.overflow).toBe(false);
    expect(headerMetrics1920.tabIconsVisible).toBe(true);
    expect(headerMetrics1920.headroomVisible).toBe(true);
  });

  test('pro monitor controller toolbar and Visual Studio Stage + BRIR loader work at 1280px', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    // Pro Monitor Controller strip visible and non-overflowing (with inline SVG filter icons)
    const toolbar = page.getByRole('toolbar', { name: 'Pro Monitor Controller' });
    await expect(toolbar).toBeVisible();
    for (const label of ['MONO', '1-SPK', 'SIDE', 'L', 'R', 'L↔R', 'Ø', 'DIM -20dB']) {
      await expect(toolbar.getByRole('button', { name: label, exact: true })).toBeVisible();
    }
    // Verify 1-SPK highlights amber, is mutually exclusive with MONO/SIDE, and resets cleanly
    const spk1Btn = toolbar.getByRole('button', { name: '1-SPK', exact: true });
    await spk1Btn.click();
    await expect(spk1Btn).toHaveClass(/bg-amber-500/);
    await expect(toolbar.getByTestId('monitor-reset-pill')).toContainText('1-SPK');
    await toolbar.getByRole('button', { name: 'MONO', exact: true }).click();
    await expect(spk1Btn).toHaveAttribute('aria-pressed', 'false');
    await toolbar.getByTestId('monitor-reset-pill').click();
    await expect(toolbar.getByText('CLEAN STEREO')).toBeVisible();
    for (const id of ['band-solo-low', 'band-solo-mid', 'band-solo-high']) {
      const btn = toolbar.getByTestId(id);
      await expect(btn).toBeVisible();
      await expect(btn.locator('svg')).toHaveCount(1);
    }
    const toolbarOverflow = await toolbar.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(toolbarOverflow).toBe(false);

    // Toggle several diagnostic checks and confirm amber highlight + single clickable Reset pill works
    const swapBtn = toolbar.getByRole('button', { name: 'L↔R', exact: true });
    await swapBtn.click();
    await expect(swapBtn).toHaveClass(/bg-amber-500/);
    await toolbar.getByTestId('band-solo-low').click();
    await expect(toolbar.getByTestId('band-solo-low')).toHaveClass(/bg-amber-500/);
    const resetPill = toolbar.getByTestId('monitor-reset-pill');
    await expect(resetPill).toBeVisible();
    await expect(resetPill).toContainText(/L↔R · LP/i);
    await resetPill.click();
    await expect(toolbar.getByText('CLEAN STEREO')).toBeVisible();

    // Navigate to Room & Translation tab and verify Visual Studio Stage + 4-tab Categorized Architecture
    await page.getByRole('button', { name: /Room & Translation/i }).click();
    const stage = page.locator('[aria-label^="Visual Studio Stage:"]');
    await expect(stage).toBeVisible();

    const catBar = page.getByRole('tablist', { name: 'Environment Categories' });
    await expect(catBar).toBeVisible();
    await expect(catBar.getByRole('tab', { name: /Studios \(5\)/i })).toBeVisible();
    await expect(catBar.getByRole('tab', { name: /Cars \(3\)/i })).toBeVisible();
    await expect(catBar.getByRole('tab', { name: /Phones & Portable \(6\)/i })).toBeVisible();
    await expect(catBar.getByRole('tab', { name: /Club & Home \(5\)/i })).toBeVisible();

    // Verify photorealistic 21:9 .webp backdrop loaded cleanly
    const activeImgLoaded = await stage.locator('img[alt="Soho Console A"]').evaluate(
      (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
    );
    expect(activeImgLoaded).toBe(true);

    // Bi-directional sync: initial Soho Console A starts on its signature Midfields speaker
    const dock = stage.getByRole('group', { name: 'SPEAKER SELECT' });
    await expect(dock).toBeVisible();
    await expect(dock.getByRole('button', { name: 'Midfields' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(stage.locator('[data-spotlight-group="midfields"]')).toHaveAttribute('data-spotlight-active', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'midfields');

    // Click Flush Mains left photo hitbox -> dock, spotlight cutout & driver diagram switch to Flush Mains
    await stage.locator('button[data-speaker-group="flush-mains"]').first().click();
    await expect(dock.getByRole('button', { name: 'Mains' })).toHaveAttribute('aria-pressed', 'true');
    await expect(stage.locator('[data-spotlight-group="flush-mains"]')).toHaveAttribute('data-spotlight-active', 'true');
    await expect(stage.locator('[data-spotlight-group="midfields"]')).toHaveAttribute('data-spotlight-active', 'false');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'flush-mains');
    await expect(stage).toHaveAttribute('aria-label', /British Console Room/);

    // Click Mono Cube center hitbox -> dock, spotlight cutout & driver diagram switch to Mono
    await stage.locator('button[data-speaker-group="mono-cube"]').click();
    await expect(dock.getByRole('button', { name: 'Mono' })).toHaveAttribute('aria-pressed', 'true');
    await expect(stage.locator('[data-spotlight-group="mono-cube"]')).toHaveAttribute('data-spotlight-active', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'mono-cube');

    // Click dock White-Cone button -> photo hitbox glow, spotlight cutout & driver diagram update to White-Cone
    await dock.getByRole('button', { name: 'White-Cone' }).click();
    await expect(
      stage.locator('button[data-speaker-group="white-cone"]').first()
    ).toHaveAttribute('data-speaker-active', 'true');
    await expect(stage.locator('[data-spotlight-group="white-cone"]')).toHaveAttribute('data-spotlight-active', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'white-cone');

    // Switching studio cards loads each studio's signature default speaker (does NOT carry over White-Cone)
    await page.getByRole('button', { name: /LA Pop \/ Hip-Hop Room/i }).click();
    await expect(dock.getByRole('button', { name: 'Mains' })).toHaveAttribute('aria-pressed', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'flush-mains');
    await expect(dock.getByRole('button', { name: 'Nearfields' })).toBeVisible();
    await expect(dock.getByRole('button', { name: 'White-Cone' })).toBeVisible();
    await dock.getByRole('button', { name: 'Nearfields' }).click();
    await expect(stage.locator('[data-spotlight-group="nearfields"]')).toHaveAttribute('data-spotlight-active', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'nearfields');
    await dock.getByRole('button', { name: 'White-Cone' }).click();
    await expect(stage.locator('[data-spotlight-group="white-cone"]')).toHaveAttribute('data-spotlight-active', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'white-cone');

    // Mastering -> Towers (mastering-towers), Home -> Nearfields, Classic Large -> Midfields
    await page.getByRole('button', { name: /Ultra-Linear Mastering Suite/i }).click();
    await expect(dock.getByRole('button', { name: 'Towers' })).toHaveAttribute('aria-pressed', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'mastering-towers');

    await page.getByRole('button', { name: /Home Project Studio/i }).click();
    await expect(dock.getByRole('button', { name: 'Nearfields' })).toHaveAttribute('aria-pressed', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'nearfields');

    await page.getByRole('button', { name: /Classic Large-Room Studio/i }).click();
    await expect(dock.getByRole('button', { name: 'Midfields' })).toHaveAttribute('aria-pressed', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'midfields');

    // Explicit Favorites pill still recalls exact saved room + speaker (Soho · White-Cone)
    await page.getByTestId('favorites-bar').getByTestId('favorite-pill').filter({ hasText: 'Soho · White-Cone' }).click();
    await expect(stage).toHaveAttribute('aria-label', /British Console Room/);
    await expect(dock.getByRole('button', { name: 'White-Cone' })).toHaveAttribute('aria-pressed', 'true');
    await expect(stage.getByTestId('active-speaker-diagram')).toHaveAttribute('data-speaker-arch', 'white-cone');

    // Switch categories and verify single-system backdrops have ZERO fake hitboxes or SPEAKER SELECT dock
    await catBar.getByRole('tab', { name: /Cars \(3\)/i }).click();
    await expect(page.getByRole('button', { name: /SUV w\/ Trunk Sub/i })).toBeVisible();
    await page.getByRole('button', { name: /Luxury Sedan/i }).click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toHaveCount(0);
    await expect(stage.locator('button[data-speaker-group]')).toHaveCount(0);

    await catBar.getByRole('tab', { name: /Phones & Portable \(6\)/i }).click();
    await expect(page.getByRole('button', { name: /Budget Mono Phone/i })).toBeVisible();
    await page.getByRole('button', { name: /Budget Mono Phone/i }).click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toHaveCount(0);
    await expect(stage.locator('button[data-speaker-group]')).toHaveCount(0);

    // New Over-Ear ANC & Classic Studio Closed-Backs -> 0% XFEED, zero dock
    await page.getByRole('button', { name: /Over-Ear ANC Headphones/i }).click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toHaveCount(0);
    await expect(stage.getByText('0%')).toBeVisible();
    await page.getByRole('button', { name: /Classic Studio Closed-Backs/i }).click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toHaveCount(0);
    await expect(stage.getByText('0%')).toBeVisible();

    await catBar.getByRole('tab', { name: /Club & Home \(5\)/i }).click();
    await expect(page.getByRole('button', { name: /Nightclub PA/i })).toBeVisible();

    // New Outdoor Festival & Café Ceiling -> zero fake dock; Café shows MONO XFEED
    await page.getByRole('button', { name: /Outdoor Festival Mainstage/i }).click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toHaveCount(0);
    await page.getByRole('button', { name: /Café \/ Retail Ceiling Speakers/i }).click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toHaveCount(0);
    await expect(stage.getByText('MONO', { exact: true }).first()).toBeVisible();

    // Consumer Earbuds -> clean backdrop, no dock or hitboxes
    await page.getByRole('button', { name: /Consumer Earbuds/i }).click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toHaveCount(0);
    await expect(stage.locator('button[data-speaker-group]')).toHaveCount(0);

    // Nightclub PA -> 2 real DSP-wired listening modes: Dancefloor PA (1.00s) & DJ Booth (0.45s)
    await page.getByRole('button', { name: /Nightclub PA/i }).click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toBeVisible();
    await expect(stage.getByText('1.00s').first()).toBeVisible();
    await stage.locator('button[data-speaker-group="dj-booth"]').first().click();
    await expect(stage.getByRole('button', { name: 'DJ Booth', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(stage.getByText('0.45s').first()).toBeVisible();

    // Living Room TV / Soundbar -> 2 real DSP-wired listening modes: TV Soundbar (0.55s) & Hi-Fi Bookshelves (0.48s)
    await page.getByRole('button', { name: /Living Room TV \/ Soundbar/i }).click();
    await expect(stage.getByText('0.55s').first()).toBeVisible();
    await stage.getByRole('button', { name: 'Hi-Fi Bookshelves', exact: true }).click();
    await expect(stage.locator('button[data-speaker-group="hifi-bookshelves"]').first()).toHaveAttribute('data-speaker-active', 'true');
    await expect(stage.getByText('0.48s').first()).toBeVisible();

    // Switch back to Studios and verify new Classic Large-Room Studio dock/hitbox sync
    await catBar.getByRole('tab', { name: /Studios \(5\)/i }).click();
    await page.getByRole('button', { name: /Classic Large-Room Studio/i }).click();
    await expect(stage).toHaveAttribute('aria-label', /Classic Large-Room Studio/);
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' })).toBeVisible();
    await stage.locator('button[data-speaker-group="mono-cube"]').click();
    await expect(stage.getByRole('group', { name: 'SPEAKER SELECT' }).getByRole('button', { name: 'Mono' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /Ultra-Linear Mastering Suite/i }).click();
    await expect(stage).toHaveAttribute('aria-label', /Ultra-Linear Mastering Suite/);

    // Verify single non-stacking SVG spotlight scrim with lightened 0.35 opacity (never stacks dark scrims)
    await expect(stage.getByTestId('spotlight-svg-scrim')).toHaveCount(1);
    const scrimFill = await stage
      .getByTestId('spotlight-svg-scrim')
      .locator('rect[mask]')
      .getAttribute('fill');
    expect(scrimFill).toBe('rgba(3, 7, 16, 0.35)');

    // Switch to LA Pop / Hip-Hop Room in Flush Mains and Mono Cube modes to verify studio switching
    await page.getByRole('button', { name: /LA Pop \/ Hip-Hop Room/i }).click();
    await dock.getByRole('button', { name: 'Mono' }).click();

    // Open Advanced DSP drawer, load Demo True-Stereo BRIR, and verify convolution overlay + DF-EQ cue + bypassed conflicting controls
    await page.getByTestId('advanced-dsp-toggle').click();
    await page.getByRole('button', { name: 'Load Demo True-Stereo BRIR' }).click();
    await expect(stage.getByText('Studio BRIR Convolution Active')).toBeVisible();
    await expect(page.getByText('Apply Speaker / Device Tone')).toBeVisible();
    await expect(page.getByText('4ch True-Stereo (LL/LR/RL/RR)').first()).toBeVisible();
    await expect(page.getByTestId('brir-df-cue')).toBeVisible();
    await expect(page.getByTestId('brir-df-cue')).toContainText('Force Diffuse Field');
    await expect(page.getByTestId('brir-clarity-bypass-badge')).toHaveText('Bypassed by BRIR');
    await expect(page.getByRole('button', { name: '1-SPK', exact: true })).toBeDisabled();
    await expect(page.getByTestId('clarity-air-card').getByLabel('Crossfeed Amount')).toBeDisabled();
    await expect(page.getByLabel('Global Output Tilt')).toBeEnabled();
    await expect(page.getByText('Global Output Tilt (post-BRIR EQ)')).toBeVisible();
  });

  test('Room & Translation tab fits above the fold with zero scroll at 1920x1080 and 1440x900', async ({
    page
  }) => {
    for (const vp of [
      { width: 1920, height: 1080 },
      { width: 1440, height: 900 }
    ]) {
      await page.setViewportSize(vp);
      // Ensure fresh Reality default state on each viewport check
      await page.goto('/');
      await page.evaluate(() => window.localStorage.removeItem('truephones_advanced_dsp_v1'));
      await page.goto('/');
      await page.getByRole('button', { name: /Room & Translation/i }).click();

      const container = page.getByTestId('room-scroll-container');
      await expect(container).toBeVisible();
      // Default "Reality" view starts with Advanced DSP collapsed
      await expect(page.getByTestId('studio-brir-bar')).toHaveCount(0);
      await expect(page.getByTestId('room-dsp-rack')).toHaveCount(0);
      await page.waitForTimeout(150);

      const collapsedMetrics = await container.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight
      }));
      expect(
        collapsedMetrics.scrollHeight,
        `Collapsed Reality zero-scroll failed at ${vp.width}x${vp.height}: scrollHeight=${collapsedMetrics.scrollHeight}, clientHeight=${collapsedMetrics.clientHeight}`
      ).toBeLessThanOrEqual(collapsedMetrics.clientHeight);

      // Expand Advanced DSP and verify full rack + BRIR bar still fit zero-scroll
      await page.getByTestId('advanced-dsp-toggle').click();
      await expect(page.getByTestId('studio-brir-bar')).toBeVisible();
      await expect(page.getByTestId('room-dsp-rack')).toBeVisible();
      // Wait for 300ms stage width/height transition to finish before measuring scrollHeight
      await page.waitForTimeout(420);

      const metrics = await container.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight
      }));
      expect(
        metrics.scrollHeight,
        `Zero-scroll check failed on Studios (5) at ${vp.width}x${vp.height}: scrollHeight=${metrics.scrollHeight}, clientHeight=${metrics.clientHeight}`
      ).toBeLessThanOrEqual(metrics.clientHeight);

      // Also verify 6-card Phones & Portable tab fits in a single row with zero scroll
      await page.getByRole('tab', { name: /Phones & Portable \(6\)/i }).click();
      await page.waitForTimeout(80);
      const portableMetrics = await container.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight
      }));
      expect(
        portableMetrics.scrollHeight,
        `Zero-scroll check failed on Phones & Portable (6) at ${vp.width}x${vp.height}: scrollHeight=${portableMetrics.scrollHeight}, clientHeight=${portableMetrics.clientHeight}`
      ).toBeLessThanOrEqual(portableMetrics.clientHeight);
      await page.getByRole('tab', { name: /Studios \(5\)/i }).click();

      // Confirm foreground stage keeps exact 21:9 ratio and scales up meaningfully on 1080p
      const stageFrame = page.getByTestId('visual-stage-frame');
      const stageBox = await stageFrame.boundingBox();
      expect(stageBox, `Visual stage frame missing at ${vp.width}x${vp.height}`).not.toBeNull();
      expect(Math.abs(stageBox!.width / stageBox!.height - 21 / 9)).toBeLessThan(0.03);
      if (vp.height >= 1080) {
        expect(stageBox!.height).toBeGreaterThanOrEqual(380);
        expect(stageBox!.width).toBeGreaterThanOrEqual(880);
      }

      // Confirm bottom-most controls inside all 3 DSP cards sit fully above the footer
      const footerTop = await page.locator('footer').evaluate((el) => el.getBoundingClientRect().top);
      for (const label of ['Stereo Width', 'Air Crossover', 'Output Trim']) {
        const box = await page.getByText(label, { exact: true }).boundingBox();
        expect(box, `Label "${label}" missing at ${vp.width}x${vp.height}`).not.toBeNull();
        expect(
          box!.y + box!.height,
          `"${label}" clipped below footer at ${vp.width}x${vp.height}`
        ).toBeLessThanOrEqual(footerTop);
      }
    }
  });

  test('Favorites pinning, Focus Mode persistence, Per-Speaker Trim, Calibration EQ zero-scroll, HRTF Guided Tune, Surround 2.0 LFE disable, and footer segmented meters', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Footer segmented meters + High-Q Detail slider present
    await expect(page.getByTestId('segmented-meter-in')).toBeVisible();
    await expect(page.getByTestId('segmented-meter-out')).toBeVisible();
    await expect(page.getByLabel('High-Q Detail')).toBeVisible();

    // Calibration EQ: single-row 4 Target Curves + collapsed 1-row inspector + zero-scroll at 1440x900 & 1920x1080
    const targetRow = page.getByTestId('target-curve-row');
    const targetButtons = targetRow.locator('button');
    await expect(targetButtons).toHaveCount(4);
    await expect(page.getByRole('button', { name: 'B&K Room Tilt' })).toHaveCount(0);
    const ys = await targetButtons.evaluateAll((els) =>
      els.map((el) => Math.round(el.getBoundingClientRect().top))
    );
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(2);

    // Select Harman IE 2019 preset + Diffuse Field and verify inline IEM note + zero-scroll
    await page.locator('header button[title="Open headphone picker & AutoEQ importer"]').click();
    await page.getByRole('button', { name: /Moondrop.*Blessing 2/i }).click();
    await page.getByRole('button', { name: 'Diffuse Field' }).click();
    await expect(page.getByTestId('iem-target-note')).toBeVisible();
    await expect(page.getByTestId('iem-target-note')).toContainText('IE 2019');

    // Collapsed by default (1 row) -> Expand All Bands -> Collapse back
    await expect(page.locator('tbody tr')).toHaveCount(1);
    const calContainer = page.getByTestId('calibration-scroll-container');
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 }
    ]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(100);
      const m = await calContainer.evaluate((el) => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight
      }));
      expect(
        m.scrollHeight,
        `Calibration EQ zero-scroll failed at ${vp.width}x${vp.height}: ${m.scrollHeight} > ${m.clientHeight}`
      ).toBeLessThanOrEqual(m.clientHeight);
    }
    // Restore Harman OE 2018 so IEM note disappears
    await page.getByRole('button', { name: 'Harman OE 2018' }).click();
    await expect(page.getByTestId('iem-target-note')).toHaveCount(0);

    await page.getByTestId('toggle-bands-btn').click();
    expect(await page.locator('tbody tr').count()).toBeGreaterThan(1);
    await page.getByTestId('toggle-bands-btn').click();
    await expect(page.locator('tbody tr')).toHaveCount(1);

    // Personalized HRTF: Guided 3-step Ear Calibration wizard
    await page.getByRole('button', { name: /Personalized HRTF/i }).click();
    await page.getByTestId('guided-tune-btn').click();
    await expect(page.getByTestId('guided-wizard-card')).toContainText('Front Externalization');
    await expect(page.locator('[data-highlighted="true"]')).toHaveCount(2);
    await expect(page.locator('[data-dimmed="true"]')).toHaveCount(4);
    await page.getByTestId('guided-next-btn').click();
    await expect(page.getByTestId('guided-wizard-card')).toContainText('Rear Separation');
    await page.getByTestId('guided-next-btn').click();
    await expect(page.getByTestId('guided-wizard-card')).toContainText('Overhead Elevation');
    await page.getByTestId('guided-finish-btn').click();
    await expect(page.getByTestId('guided-wizard-card')).toHaveCount(0);

    // Surround / 7.1.4: 2.0 disables LFE controls and renders 2 live channel meters; 7.1.4 enables LFE & renders 12 meters
    await page.getByRole('button', { name: /Surround \/ 7\.1\.4/i }).click();
    await expect(page.getByTestId('lfe-controls').locator('input[type="range"]')).toBeDisabled();
    await expect(page.getByTestId('channel-activity-meter')).toHaveCount(2);
    await page.getByRole('button', { name: '7.1.4', exact: true }).click();
    await expect(page.getByTestId('lfe-controls').locator('input[type="range"]')).toBeEnabled();
    await expect(page.getByTestId('channel-activity-meter')).toHaveCount(12);

    // Room & Translation: Favorites bar (4 defaults, cross-category jump, pin/unpin persistence) + Focus Mode
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.getByRole('button', { name: /Room & Translation/i }).click();
    const faveBar = page.getByTestId('favorites-bar');
    await expect(faveBar.getByTestId('favorite-pill')).toHaveCount(4);

    // Jump straight from Studios to SUV w/ Sub via Favorites pill
    await faveBar.getByTestId('favorite-pill').filter({ hasText: 'SUV w/ Sub' }).click();
    await expect(page.locator('[aria-label^="Visual Studio Stage:"]')).toHaveAttribute(
      'aria-label',
      /SUV w\/ Trunk Sub/
    );

    // Switch to Luxury Sedan and pin it -> 5 favorites
    await page.getByRole('button', { name: /Luxury Sedan/i }).click();
    await page.getByTestId('favorite-pin-btn').click();
    await expect(faveBar.getByTestId('favorite-pill')).toHaveCount(5);

    // Advanced DSP defaults to collapsed ("Reality" view) with no Custom DSP dot
    await expect(page.getByTestId('studio-brir-bar')).toHaveCount(0);
    await expect(page.getByTestId('room-dsp-rack')).toHaveCount(0);
    await expect(page.getByTestId('custom-dsp-dot')).toHaveCount(0);

    // Expand Advanced DSP -> adjust Room Tone -> Custom DSP dot appears -> Reset to Authentic clears it
    await page.getByTestId('advanced-dsp-toggle').click();
    await expect(page.getByTestId('studio-brir-bar')).toBeVisible();
    await expect(page.getByTestId('room-dsp-rack')).toBeVisible();
    await page.getByLabel('Room Tone').fill('0.5');
    await expect(page.getByTestId('custom-dsp-dot')).toBeVisible();
    await page.getByTestId('reset-authentic-btn').click();
    await expect(page.getByTestId('custom-dsp-dot')).toHaveCount(0);

    // Reload and confirm BOTH expanded Advanced DSP state and 5 pinned Favorites persisted
    await page.reload();
    await page.getByRole('button', { name: /Room & Translation/i }).click();
    await expect(page.getByTestId('room-dsp-rack')).toBeVisible();
    await expect(page.getByTestId('favorites-bar').getByTestId('favorite-pill')).toHaveCount(5);

    // Collapse Advanced DSP back to clean Reality view
    await page.getByTestId('advanced-dsp-toggle').click();
    await expect(page.getByTestId('studio-brir-bar')).toHaveCount(0);
    await expect(page.getByTestId('room-dsp-rack')).toHaveCount(0);
  });

  test('Ctrl+K Quick-Switcher (41 targets), Mini-Bar mode, global hotkeys, undo/redo, and footer pro metering', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Footer pro metering: split L/R OUT TP, phase correlation, dB master volume + Mute, THRU toggle
    await expect(page.getByTestId('segmented-meter-out')).toBeVisible();
    await expect(page.getByTestId('phase-correlation-meter')).toBeVisible();
    await expect(page.getByTestId('master-volume-db')).toBeVisible();
    await expect(page.getByTestId('thru-toggle-btn')).toBeVisible();
    await page.getByTestId('master-mute-btn').click();
    await expect(page.getByTestId('master-volume-db')).toContainText('-∞ dB');
    await page.getByTestId('master-mute-btn').click();

    // Global keyboard shortcuts: M (Mono), D (Dim), B (Bypass + desaturated EQ graph)
    const toolbar = page.getByRole('toolbar', { name: 'Pro Monitor Controller' });
    await page.keyboard.press('m');
    await expect(toolbar.getByTestId('monitor-reset-pill')).toContainText('MONO');
    await page.keyboard.press('d');
    await expect(toolbar.getByTestId('monitor-reset-pill')).toContainText('DIM');
    await toolbar.getByTestId('monitor-reset-pill').click();
    await expect(toolbar.getByText('CLEAN STEREO')).toBeVisible();

    await page.keyboard.press('b');
    await expect(page.getByTestId('eq-bypass-badge')).toBeVisible();
    await expect(page.getByTestId('eq-graph-svg')).toHaveClass(/saturate-0/);
    await page.keyboard.press('b');
    await expect(page.getByTestId('eq-bypass-badge')).toHaveCount(0);

    // Undo / Redo on Calibration EQ (Ctrl+Z / Ctrl+Y)
    await page.getByRole('button', { name: 'Studio Flat' }).click();
    await expect(page.getByRole('button', { name: 'Studio Flat' })).toHaveClass(/border-purple-500/);
    await page.keyboard.press('Control+z');
    await expect(page.getByRole('button', { name: 'Harman OE 2018' })).toHaveClass(/border-purple-500/);
    await page.keyboard.press('Control+y');
    await expect(page.getByRole('button', { name: 'Studio Flat' })).toHaveClass(/border-purple-500/);

    // Ctrl+K Quick-Switcher lists all 41 targets, filters, and jumps immediately
    await page.keyboard.press('Control+k');
    const modal = page.getByTestId('quick-switcher-modal');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('quick-switcher-item')).toHaveCount(41);
    await modal.locator('input').fill('Festival');
    await expect(modal.getByTestId('quick-switcher-item')).toHaveCount(1);
    await modal.locator('input').press('Enter');
    await expect(modal).toHaveCount(0);
    await expect(page.getByTestId('header-room-pill')).toContainText('Festival');

    // Mini-Bar toggle collapses to floating strip and restores cleanly
    await page.getByTestId('minibar-toggle-btn').click();
    await expect(page.getByTestId('mini-bar-view')).toBeVisible();
    await page.getByTestId('minibar-expand-btn').click();
    await expect(page.getByTestId('mini-bar-view')).toHaveCount(0);
    await expect(page.getByRole('toolbar', { name: 'Pro Monitor Controller' })).toBeVisible();

    // Expand Advanced DSP -> Room Tone slider present on Room & Translation tab + zero-scroll preserved
    await page.getByTestId('header-room-pill').click();
    await page.getByTestId('advanced-dsp-toggle').click();
    await expect(page.getByLabel('Room Tone')).toBeVisible();
    const roomContainer = page.getByTestId('room-scroll-container');
    // Wait for 300ms stage width/height transition to finish before measuring scrollHeight
    await page.waitForTimeout(420);
    const roomMetrics = await roomContainer.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight
    }));
    expect(
      roomMetrics.scrollHeight,
      `Room zero-scroll failed at 1440x900: ${roomMetrics.scrollHeight} > ${roomMetrics.clientHeight}`
    ).toBeLessThanOrEqual(roomMetrics.clientHeight);
  });
});
