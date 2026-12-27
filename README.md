# TruePhones — Open Headphone Calibration, Personalized HRTF & Spatial Monitoring

A clean, modern recreation of the **Realphones 2** workflow designed to fix its most common disadvantages and add the most consistently requested features.

Delivered in **two formats** sharing the same DSP architecture and acoustic presets:
1. **Desktop App** (`Electron + React + TypeScript + Web Audio AudioWorklet`) — builds and runs immediately with Node.js.
2. **Native DAW Plugin** (`vst3/` — C++20 / JUCE 8 `VST3` + `Standalone`) — ready to compile on Windows & macOS via CMake or GitHub Actions.

---

## How TruePhones Fixes Realphones 2's Disadvantages

| Realphones 2 Disadvantage | How TruePhones Fixes It |
|---|---|
| Cluttered UI / confusing presets & snapshots | Clean 4-tab studio layout (`Calibration EQ`, `Room & Translation`, `Personalized HRTF`, `Surround / 7.1.4`) with A/B/C/D snapshots |
| Opaque correction curves | Interactive SVG graph displaying **Measured**, **Applied Correction**, **Target Offset**, and **Combined Result** + live FFT spectrum overlay; drag nodes directly |
| Phase smearing & dull high-end "air" | **Phase-Safe Crossfeed** (below 720 Hz only) + **HF Air Preservation** crossover (configurable 4–14 kHz) keeping top-end transients crisp |
| Internal clipping on heavy boosts | **Auto-Headroom Pre-Attenuation** + **2 ms Lookahead True-Peak Limiter** guaranteeing zero output clipping |
| Loudness bias when A/B bypassing | **K-Weighted Loudness-Matched Bypass** with 12 ms clickless crossfade |
| Missing headphones / unit variance | **226 built-in headphone profiles** + one-click **AutoEQ / Oratory1990 `.txt` & GraphicEQ import** + Bass/Mid/Treble Unit-Variance trims |

## Added Most-Requested Features

- **Personalized HRTF Calibration:** Woodworth ITD scaled by head width (13–19 cm), dual pinna notches (elevation & front-back localization), torso bounce, an **interactive Perceptual Ear-Tuning Compass** with pink-noise bursts & auto orbit sweep, plus **custom stereo `.wav` / SOFA-JSON HRIR convolution**.
- **Multichannel & Atmos-Style Monitoring:** `2.0`, `5.1`, `7.1`, and `7.1.4` (12-channel with 4 height speakers) interactive speaker radar with drag-to-reposition, Ping, Mute/Solo, 80/120 Hz LFE crossover, native multichannel file/input support, and optional Smart Stereo→Surround upmix.
- **12 Acoustic Environments:** 5 Studio Control Rooms (*Nearfield, Midfield, Mains, Mastering, Mono Mixcube*) and 7 Consumer Translation Checks (*Car Stereo, Smartphone, Laptop, Bluetooth, Smart TV, Nightclub PA, Ambient Cafe*).
- **Automatic Offline Render Bypass (VST3):** Uses `isNonRealtime()` so your DAW never bakes headphone calibration into exported bounces.

---

## Running the Desktop App

> On Windows PowerShell with script execution disabled, use `npm.cmd`.

```powershell
cd TruePhones
npm.cmd install

# Verify types, unit tests, and production bundle
npm.cmd run typecheck
npm.cmd test
npm.cmd run build

# Launch in dev mode (Vite + Electron)
npm.cmd run dev

# Build standalone Windows NSIS installer
npm.cmd run dist
```

### Routing System or DAW Audio into the Desktop App
Select **`Live / Cable`** in the bottom transport bar and choose a virtual audio cable loopback device (e.g., [VB-Cable](https://vb-audio.com/Cable/) or VoiceMeeter) so Spotify, YouTube, or DAW output runs through TruePhones in real time.

---

## Building the Native VST3 Plugin (`vst3/`)

See [`vst3/README.md`](vst3/README.md) for CMake + Visual Studio Build Tools instructions. A GitHub Actions workflow is also included at [`.github/workflows/build-vst3.yml`](.github/workflows/build-vst3.yml) to build both Windows and macOS VST3 binaries in the cloud.
