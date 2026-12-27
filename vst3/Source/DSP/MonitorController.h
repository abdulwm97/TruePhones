#pragma once
#include "BiquadChain.h"
#include <algorithm>
#include <cmath>

namespace truephones {

class MonitorController {
public:
    enum class SoloChannel : int {
        None = 0,
        Left = 1,
        Right = 2
    };

    enum class BandSolo : int {
        Off = 0,
        Low = 1,
        Mid = 2,
        High = 3
    };

    struct Params {
        bool mono = false;
        bool sideOnly = false;
        bool dim = false;
        SoloChannel soloChannel = SoloChannel::None;
        bool swapLR = false;
        bool polarityInvert = false;
        BandSolo bandSolo = BandSolo::Off;
    };

    void prepare(double sr) noexcept {
        sampleRate = sr > 1000.0 ? sr : 48000.0;
        rampStep = static_cast<float>(1.0 / (sampleRate * 0.008)); // 8 ms clickless transition

        constexpr double kButterQ = 0.7071067811865476;
        const auto lp250 = BiquadCoeffs::compute({ true, FilterType::LowPass, 250.0, 0.0, kButterQ }, sampleRate);
        const auto hp250 = BiquadCoeffs::compute({ true, FilterType::HighPass, 250.0, 0.0, kButterQ }, sampleRate);
        const auto lp4k  = BiquadCoeffs::compute({ true, FilterType::LowPass, 4000.0, 0.0, kButterQ }, sampleRate);
        const auto hp4k  = BiquadCoeffs::compute({ true, FilterType::HighPass, 4000.0, 0.0, kButterQ }, sampleRate);

        lp250a.c = lp250; lp250b.c = lp250;
        hp250a.c = hp250; hp250b.c = hp250;
        lp4ka.c  = lp4k;  lp4kb.c  = lp4k;
        hp4ka.c  = hp4k;  hp4kb.c  = hp4k;

        reset();
    }

    void reset() noexcept {
        lp250a.reset(); lp250b.reset();
        hp250a.reset(); hp250b.reset();
        lp4ka.reset();  lp4kb.reset();
        hp4ka.reset();  hp4kb.reset();
        mLL = 1.0f; mLR = 0.0f; mRL = 0.0f; mRR = 1.0f;
        bFull = 1.0f; bLow = 0.0f; bMid = 0.0f; bHigh = 0.0f;
        dimGain = 1.0f;
    }

    inline void processFrame(float& left, float& right, const Params& p) noexcept {
        float tLL = 1.0f, tLR = 0.0f, tRL = 0.0f, tRR = 1.0f;
        if (p.sideOnly) {
            tLL = 0.5f; tLR = -0.5f; tRL = 0.5f; tRR = -0.5f;
        } else if (p.mono) {
            tLL = 0.5f; tLR = 0.5f; tRL = 0.5f; tRR = 0.5f;
        } else if (p.soloChannel == SoloChannel::Left) {
            tLL = 1.0f; tLR = 0.0f; tRL = 0.0f; tRR = 0.0f;
        } else if (p.soloChannel == SoloChannel::Right) {
            tLL = 0.0f; tLR = 0.0f; tRL = 0.0f; tRR = 1.0f;
        }

        if (p.swapLR) {
            std::swap(tLL, tLR);
            std::swap(tRL, tRR);
        }
        if (p.polarityInvert) {
            tLL = -tLL; tLR = -tLR; tRL = -tRL; tRR = -tRR;
        }

        stepToward(mLL, tLL, rampStep);
        stepToward(mLR, tLR, rampStep);
        stepToward(mRL, tRL, rampStep);
        stepToward(mRR, tRR, rampStep);

        const float matL = mLL * left + mLR * right;
        const float matR = mRL * left + mRR * right;

        // Always clock LR4 crossover states so band-solo toggles never click or thump
        const double lowL = lp250b.processL(lp250a.processL(matL));
        const double lowR = lp250b.processR(lp250a.processR(matR));
        const double hp250L = hp250b.processL(hp250a.processL(matL));
        const double hp250R = hp250b.processR(hp250a.processR(matR));
        const double midL = lp4kb.processL(lp4ka.processL(hp250L));
        const double midR = lp4kb.processR(lp4ka.processR(hp250R));
        const double highL = hp4kb.processL(hp4ka.processL(matL));
        const double highR = hp4kb.processR(hp4ka.processR(matR));

        stepToward(bFull, p.bandSolo == BandSolo::Off  ? 1.0f : 0.0f, rampStep);
        stepToward(bLow,  p.bandSolo == BandSolo::Low  ? 1.0f : 0.0f, rampStep);
        stepToward(bMid,  p.bandSolo == BandSolo::Mid  ? 1.0f : 0.0f, rampStep);
        stepToward(bHigh, p.bandSolo == BandSolo::High ? 1.0f : 0.0f, rampStep);

        float outL = matL * bFull + static_cast<float>(lowL) * bLow + static_cast<float>(midL) * bMid + static_cast<float>(highL) * bHigh;
        float outR = matR * bFull + static_cast<float>(lowR) * bLow + static_cast<float>(midR) * bMid + static_cast<float>(highR) * bHigh;

        const float tDim = p.dim ? 0.1f : 1.0f; // -20 dB
        stepToward(dimGain, tDim, rampStep);
        outL *= dimGain;
        outR *= dimGain;

        left  = std::isfinite(outL) ? flushDenormal(outL) : 0.0f;
        right = std::isfinite(outR) ? flushDenormal(outR) : 0.0f;
    }

private:
    static inline void stepToward(float& cur, float target, float step) noexcept {
        const float d = target - cur;
        if (d > step) cur += step;
        else if (d < -step) cur -= step;
        else cur = target;
    }

    double sampleRate = 48000.0;
    float rampStep = 0.0026f;

    float mLL = 1.0f, mLR = 0.0f, mRL = 0.0f, mRR = 1.0f;
    float bFull = 1.0f, bLow = 0.0f, bMid = 0.0f, bHigh = 0.0f;
    float dimGain = 1.0f;

    StereoBiquad lp250a, lp250b;
    StereoBiquad hp250a, hp250b;
    StereoBiquad lp4ka, lp4kb;
    StereoBiquad hp4ka, hp4kb;
};

} // namespace truephones
