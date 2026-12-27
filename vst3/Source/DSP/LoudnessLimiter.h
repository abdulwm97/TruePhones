#pragma once
#include "BiquadChain.h"
#include <vector>
#include <cmath>
#include <algorithm>

namespace truephones {

class LoudnessLimiter {
public:
    void prepare(double sr) {
        sampleRate = sr;
        lookahead = std::max(1, static_cast<int>(sr * 0.002));
        bufL.assign(static_cast<size_t>(lookahead), 0.0f);
        bufR.assign(static_cast<size_t>(lookahead), 0.0f);
        idx = 0;
        gain = 1.0f;
        attack = static_cast<float>(std::exp(-1.0 / (sr * 0.001)));
        release = static_cast<float>(std::exp(-1.0 / (sr * 0.065)));
        rmsCoeff = 1.0 - std::exp(-1.0 / (sr * 0.25));
        bypassStep = static_cast<float>(1.0 / (sr * 0.012));
        drySqAvg = 1e-8;
        wetSqAvg = 1e-8;

        kPre.reset();
        kHp.reset();
        kWetPre.reset();
        kWetHp.reset();
        kPre.c = BiquadCoeffs::compute({ true, FilterType::HighShelf, 1681.0, 4.0, 0.71 }, sr);
        kHp.c = BiquadCoeffs::compute({ true, FilterType::HighPass, 38.0, 0.0, 0.5 }, sr);
        kWetPre.c = kPre.c;
        kWetHp.c = kHp.c;
    }

    inline void processFrame(float dryL, float dryR, float wetL, float wetR,
                             bool bypassed, bool loudnessMatched,
                             bool limiterEnabled, float ceilingDb,
                             float& outL, float& outR) {
        // Track K-weighted dry & wet energy using completely independent filter states
        const double kdL = kHp.processL(kPre.processL(dryL));
        const double kdR = kHp.processR(kPre.processR(dryR));
        drySqAvg = flushDenormal(drySqAvg + rmsCoeff * ((kdL * kdL + kdR * kdR) * 0.5 - drySqAvg));

        const double kwL = kWetHp.processL(kWetPre.processL(wetL));
        const double kwR = kWetHp.processR(kWetPre.processR(wetR));
        wetSqAvg = flushDenormal(wetSqAvg + rmsCoeff * ((kwL * kwL + kwR * kwR) * 0.5 - wetSqAvg));

        float matchGain = 1.0f;
        if (loudnessMatched && drySqAvg > 1e-6 && wetSqAvg > 1e-6) {
            matchGain = static_cast<float>(std::clamp(std::sqrt(wetSqAvg / drySqAvg), 0.25, 4.0));
        }

        const float targetByp = bypassed ? 1.0f : 0.0f;
        if (bypassMix < targetByp) bypassMix = std::min(1.0f, bypassMix + bypassStep);
        else if (bypassMix > targetByp) bypassMix = std::max(0.0f, bypassMix - bypassStep);

        float mL = wetL * (1.0f - bypassMix) + (dryL * matchGain) * bypassMix;
        float mR = wetR * (1.0f - bypassMix) + (dryR * matchGain) * bypassMix;

        // Always pass through the 2 ms lookahead ring buffer so DAW latency (PDC) stays constant
        // whether the limiter is engaged or bypassed.
        const float delL = bufL[static_cast<size_t>(idx)];
        const float delR = bufR[static_cast<size_t>(idx)];
        bufL[static_cast<size_t>(idx)] = mL;
        bufR[static_cast<size_t>(idx)] = mR;
        idx = (idx + 1) % lookahead;

        if (limiterEnabled) {
            if (std::abs(ceilingDb - lastCeilingDb) > 1e-4f) {
                lastCeilingDb = ceilingDb;
                cachedCeilingLinear = static_cast<float>(std::pow(10.0, std::min(-0.05f, ceilingDb) / 20.0f));
            }
            const float ceiling = cachedCeilingLinear;
            const float pk = std::max(std::abs(mL), std::abs(mR));
            const float tgt = pk > ceiling ? ceiling / pk : 1.0f;
            if (tgt < gain) gain = flushDenormal(attack * gain + (1.0f - attack) * tgt);
            else gain = flushDenormal(release * gain + (1.0f - release) * tgt);

            mL = std::clamp(delL * gain, -ceiling, ceiling);
            mR = std::clamp(delR * gain, -ceiling, ceiling);
            lastGrDb = std::max(lastGrDb, static_cast<float>(-20.0 * std::log10(std::max(1e-6f, gain))));
        } else {
            gain = 1.0f;
            mL = delL;
            mR = delR;
        }

        outL = std::isfinite(mL) ? flushDenormal(mL) : 0.0f;
        outR = std::isfinite(mR) ? flushDenormal(mR) : 0.0f;
        lastOutPeak = std::max(lastOutPeak, std::max(std::abs(outL), std::abs(outR)));
    }

    int getLatencySamples() const { return lookahead; }
    float consumeMaxGR() { const float v = lastGrDb; lastGrDb = 0.0f; return v; }
    float consumeOutPeak() { const float v = lastOutPeak; lastOutPeak = 0.0f; return v; }
    float getInLufs() const { return static_cast<float>(std::max(-70.0, -0.691 + 10.0 * std::log10(std::max(1e-8, drySqAvg)))); }
    float getOutLufs() const { return static_cast<float>(std::max(-70.0, -0.691 + 10.0 * std::log10(std::max(1e-8, wetSqAvg)))); }

private:
    double sampleRate = 48000.0;
    int lookahead = 96, idx = 0;
    std::vector<float> bufL, bufR;
    float gain = 1.0f, attack = 0.9f, release = 0.999f;
    double rmsCoeff = 0.001, drySqAvg = 1e-8, wetSqAvg = 1e-8;
    float bypassMix = 0.0f, bypassStep = 0.001f;
    float lastGrDb = 0.0f, lastOutPeak = 0.0f;
    float lastCeilingDb = 99.0f, cachedCeilingLinear = 0.96605088f;
    StereoBiquad kPre, kHp, kWetPre, kWetHp;
};

} // namespace truephones
