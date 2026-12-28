#pragma once
#include "BiquadChain.h"
#include <array>
#include <vector>
#include <cmath>
#include <algorithm>

namespace truephones {

struct StudioSpeakerPreset {
    const char* id;
    const char* name;
    double lowCutHz;
    double highCutHz;
    double stereoWidth;
    bool monoSum;
    double makeupGainDb;
    std::array<EQBand, 4> colorationBands;
    size_t colorCount;
};

struct VenueAltMode {
    const char* id;
    const char* label;
    double lowCutHz;
    double highCutHz;
    double rt60Sec;
    double lowRt60Sec;
    double erGain;
    double lateGain;
    double dampingHz;
    double stereoWidth;
    double microDriverDrive;
    double monoLowHz;
    double makeupGainDb;
    std::array<EQBand, 6> colorationBands;
    size_t colorCount;
};

struct RoomPreset {
    const char* id;
    const char* name;
    bool isConsumer;
    double lowCutHz;
    double highCutHz;
    double rt60Sec;
    double lowRt60Sec;
    double erGain;
    double lateGain;
    double dampingHz;
    double defaultCrossfeed;
    double defaultAirPreservation;
    double stereoWidth;
    bool monoSum;
    double microDriverDrive;
    double monoLowHz;
    double makeupGainDb;
    std::array<double, 6> erDelaysMs;
    std::array<EQBand, 6> colorationBands;
    size_t colorCount;
};

enum class CrossfeedMode {
    PhaseSafe,
    MSContour,
    Natural,
    Off
};

enum class TargetCurveId {
    Harman2018 = 0,
    SoundGuys = 1,
    StudioFlat = 2,
    DiffuseField = 3
};

// Exact parametric biquad trims relative to Harman OE 2018 (mirrors src/dsp/biquad.ts).
// Zero heap allocation: writes up to 3 bands into caller-provided fixed array.
inline size_t getTargetCurveTrimBands(TargetCurveId target, std::array<EQBand, 3>& out) noexcept {
    switch (target) {
        case TargetCurveId::Harman2018:
            return 0;
        case TargetCurveId::SoundGuys:
            out[0] = { true, FilterType::LowShelf, 120.0, -1.6, 0.71 };
            out[1] = { true, FilterType::Peaking, 3000.0, -1.4, 1.20 };
            out[2] = { true, FilterType::HighShelf, 7500.0, 1.8, 0.71 };
            return 3;
        case TargetCurveId::StudioFlat:
            out[0] = { true, FilterType::LowShelf, 105.0, -5.0, 0.71 };
            out[1] = { true, FilterType::HighShelf, 6000.0, 0.8, 0.71 };
            return 2;
        case TargetCurveId::DiffuseField:
            out[0] = { true, FilterType::LowShelf, 110.0, -5.8, 0.71 };
            out[1] = { true, FilterType::Peaking, 3000.0, 2.2, 1.20 };
            out[2] = { true, FilterType::HighShelf, 8000.0, 1.2, 0.71 };
            return 3;
    }
    return 0;
}

class PhaseSafeRoomEngine {
public:
    void prepare(double sr) {
        sampleRate = sr;
        erLen = std::max(512, static_cast<int>(sr * 0.12));
        erBufL.assign(static_cast<size_t>(erLen), 0.0f);
        erBufR.assign(static_cast<size_t>(erLen), 0.0f);
        erIdx = 0;

        cfLen = std::max(32, static_cast<int>(sr * 0.002));
        cfTapSamp = std::max(1, static_cast<int>(sr * 0.00028));
        cfBufL.assign(static_cast<size_t>(cfLen), 0.0f);
        cfBufR.assign(static_cast<size_t>(cfLen), 0.0f);
        cfIdx = 0;

        constexpr double kPi = 3.14159265358979323846;
        constexpr std::array<double, 4> primeMs { 29.7, 37.1, 41.3, 47.9 };
        fdnSplitAlpha = static_cast<float>(1.0 - std::exp((-2.0 * kPi * 320.0) / sr));
        for (size_t i = 0; i < 4; ++i) {
            const int len = std::max(128, static_cast<int>(primeMs[i] * 0.001 * sr));
            fdnBufs[i].assign(static_cast<size_t>(len), 0.0f);
            fdnDelaySecs[i] = static_cast<double>(len) / sr;
            const float g = static_cast<float>(std::min(0.94, std::pow(10.0, (-3.0 * fdnDelaySecs[i]) / 0.28)));
            fdnGainLow[i] = g;
            fdnGainMid[i] = g;
            fdnIdxs[i] = 0;
            fdnLo[i] = 0.0f;
            fdnLp[i] = 0.0f;
        }

        // 4th-order cascaded Butterworth LPF at 600 Hz (Q=0.5412, Q=1.3065) -> -73 dB+ @ 5 kHz
        cfLpf1.c = BiquadCoeffs::compute({ true, FilterType::LowPass, 600.0, 0.0, 0.5412 }, sr);
        cfLpf2.c = BiquadCoeffs::compute({ true, FilterType::LowPass, 600.0, 0.0, 1.3065 }, sr);
        // M/S Contour crossfeed filters (delay-free minimum-phase Mid/Side acoustic contour)
        msSideHp.c = BiquadCoeffs::compute({ true, FilterType::HighPass, 280.0, 0.0, 0.71 }, sr);
        msSideBoost.c = BiquadCoeffs::compute({ true, FilterType::Peaking, 1400.0, 2.8, 0.9 }, sr);
        msSideTame.c = BiquadCoeffs::compute({ true, FilterType::Peaking, 3200.0, -1.8, 1.4 }, sr);
        msMidLow.c = BiquadCoeffs::compute({ true, FilterType::LowShelf, 280.0, 1.6, 0.65 }, sr);
        msMidDip.c = BiquadCoeffs::compute({ true, FilterType::Peaking, 1100.0, -2.2, 1.0 }, sr);
        msMidHigh.c = BiquadCoeffs::compute({ true, FilterType::HighShelf, 2400.0, 1.5, 0.65 }, sr);
        setAirCrossover(airCrossoverHz);
        mdAttack = static_cast<float>(std::exp(-1.0 / (sr * 0.0015)));
        mdRelease = static_cast<float>(std::exp(-1.0 / (sr * 0.045)));
        mdEnv = 0.0f;
        mlHp1.reset();
        mlHp2.reset();
        monoLowHz = 0.0;
        roomFadeStep = static_cast<float>(1.0 / (sr * 0.020));
        widthStep = static_cast<float>(1.0 / (sr * 0.015));
        paramStep = static_cast<float>(1.0 / (sr * 0.015));
        roomFade = 1.0f;
        switchHoldL = 0.0f;
        switchHoldR = 0.0f;
        lastOutL = 0.0f;
        lastOutR = 0.0f;
        smoothWidth = 1.0f;
        smoothMakeup = 1.0f;
        makeupLinear = 1.0f;
        speakerTrimLinear = 1.0f;
        smoothSpeakerTrim = 1.0f;
        outputTiltDb = 0.0;
        tiltActive = false;
        tiltCoeffAlpha = 1.0 - std::exp(-1.0 / (sr * 0.005));
        tiltLo.reset();
        tiltHi.reset();
        tiltLo.c = BiquadCoeffs::compute({ true, FilterType::LowShelf, 1000.0, 0.0, 0.45 }, sr);
        tiltHi.c = BiquadCoeffs::compute({ true, FilterType::HighShelf, 1000.0, 0.0, 0.45 }, sr);
        tiltLoTarget = tiltLo.c;
        tiltHiTarget = tiltHi.c;
        balGainL = 1.0f;
        balGainR = 1.0f;
        smoothBalL = 1.0f;
        smoothBalR = 1.0f;
        roomTone = 1.0f;
        singleCenterSpeaker = false;
        smoothCrossfeed = 0.50f;
        crossfeedGeometryScale = 1.0f;
        smoothErScale = 1.0f;
        smoothAmbScale = 1.0f;
        colorSmoothing = false;
        hasAppliedPreset = false;
        hasTuned = false;
    }

    void setAirCrossover(double hz) {
        constexpr double kPi = 3.14159265358979323846;
        airCrossoverHz = std::clamp(hz, 3000.0, 15000.0);
        airLpAlpha = static_cast<float>(1.0 - std::exp((-2.0 * kPi * airCrossoverHz) / sampleRate));
        airLpL = 0.0f;
        airLpR = 0.0f;
    }

    void applyPreset(const RoomPreset& preset) {
        applyRoomAndSpeaker(preset, nullptr);
    }

    void applyRoomAndSpeaker(const RoomPreset& preset, const StudioSpeakerPreset* speaker,
                             const VenueAltMode* altMode = nullptr) {
        const bool isFirstPreset = !hasAppliedPreset;
        if (hasAppliedPreset) {
            envHp.reset();
            envLp.reset();
            for (auto& cf : colorFilters) cf.reset();
            mlHp1.reset();
            mlHp2.reset();
            std::fill(erBufL.begin(), erBufL.end(), 0.0f);
            std::fill(erBufR.begin(), erBufR.end(), 0.0f);
            for (auto& fb : fdnBufs) std::fill(fb.begin(), fb.end(), 0.0f);
            fdnLo.fill(0.0f);
            fdnLp.fill(0.0f);
            airLpL = 0.0f;
            airLpR = 0.0f;
            mdEnv = 0.0f;
            switchHoldL = lastOutL;
            switchHoldR = lastOutR;
            roomFade = 0.0f;
        }
        hasAppliedPreset = true;

        const bool useAlt = (!speaker && altMode != nullptr);
        const double loHz = speaker ? speaker->lowCutHz : (useAlt ? altMode->lowCutHz : preset.lowCutHz);
        const double hiHz = speaker ? speaker->highCutHz : (useAlt ? altMode->highCutHz : preset.highCutHz);

        envHp.c = BiquadCoeffs::compute({ true, FilterType::HighPass, loHz, 0.0, 0.71 }, sampleRate);
        envUseLp = hiHz < 19500.0;
        if (envUseLp)
            envLp.c = BiquadCoeffs::compute({ true, FilterType::LowPass, hiHz, 0.0, 0.71 }, sampleRate);

        size_t idx = 0;
        if (useAlt) {
            const size_t altCnt = std::min(altMode->colorCount, altMode->colorationBands.size());
            for (size_t i = 0; i < altCnt && idx < colorFilters.size(); ++i) {
                rawColorBands[idx] = altMode->colorationBands[i];
                colorTargets[idx] = BiquadCoeffs::compute(rawColorBands[idx], sampleRate, roomTone);
                colorFilters[idx].c = colorTargets[idx];
                ++idx;
            }
        } else {
            const size_t roomCnt = std::min(preset.colorCount, preset.colorationBands.size());
            for (size_t i = 0; i < roomCnt && idx < colorFilters.size(); ++i) {
                rawColorBands[idx] = preset.colorationBands[i];
                colorTargets[idx] = BiquadCoeffs::compute(rawColorBands[idx], sampleRate, roomTone);
                colorFilters[idx].c = colorTargets[idx];
                ++idx;
            }
            if (speaker) {
                const size_t spCnt = std::min(speaker->colorCount, speaker->colorationBands.size());
                for (size_t i = 0; i < spCnt && idx < colorFilters.size(); ++i) {
                    rawColorBands[idx] = speaker->colorationBands[i];
                    colorTargets[idx] = BiquadCoeffs::compute(rawColorBands[idx], sampleRate, roomTone);
                    colorFilters[idx].c = colorTargets[idx];
                    ++idx;
                }
            }
        }
        colorCount = idx;
        colorSmoothing = false;

        erGain = static_cast<float>(useAlt ? altMode->erGain : preset.erGain);
        lateGain = static_cast<float>(useAlt ? altMode->lateGain : preset.lateGain);
        for (size_t t = 0; t < 6; ++t)
            erDelaysSamp[t] = std::clamp(static_cast<int>(preset.erDelaysMs[t] * 0.001 * sampleRate), 8, erLen - 2);

        const double rt60Mid = std::clamp(useAlt ? altMode->rt60Sec : preset.rt60Sec, 0.05, 2.5);
        const double rt60Low = std::clamp(
            useAlt ? (altMode->lowRt60Sec > 0.0 ? altMode->lowRt60Sec : rt60Mid)
                   : (preset.lowRt60Sec > 0.0 ? preset.lowRt60Sec : rt60Mid),
            0.05, 2.5);
        for (size_t k = 0; k < 4; ++k) {
            fdnGainLow[k] = static_cast<float>(std::min(0.94, std::pow(10.0, (-3.0 * fdnDelaySecs[k]) / rt60Low)));
            fdnGainMid[k] = static_cast<float>(std::min(0.94, std::pow(10.0, (-3.0 * fdnDelaySecs[k]) / rt60Mid)));
        }
        constexpr double kPi = 3.14159265358979323846;
        const double dampHz = std::clamp(useAlt ? altMode->dampingHz : preset.dampingHz, 1200.0, 12000.0);
        fdnDamp = static_cast<float>(std::exp((-2.0 * kPi * dampHz) / sampleRate));

        const double totalMakeupDb = speaker
            ? (preset.makeupGainDb + speaker->makeupGainDb)
            : (useAlt ? altMode->makeupGainDb : preset.makeupGainDb);
        makeupLinear = static_cast<float>(std::pow(10.0, std::clamp(totalMakeupDb, -12.0, 12.0) / 20.0));
        if (isFirstPreset) smoothMakeup = makeupLinear;

        // Speaker-geometry crossfeed scaling (never alters user's crossfeed parameter)
        crossfeedGeometryScale = getGeometryScale(preset.id, speaker ? speaker->id : nullptr, useAlt);
        if (isFirstPreset) {
            smoothCrossfeed = std::min(1.0f, crossfeedAmount * crossfeedGeometryScale);
        }

        const double driveVal = speaker ? 0.0 : (useAlt ? altMode->microDriverDrive : preset.microDriverDrive);
        microDriverDrive = static_cast<float>(std::clamp(driveVal, 0.0, 1.0));
        mdPre = 1.0f + microDriverDrive * 1.8f;
        mdNorm = 1.0f / std::tanh(mdPre);
        speakerMonoOverride = speaker ? speaker->monoSum : false;
        const double mlTarget = speaker ? 0.0 : (useAlt ? altMode->monoLowHz : preset.monoLowHz);
        if (mlTarget >= 30.0) {
            monoLowHz = std::min(400.0, mlTarget);
            const double hpHz = std::min(500.0, monoLowHz * 1.25);
            constexpr double kButterQ = 0.7071067811865476;
            const auto hp = BiquadCoeffs::compute({ true, FilterType::HighPass, hpHz, 0.0, kButterQ }, sampleRate);
            mlHp1.c = hp;
            mlHp2.c = hp;
        } else {
            monoLowHz = 0.0;
        }
    }

    static float getGeometryScale(const char* roomId, const char* speakerId, bool useAlt) noexcept {
        if (!roomId) return 1.0f;
        const auto eq = [](const char* a, const char* b) noexcept {
            if (!a || !b) return false;
            while (*a && *b) { if (*a++ != *b++) return false; }
            return *a == *b;
        };
        if (eq(roomId, "home-earbuds") || eq(roomId, "over-ear-anc") || eq(roomId, "studio-closed-back")
            || eq(roomId, "phone-budget-mono") || eq(roomId, "cafe-ceiling")) {
            return 0.0f;
        }
        if (eq(roomId, "phone-flagship") || eq(roomId, "portable-laptop") || eq(roomId, "portable-bluetooth")) return 0.85f;
        if (eq(roomId, "home-tv-soundbar")) return useAlt ? 1.05f : 0.85f;
        if (eq(roomId, "venue-club-pa")) return useAlt ? 1.05f : 1.15f;
        if (eq(roomId, "outdoor-festival")) return 1.15f;
        if (speakerId) {
            if (eq(roomId, "studio-mastering") && eq(speakerId, "midfields")) return 1.15f;
            if (eq(speakerId, "flush-mains")) return 1.15f;
            if (eq(speakerId, "midfields")) return 1.05f;
            if (eq(speakerId, "mono-cube")) return 0.0f;
        }
        return 1.0f;
    }

    void setTuning(float erScale, float ambScale, float cfAmount, CrossfeedMode mode,
                   float airPres, float width, bool mono, bool roomEnabledFlag = true,
                   float speakerTrimDb = 0.0f, float tiltDb = 0.0f, float balanceDb = 0.0f,
                   float roomToneScale = 1.0f, bool singleCenter = false) {
        erUserScale = erScale;
        ambUserScale = ambScale;
        const bool firstTune = !hasTuned;
        if (firstTune) {
            smoothErScale = erUserScale;
            smoothAmbScale = ambUserScale;
            hasTuned = true;
        }
        crossfeedAmount = cfAmount;
        cfMode = mode;
        airPreservation = airPres;
        stereoWidth = width;
        monoSum = mono;
        roomActiveFlag = roomEnabledFlag;

        const float clampedTrim = std::clamp(speakerTrimDb, -3.0f, 3.0f);
        speakerTrimLinear = std::pow(10.0f, clampedTrim / 20.0f);

        const double clampedTilt = std::clamp(static_cast<double>(tiltDb), -3.0, 3.0);
        if (std::abs(clampedTilt - outputTiltDb) > 1e-4) {
            outputTiltDb = clampedTilt;
            if (std::abs(clampedTilt) < 0.01) {
                tiltLoTarget = BiquadCoeffs::compute({ true, FilterType::LowShelf, 1000.0, 0.0, 0.45 }, sampleRate);
                tiltHiTarget = BiquadCoeffs::compute({ true, FilterType::HighShelf, 1000.0, 0.0, 0.45 }, sampleRate);
            } else {
                tiltActive = true;
                const double g = clampedTilt * 1.8;
                tiltLoTarget = BiquadCoeffs::compute({ true, FilterType::LowShelf, 1000.0, -g, 0.45 }, sampleRate);
                tiltHiTarget = BiquadCoeffs::compute({ true, FilterType::HighShelf, 1000.0, g, 0.45 }, sampleRate);
            }
        }

        const float clampedBal = std::clamp(balanceDb, -2.0f, 2.0f);
        balGainL = std::pow(10.0f, -clampedBal / 40.0f);
        balGainR = std::pow(10.0f, clampedBal / 40.0f);

        singleCenterSpeaker = singleCenter;
        const float clampedTone = std::clamp(roomToneScale, 0.0f, 1.0f);
        if (std::abs(clampedTone - roomTone) > 1e-4f) {
            roomTone = clampedTone;
            for (size_t i = 0; i < colorCount; ++i) {
                colorTargets[i] = BiquadCoeffs::compute(rawColorBands[i], sampleRate, roomTone);
                if (firstTune) {
                    colorFilters[i].c = colorTargets[i];
                }
            }
            colorSmoothing = !firstTune && colorCount > 0;
        }
    }

    inline void splitAir(float inL, float inR, float& roomL, float& roomR, float& airBypassL, float& airBypassR) {
        // Strictly complementary 1-pole crossover: low + air === in identically (zero phase notch)
        airLpL = flushDenormal(airLpL + airLpAlpha * (inL - airLpL));
        airLpR = flushDenormal(airLpR + airLpAlpha * (inR - airLpR));
        const float loL = airLpL;
        const float loR = airLpR;
        const float hiL = inL - loL;
        const float hiR = inR - loR;
        const float keep = 1.0f - airPreservation * 0.85f;
        roomL = loL + hiL * keep;
        roomR = loR + hiR * keep;
        airBypassL = hiL * (airPreservation * 0.85f);
        airBypassR = hiR * (airPreservation * 0.85f);
    }

    inline void processRoomAndColor(float& L, float& R, float airBypassL, float airBypassR) {
        if (singleCenterSpeaker) {
            const float mIn = 0.5f * (L + R);
            L = mIn;
            R = mIn;
            const float mAir = 0.5f * (airBypassL + airBypassR);
            airBypassL = mAir;
            airBypassR = mAir;
        }
        // Environment bandwidth + coloration (skip 20 kHz LP to match AudioWorklet HF phase coherence)
        double dl = envHp.processL(L);
        double dr = envHp.processR(R);
        if (envUseLp) {
            dl = envLp.processL(dl);
            dr = envLp.processR(dr);
        }
        if (colorSmoothing) {
            const double ca = tiltCoeffAlpha;
            double maxDiff = 0.0;
            for (size_t i = 0; i < colorCount; ++i) {
                auto& c = colorFilters[i].c;
                const auto& t = colorTargets[i];
                const double d0 = t.b0 - c.b0, d1 = t.b1 - c.b1, d2 = t.b2 - c.b2;
                const double d3 = t.a1 - c.a1, d4 = t.a2 - c.a2;
                c.b0 += ca * d0; c.b1 += ca * d1; c.b2 += ca * d2; c.a1 += ca * d3; c.a2 += ca * d4;
                maxDiff = std::max({ maxDiff, std::abs(d0), std::abs(d1), std::abs(d2), std::abs(d3), std::abs(d4) });
            }
            if (maxDiff < 1e-6) {
                for (size_t i = 0; i < colorCount; ++i) colorFilters[i].c = colorTargets[i];
                colorSmoothing = false;
            }
        }
        for (size_t i = 0; i < colorCount; ++i) {
            dl = colorFilters[i].processL(dl);
            dr = colorFilters[i].processR(dr);
        }
        float binL = static_cast<float>(dl);
        float binR = static_cast<float>(dr);

        // Subtle micro-driver excursion compression + tanh saturation (consumer/portable ONLY; 0 on studios)
        if (microDriverDrive > 0.005f) {
            const float d = microDriverDrive;
            const float pk = std::max(std::abs(binL), std::abs(binR));
            if (pk > mdEnv) mdEnv = flushDenormal(mdAttack * mdEnv + (1.0f - mdAttack) * pk);
            else mdEnv = flushDenormal(mdRelease * mdEnv + (1.0f - mdRelease) * pk);
            const float thresh = 0.65f - d * 0.42f;
            const float ratio = 1.0f + d * 2.5f;
            float g = 1.0f;
            if (mdEnv > thresh && mdEnv > 1e-6f) {
                g = (thresh + (mdEnv - thresh) / ratio) / mdEnv;
            }
            const float cL = binL * g;
            const float cR = binR * g;
            const float wet = d * 0.65f;
            binL = cL * (1.0f - wet) + (std::tanh(cL * mdPre) * mdNorm) * wet;
            binR = cR * (1.0f - wet) + (std::tanh(cR * mdPre) * mdNorm) * wet;
        }

        // Smoothly ramped stereo width & mono check (prevents step pops on Mono Cube switch)
        const float targetWidth = (monoSum || speakerMonoOverride) ? 0.0f : stereoWidth;
        const float wDiff = targetWidth - smoothWidth;
        if (wDiff > widthStep) smoothWidth += widthStep;
        else if (wDiff < -widthStep) smoothWidth -= widthStep;
        else smoothWidth = targetWidth;
        const float mid = (binL + binR) * 0.5f;
        const float side = (binL - binR) * 0.5f * smoothWidth;
        binL = mid + side;
        binR = mid - side;

        // Early reflections (6 taps L/R)
        erBufL[static_cast<size_t>(erIdx)] = binL;
        erBufR[static_cast<size_t>(erIdx)] = binR;
        float erL = 0.0f, erR = 0.0f;
        for (size_t t = 0; t < 6; ++t) {
            const int d = erDelaysSamp[t];
            const float tapL = erBufL[static_cast<size_t>((erIdx + erLen - d) % erLen)];
            const float tapR = erBufR[static_cast<size_t>((erIdx + erLen - ((d + 37) % (erLen - 2))) % erLen)];
            const float w = (1.0f - static_cast<float>(t) * 0.12f) * 0.24f * (t % 2 == 0 ? 1.0f : -0.82f);
            erL += (t % 2 == 0 ? tapL : tapR) * w;
            erR += (t % 2 == 0 ? tapR : tapL) * w;
        }
        erIdx = (erIdx + 1) % erLen;

        // 2-Band Jot 4x4 Hadamard FDN Late Reverb (independent low <320 Hz & mid/high RT60)
        const float fdnIn = (binL + binR) * 0.5f + (erL - erR) * 0.2f;
        std::array<float, 4> a{};
        for (size_t k = 0; k < 4; ++k) {
            const float d = fdnBufs[k][static_cast<size_t>(fdnIdxs[k])];
            fdnLo[k] = flushDenormal(fdnLo[k] + fdnSplitAlpha * (d - fdnLo[k]));
            const float hi = d - fdnLo[k];
            fdnLp[k] = flushDenormal(hi * (1.0f - fdnDamp) + fdnLp[k] * fdnDamp);
            a[k] = fdnLo[k] * fdnGainLow[k] + fdnLp[k] * fdnGainMid[k];
        }
        const float h0 = (a[0] + a[1] + a[2] + a[3]) * 0.5f;
        const float h1 = (a[0] - a[1] + a[2] - a[3]) * 0.5f;
        const float h2 = (a[0] + a[1] - a[2] - a[3]) * 0.5f;
        const float h3 = (a[0] - a[1] - a[2] + a[3]) * 0.5f;
        fdnBufs[0][static_cast<size_t>(fdnIdxs[0])] = fdnIn + h0;
        fdnBufs[1][static_cast<size_t>(fdnIdxs[1])] = -fdnIn + h1;
        fdnBufs[2][static_cast<size_t>(fdnIdxs[2])] = fdnIn * 0.8f + h2;
        fdnBufs[3][static_cast<size_t>(fdnIdxs[3])] = -fdnIn * 0.8f + h3;
        for (size_t k = 0; k < 4; ++k)
            fdnIdxs[k] = (fdnIdxs[k] + 1) % static_cast<int>(fdnBufs[k].size());

        const float fdnL = (a[0] + a[2]) * 0.5f;
        const float fdnR = (a[1] + a[3]) * 0.5f;

        const float erDiff = erUserScale - smoothErScale;
        if (erDiff > paramStep) smoothErScale += paramStep;
        else if (erDiff < -paramStep) smoothErScale -= paramStep;
        else smoothErScale = erUserScale;
        const float ambDiff = ambUserScale - smoothAmbScale;
        if (ambDiff > paramStep) smoothAmbScale += paramStep;
        else if (ambDiff < -paramStep) smoothAmbScale -= paramStep;
        else smoothAmbScale = ambUserScale;
        float outL = binL + erL * (erGain * smoothErScale) + fdnL * (lateGain * smoothAmbScale) + airBypassL;
        float outR = binR + erR * (erGain * smoothErScale) + fdnR * (lateGain * smoothAmbScale) + airBypassR;

        // Enforce true post-room mono (Mono Cube / Budget Mono Phone / 1-SPK) or LR4 bass-mono (Club PA <140 Hz)
        if (monoSum || speakerMonoOverride || singleCenterSpeaker) {
            const float m = (outL + outR) * 0.5f;
            outL = m;
            outR = m;
        } else if (monoLowHz > 0.0) {
            const float mid = (outL + outR) * 0.5f;
            const float side = (outL - outR) * 0.5f;
            const float sideHp = mlHp2.processMono(mlHp1.processMono(side));
            outL = mid + sideHp;
            outR = mid - sideHp;
        }

        // Smooth 15 ms preset loudness-matched makeup gain & per-speaker level trim
        const float mkDiff = makeupLinear - smoothMakeup;
        if (mkDiff > paramStep) smoothMakeup += paramStep;
        else if (mkDiff < -paramStep) smoothMakeup -= paramStep;
        else smoothMakeup = makeupLinear;
        const float stDiff = speakerTrimLinear - smoothSpeakerTrim;
        if (stDiff > paramStep) smoothSpeakerTrim += paramStep;
        else if (stDiff < -paramStep) smoothSpeakerTrim -= paramStep;
        else smoothSpeakerTrim = speakerTrimLinear;
        const float totalRoomGain = smoothMakeup * smoothSpeakerTrim;
        outL *= totalRoomGain;
        outR *= totalRoomGain;

        // Smooth 20 ms clickless crossfade across speaker/room switches
        if (roomFade < 1.0f) {
            roomFade = std::min(1.0f, roomFade + roomFadeStep);
            const float f = roomFade;
            outL = outL * f + switchHoldL * (1.0f - f);
            outR = outR * f + switchHoldR * (1.0f - f);
            switchHoldL = flushDenormal(switchHoldL * 0.985f);
            switchHoldR = flushDenormal(switchHoldR * 0.985f);
        }
        lastOutL = std::isfinite(outL) ? flushDenormal(outL) : 0.0f;
        lastOutR = std::isfinite(outR) ? flushDenormal(outR) : 0.0f;
        L = lastOutL;
        R = lastOutR;
    }

    inline void processCrossfeed(float& L, float& R) noexcept {
        const float targetCf = singleCenterSpeaker
            ? 0.0f
            : roomActiveFlag
                ? std::min(1.0f, crossfeedAmount * crossfeedGeometryScale)
                : crossfeedAmount;
        const float cfDiff = targetCf - smoothCrossfeed;
        if (cfDiff > paramStep) smoothCrossfeed += paramStep;
        else if (cfDiff < -paramStep) smoothCrossfeed -= paramStep;
        else smoothCrossfeed = targetCf;
        const float effCf = smoothCrossfeed;

        if (cfMode == CrossfeedMode::MSContour && effCf > 0.01f) {
            const float amt = std::clamp(effCf, 0.0f, 1.0f);
            const float m = (L + R) * 0.5f;
            const float s = (L - R) * 0.5f;
            const float shapedM = msMidHigh.processMono(msMidDip.processMono(msMidLow.processMono(m)));
            const float shapedS = msSideTame.processMono(msSideBoost.processMono(msSideHp.processMono(s)));
            const float outM = m * (1.0f - amt) + shapedM * amt;
            const float outS = s * (1.0f - amt) + shapedS * amt;
            L = outM + outS;
            R = outM - outS;
        } else if (cfMode != CrossfeedMode::Off && effCf > 0.01f) {
            cfBufL[static_cast<size_t>(cfIdx)] = L;
            cfBufR[static_cast<size_t>(cfIdx)] = R;
            const int rIdx = (cfIdx + cfLen - cfTapSamp) % cfLen;
            const float tL = cfBufL[static_cast<size_t>(rIdx)];
            const float tR = cfBufR[static_cast<size_t>(rIdx)];
            cfIdx = (cfIdx + 1) % cfLen;
            const float amt = effCf * 0.56f;
            if (cfMode == CrossfeedMode::PhaseSafe) {
                const float lfL = static_cast<float>(cfLpf2.processL(cfLpf1.processL(tL)));
                const float lfR = static_cast<float>(cfLpf2.processR(cfLpf1.processR(tR)));
                L = L * (1.0f - amt * 0.38f) + lfR * amt;
                R = R * (1.0f - amt * 0.38f) + lfL * amt;
            } else {
                L = L * (1.0f - amt * 0.42f) + tR * amt;
                R = R * (1.0f - amt * 0.42f) + tL * amt;
            }
        }
        L = std::isfinite(L) ? flushDenormal(L) : 0.0f;
        R = std::isfinite(R) ? flushDenormal(R) : 0.0f;
    }

    inline void processBalance(float& L, float& R) noexcept {
        const float lDiff = balGainL - smoothBalL;
        if (lDiff > paramStep) smoothBalL += paramStep;
        else if (lDiff < -paramStep) smoothBalL -= paramStep;
        else smoothBalL = balGainL;
        const float rDiff = balGainR - smoothBalR;
        if (rDiff > paramStep) smoothBalR += paramStep;
        else if (rDiff < -paramStep) smoothBalR -= paramStep;
        else smoothBalR = balGainR;
        L = std::isfinite(L) ? flushDenormal(L * smoothBalL) : 0.0f;
        R = std::isfinite(R) ? flushDenormal(R * smoothBalR) : 0.0f;
    }

    double computeColorationPeakBoostDb() const noexcept {
        double maxDb = 0.0;
        constexpr int kPoints = 128;
        const double logMin = std::log10(20.0);
        const double logMax = std::log10(20000.0);
        for (int i = 0; i < kPoints; ++i) {
            const double f = std::pow(10.0, logMin + (double(i) / (kPoints - 1)) * (logMax - logMin));
            double sum = 0.0;
            for (size_t j = 0; j < colorCount; ++j)
                sum += colorTargets[j].magnitudeDb(f, sampleRate);
            maxDb = std::max(maxDb, sum);
        }
        return maxDb;
    }

    inline void processOutputTilt(float& L, float& R) noexcept {
        if (!tiltActive) return;
        const double ta = tiltCoeffAlpha;
        tiltLo.c.b0 += ta * (tiltLoTarget.b0 - tiltLo.c.b0);
        tiltLo.c.b1 += ta * (tiltLoTarget.b1 - tiltLo.c.b1);
        tiltLo.c.b2 += ta * (tiltLoTarget.b2 - tiltLo.c.b2);
        tiltLo.c.a1 += ta * (tiltLoTarget.a1 - tiltLo.c.a1);
        tiltLo.c.a2 += ta * (tiltLoTarget.a2 - tiltLo.c.a2);
        tiltHi.c.b0 += ta * (tiltHiTarget.b0 - tiltHi.c.b0);
        tiltHi.c.b1 += ta * (tiltHiTarget.b1 - tiltHi.c.b1);
        tiltHi.c.b2 += ta * (tiltHiTarget.b2 - tiltHi.c.b2);
        tiltHi.c.a1 += ta * (tiltHiTarget.a1 - tiltHi.c.a1);
        tiltHi.c.a2 += ta * (tiltHiTarget.a2 - tiltHi.c.a2);
        double dl = tiltHi.processL(tiltLo.processL(L));
        double dr = tiltHi.processR(tiltLo.processR(R));
        L = std::isfinite(dl) ? flushDenormal(static_cast<float>(dl)) : 0.0f;
        R = std::isfinite(dr) ? flushDenormal(static_cast<float>(dr)) : 0.0f;
    }

private:
    double sampleRate = 48000.0;
    double airCrossoverHz = 8000.0;
    StereoBiquad envHp, envLp, cfLpf1, cfLpf2;
    StereoBiquad msSideHp, msSideBoost, msSideTame, msMidLow, msMidDip, msMidHigh;
    bool envUseLp = false;
    float airLpAlpha = 0.65f, airLpL = 0.0f, airLpR = 0.0f;
    std::array<StereoBiquad, 8> colorFilters{};
    std::array<BiquadCoeffs, 8> colorTargets{};
    std::array<EQBand, 8> rawColorBands{};
    size_t colorCount = 0;
    bool colorSmoothing = false;
    float roomTone = 1.0f;
    bool singleCenterSpeaker = false;

    float microDriverDrive = 0.0f;
    float mdPre = 1.0f, mdNorm = 1.313035f;
    float mdEnv = 0.0f, mdAttack = 0.9f, mdRelease = 0.999f;
    double monoLowHz = 0.0;
    StereoBiquad mlHp1, mlHp2;
    bool speakerMonoOverride = false;

    std::vector<float> erBufL, erBufR, cfBufL, cfBufR;
    std::array<int, 6> erDelaysSamp{ 197, 302, 441, 610, 787, 1046 };
    int erLen = 4096, erIdx = 0;
    int cfLen = 128, cfIdx = 0, cfTapSamp = 13;
    float erGain = 0.24f, erUserScale = 1.0f, smoothErScale = 1.0f;

    std::array<std::vector<float>, 4> fdnBufs;
    std::array<double, 4> fdnDelaySecs{ 0.0297, 0.0371, 0.0413, 0.0479 };
    std::array<int, 4> fdnIdxs{};
    std::array<float, 4> fdnLo{};
    std::array<float, 4> fdnLp{};
    std::array<float, 4> fdnGainLow{ 0.65f, 0.65f, 0.65f, 0.65f };
    std::array<float, 4> fdnGainMid{ 0.65f, 0.65f, 0.65f, 0.65f };
    float fdnSplitAlpha = 0.041f, fdnDamp = 0.45f, lateGain = 0.08f, ambUserScale = 1.0f, smoothAmbScale = 1.0f;

    float crossfeedAmount = 0.50f;
    float smoothCrossfeed = 0.50f;
    float crossfeedGeometryScale = 1.0f;
    float makeupLinear = 1.0f;
    float smoothMakeup = 1.0f;
    float speakerTrimLinear = 1.0f;
    float smoothSpeakerTrim = 1.0f;
    double outputTiltDb = 0.0;
    double tiltCoeffAlpha = 0.004;
    bool tiltActive = false;
    StereoBiquad tiltLo, tiltHi;
    BiquadCoeffs tiltLoTarget, tiltHiTarget;
    float balGainL = 1.0f, balGainR = 1.0f;
    float smoothBalL = 1.0f, smoothBalR = 1.0f;
    float paramStep = 0.0014f;
    bool roomActiveFlag = true;
    CrossfeedMode cfMode = CrossfeedMode::PhaseSafe;
    float airPreservation = 0.72f;
    float stereoWidth = 1.0f;
    float smoothWidth = 1.0f;
    float widthStep = 0.0014f;
    bool monoSum = false;
    bool hasAppliedPreset = false;
    bool hasTuned = false;
    float roomFade = 1.0f;
    float roomFadeStep = 0.001f;
    float switchHoldL = 0.0f, switchHoldR = 0.0f;
    float lastOutL = 0.0f, lastOutR = 0.0f;
};

} // namespace truephones
