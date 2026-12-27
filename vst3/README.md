# TruePhones VST3 & Standalone Plugin (C++20 / JUCE 8)

Native DAW plugin companion to the TruePhones Desktop App, ready to compile as **VST3** and **Standalone** on Windows and macOS.

## Key Features
- **Visible Calibration EQ Curve** + 16-band RBJ biquad chain + one-click **AutoEQ / Oratory1990 `.txt` import**
- **Phase-Safe Virtual Room Engine** with **HF Air Preservation** crossover (prevents muffled highs & stereo smearing)
- **Personalized HRTF** (Woodworth ITD, head-shadow ILD, dual pinna notches, torso bounce) + **custom stereo `.wav` HRIR convolution** (`juce::dsp::Convolution`)
- **Multichannel Input Buses**: `2.0 Stereo`, `5.1`, `7.1`, and `7.1.4` Atmos-style downmix to binaural stereo (with optional stereo upmix + 120 Hz LFE management)
- **Automatic Offline Render Bypass**: checks `isNonRealtime()` so your DAW never bakes headphone calibration into bounced mixes
- **Zero-Clipping Auto-Headroom + 2 ms Lookahead Peak Limiter** + **K-weighted Loudness-Matched Bypass**

## Building Locally (Windows)

Prerequisites:
1. [CMake 3.22+](https://cmake.org/download/)
2. Visual Studio 2022 (or Build Tools) with **Desktop development with C++**

```powershell
cd TruePhones/vst3
cmake -B build -G "Visual Studio 17 2022" -A x64
cmake --build build --config Release
```

JUCE 8.0.6 is automatically downloaded via CMake `FetchContent`. The compiled VST3 bundle will be output under:
`vst3/build/TruePhones_artefacts/Release/VST3/TruePhones.vst3`

Copy `TruePhones.vst3` to `C:\Program Files\Common Files\VST3\` and rescan plugins in your DAW.
