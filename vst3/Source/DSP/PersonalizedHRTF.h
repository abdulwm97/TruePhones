#pragma once
#include "BiquadChain.h"
#include <juce_dsp/juce_dsp.h>
#include <vector>
#include <cmath>
#include <algorithm>
#include <atomic>

namespace truephones {

struct HRTFConfig {
    double headWidthCm = 15.6;
    double pinnaNotch1Hz = 7800.0;
    double pinnaNotch2Hz = 11800.0;
    double pinnaDepthDb = 7.5;
    double torsoBounce = 0.42;
    double frontBackContrast = 0.65;
    bool useCustomIR = false;
};

struct SpeakerHRTFParams {
    double leftDelayMs = 0.0;
    double rightDelayMs = 0.0;
    double leftGain = 0.85;
    double rightGain = 0.85;
    double leftShadowDb = 0.0;
    double rightShadowDb = 0.0;
    double shadowFreqHz = 2200.0;
    double pinnaNotch1FreqHz = 7800.0;
    double pinnaNotch1GainDb = -3.0;
    double pinnaNotch2FreqHz = 11800.0;
    double pinnaNotch2GainDb = -2.0;
    double frontBackPresenceDb = 0.0;
    double torsoDelayMs = 0.7;
    double torsoGain = 0.06;
};

class PersonalizedHRTF {
public:
    static constexpr double kSpeedOfSound = 343.0;
    static constexpr double kPi = 3.14159265358979323846;

    static SpeakerHRTFParams computeSpeaker(double azimuthDeg, double elevationDeg,
                                            double distanceMeters, const HRTFConfig& cfg) {
        SpeakerHRTFParams p;
        double az = std::fmod(azimuthDeg + 180.0, 360.0);
        if (az < 0.0) az += 360.0;
        az -= 180.0;

        const double el = std::clamp(elevationDeg, -45.0, 85.0);
        const double dist = std::clamp(distanceMeters, 0.5, 12.0);
        const double azRad = az * kPi / 180.0;
        const double elRad = el * kPi / 180.0;
        const double absAzRad = std::abs(azRad);

        const double latSin = std::clamp(std::sin(absAzRad) * std::cos(elRad), 0.0, 1.0);
        const double latAngle = std::asin(latSin);
        const double effAbsAz = (absAzRad > kPi * 0.5) ? (kPi - latAngle) : latAngle;

        const double radiusM = std::clamp(cfg.headWidthCm / 200.0, 0.055, 0.11);
        const double itdFactor = (effAbsAz <= kPi * 0.5)
            ? (std::sin(effAbsAz) + effAbsAz)
            : (std::sin(kPi - effAbsAz) + (kPi - effAbsAz));
        const double itdMs = (radiusM / kSpeedOfSound) * itdFactor * 1000.0 * std::cos(elRad * 0.75);

        const bool isRight = az > 0.0;
        p.leftDelayMs = isRight ? itdMs : 0.0;
        p.rightDelayMs = isRight ? 0.0 : itdMs;

        const double distAtten = std::clamp(2.0 / dist, 0.35, 1.4);
        const double latFactor = std::sin(absAzRad) * std::cos(elRad);
        const double ildDb = 4.2 * latFactor;
        p.leftGain = distAtten * std::pow(10.0, (isRight ? -ildDb : ildDb * 0.25) / 20.0);
        p.rightGain = distAtten * std::pow(10.0, (isRight ? ildDb * 0.25 : -ildDb) / 20.0);

        const double shadowDb = -9.5 * latFactor;
        p.leftShadowDb = isRight ? shadowDb : 1.0 * latFactor;
        p.rightShadowDb = isRight ? 1.0 * latFactor : shadowDb;
        p.shadowFreqHz = 1800.0 + (1.0 - latFactor) * 1400.0;

        const double frontness = std::cos(azRad) * std::cos(elRad);
        const double elShift = std::pow(2.0, (el / 90.0) * 0.42);
        const double fbShift = frontness < 0.0 ? 0.91 : 1.0;
        p.pinnaNotch1FreqHz = std::clamp(cfg.pinnaNotch1Hz * elShift * fbShift, 4500.0, 12000.0);
        p.pinnaNotch2FreqHz = std::clamp(cfg.pinnaNotch2Hz * (1.0 + (el / 90.0) * 0.22), 8000.0, 16500.0);

        const double rearBoost = frontness < 0.0 ? std::abs(frontness) * 0.55 * cfg.frontBackContrast : 0.0;
        const double elBoost = std::max(0.0, el / 60.0) * 0.4;
        p.pinnaNotch1GainDb = -cfg.pinnaDepthDb * (0.45 + rearBoost + elBoost);
        p.pinnaNotch2GainDb = -cfg.pinnaDepthDb * (0.3 + std::max(0.0, -el / 60.0) * 0.35 + (frontness > 0.0 ? 0.25 : 0.1));
        p.frontBackPresenceDb = frontness * 2.2 * cfg.frontBackContrast;

        p.torsoDelayMs = 0.65 + std::max(0.0, el / 90.0) * 0.75;
        p.torsoGain = cfg.torsoBounce * (0.14 + 0.12 * std::max(0.0, std::sin(elRad)));
        return p;
    }

    void prepareCustomIR(const juce::dsp::ProcessSpec& spec) {
        convolution.prepare(spec);
    }

    void loadCustomWavIR(const juce::File& wavFile) {
        if (!wavFile.existsAsFile()) return;
        convolution.loadImpulseResponse(
            wavFile,
            juce::dsp::Convolution::Stereo::yes,
            juce::dsp::Convolution::Trim::yes,
            0,
            juce::dsp::Convolution::Normalise::yes);
        hasLoadedIR.store(true, std::memory_order_release);
    }

    void processCustomIR(juce::AudioBuffer<float>& stereoBuffer) {
        if (!hasLoadedIR) return;
        juce::dsp::AudioBlock<float> block(stereoBuffer);
        juce::dsp::ProcessContextReplacing<float> ctx(block);
        convolution.process(ctx);
    }

    void clearCustomIR() noexcept { hasLoadedIR.store(false, std::memory_order_release); }

    bool hasCustomIR() const { return hasLoadedIR.load(std::memory_order_acquire); }

private:
    juce::dsp::Convolution convolution;
    std::atomic<bool> hasLoadedIR { false };
};

} // namespace truephones
