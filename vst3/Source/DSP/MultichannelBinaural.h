#pragma once
#include "PersonalizedHRTF.h"
#include "BiquadChain.h"
#include <array>
#include <vector>
#include <cmath>
#include <algorithm>

namespace truephones {

enum class SpeakerLayoutId { Stereo20, Surround51, Surround71, Spatial714 };

struct SpeakerSpec {
    const char* label;
    int channelIndex;
    double azimuthDeg;
    double elevationDeg;
    double distanceMeters;
    bool isLfe;
};

class MultichannelBinaural {
public:
    static constexpr size_t kMaxSpeakers = 12;

    void prepare(double sr) {
        sampleRate = sr;
        const int maxDelay = std::max(128, static_cast<int>(sr * 0.008));
        for (auto& s : states) {
            s.delayBuf.assign(static_cast<size_t>(maxDelay), 0.0f);
            s.delayIdx = 0;
            s.shadowL.reset();
            s.shadowR.reset();
            s.pinna1.reset();
            s.pinna2.reset();
            s.fbTilt.reset();
        }
        lfe1.c = BiquadCoeffs::compute({ true, FilterType::LowPass, 120.0, 0.0, 0.71 }, sr);
        lfe2.c = BiquadCoeffs::compute({ true, FilterType::LowPass, 120.0, 0.0, 0.71 }, sr);
        upmixLen = std::max(128, static_cast<int>(sr * 0.03));
        upmixDelayL = std::clamp(static_cast<int>(sr * 0.011), 1, upmixLen - 1);
        upmixDelayR = std::clamp(static_cast<int>(sr * 0.017), 1, upmixLen - 1);
        upmixBufL.assign(static_cast<size_t>(upmixLen), 0.0f);
        upmixBufR.assign(static_cast<size_t>(upmixLen), 0.0f);
        upmixIdx = 0;
        configureLayout(layoutId, hrtfConfig);
    }

    void configureLayout(SpeakerLayoutId id, const HRTFConfig& cfg) {
        layoutId = id;
        hrtfConfig = cfg;

        static constexpr std::array<SpeakerSpec, 12> kAll714 {{
            { "L",   0,  -30.0,   0.0, 2.4, false },
            { "R",   1,   30.0,   0.0, 2.4, false },
            { "C",   2,    0.0,   0.0, 2.4, false },
            { "LFE", 3,    0.0, -10.0, 2.4, true  },
            { "Ls",  4,  -90.0,   0.0, 2.4, false },
            { "Rs",  5,   90.0,   0.0, 2.4, false },
            { "Lrs", 6, -145.0,   0.0, 2.4, false },
            { "Rrs", 7,  145.0,   0.0, 2.4, false },
            { "Ltf", 8,  -45.0,  40.0, 2.6, false },
            { "Rtf", 9,   45.0,  40.0, 2.6, false },
            { "Ltr", 10, -135.0, 40.0, 2.6, false },
            { "Rtr", 11,  135.0, 40.0, 2.6, false }
        }};

        switch (id) {
            case SpeakerLayoutId::Stereo20:   activeSpeakers = 2;  break;
            case SpeakerLayoutId::Surround51: activeSpeakers = 6;  break;
            case SpeakerLayoutId::Surround71: activeSpeakers = 8;  break;
            case SpeakerLayoutId::Spatial714: activeSpeakers = 12; break;
        }

        for (size_t i = 0; i < activeSpeakers; ++i) {
            auto spec = kAll714[i];
            if (id == SpeakerLayoutId::Stereo20) spec.distanceMeters = 1.8;
            if (id == SpeakerLayoutId::Surround51 && (i == 4 || i == 5)) spec.azimuthDeg = (i == 4 ? -110.0 : 110.0);

            auto& st = states[i];
            st.channelIndex = spec.channelIndex;
            st.isLfe = spec.isLfe;
            const auto p = PersonalizedHRTF::computeSpeaker(spec.azimuthDeg, spec.elevationDeg, spec.distanceMeters, cfg);
            st.leftGain = static_cast<float>(p.leftGain);
            st.rightGain = static_cast<float>(p.rightGain);
            st.leftDelaySamp = static_cast<float>(p.leftDelayMs * 0.001 * sampleRate);
            st.rightDelaySamp = static_cast<float>(p.rightDelayMs * 0.001 * sampleRate);
            st.torsoDelaySamp = std::clamp(static_cast<int>(p.torsoDelayMs * 0.001 * sampleRate), 4, static_cast<int>(st.delayBuf.size()) - 2);
            st.torsoGain = static_cast<float>(p.torsoGain);
            st.shadowL.c = BiquadCoeffs::compute({ true, FilterType::HighShelf, p.shadowFreqHz, p.leftShadowDb, 0.71 }, sampleRate);
            st.shadowR.c = BiquadCoeffs::compute({ true, FilterType::HighShelf, p.shadowFreqHz, p.rightShadowDb, 0.71 }, sampleRate);
            st.pinna1.c = BiquadCoeffs::compute({ true, FilterType::Peaking, p.pinnaNotch1FreqHz, p.pinnaNotch1GainDb, 3.8 }, sampleRate);
            st.pinna2.c = BiquadCoeffs::compute({ true, FilterType::Peaking, p.pinnaNotch2FreqHz, p.pinnaNotch2GainDb, 4.2 }, sampleRate);
            st.fbTilt.c = BiquadCoeffs::compute({ true, FilterType::Peaking, 3200.0, p.frontBackPresenceDb, 1.4 }, sampleRate);
        }
    }

    inline void processFrame(const float* inChannels, int numInChannels, bool upmixStereo,
                             float lfeGainLinear, float& outL, float& outR) {
        const float rawL = numInChannels >= 1 ? inChannels[0] : 0.0f;
        const float rawR = numInChannels >= 2 ? inChannels[1] : rawL;

        upmixBufL[static_cast<size_t>(upmixIdx)] = rawL;
        upmixBufR[static_cast<size_t>(upmixIdx)] = rawR;
        const float dSurL = upmixBufL[static_cast<size_t>((upmixIdx + upmixLen - upmixDelayL) % upmixLen)];
        const float dSurR = upmixBufR[static_cast<size_t>((upmixIdx + upmixLen - upmixDelayR) % upmixLen)];
        upmixIdx = (upmixIdx + 1) % upmixLen;

        const bool isNativeMC = numInChannels > 2;
        float binL = 0.0f, binR = 0.0f;
        int normWeight = 0;

        for (size_t s = 0; s < activeSpeakers; ++s) {
            auto& st = states[s];
            float ch = 0.0f;
            if (isNativeMC && st.channelIndex < numInChannels) {
                ch = inChannels[st.channelIndex];
            } else if (activeSpeakers == 2) {
                ch = (s == 0) ? rawL : rawR;
            } else if (upmixStereo) {
                if (s == 0) ch = rawL * 0.78f;
                else if (s == 1) ch = rawR * 0.78f;
                else if (st.isLfe) ch = (rawL + rawR) * 0.35f;
                else if (st.channelIndex == 2) ch = (rawL + rawR) * 0.28f;
                else if (st.channelIndex == 4 || st.channelIndex == 6) ch = (dSurL - dSurR * 0.5f) * 0.32f;
                else if (st.channelIndex == 5 || st.channelIndex == 7) ch = (dSurR - dSurL * 0.5f) * 0.32f;
                else ch = (dSurL + dSurR) * 0.14f * (s % 2 == 0 ? 1.0f : -0.6f);
            } else {
                if (s == 0) ch = rawL;
                else if (s == 1) ch = rawR;
            }

            if (st.isLfe) {
                const float lfe = lfe2.processMono(lfe1.processMono(ch)) * lfeGainLinear * 0.707f;
                binL += lfe;
                binR += lfe;
                continue;
            }

            normWeight++;
            // Series pinna/front-back shaping -> ITD delay line (eliminates metallic comb filtering)
            const float shaped = st.fbTilt.processMono(st.pinna2.processMono(st.pinna1.processMono(ch)));
            auto& db = st.delayBuf;
            const int len = static_cast<int>(db.size());
            db[static_cast<size_t>(st.delayIdx)] = shaped;
            const float delL = readFrac(db, st.delayIdx, st.leftDelaySamp);
            const float delR = readFrac(db, st.delayIdx, st.rightDelaySamp);
            const float torso = db[static_cast<size_t>((st.delayIdx + len - st.torsoDelaySamp) % len)] * st.torsoGain;
            st.delayIdx = (st.delayIdx + 1) % len;

            binL += st.shadowL.processMono((delL + torso) * st.leftGain);
            binR += st.shadowR.processMono((delR + torso) * st.rightGain);
        }

        const float norm = normWeight > 2 ? 1.0f / std::sqrt(static_cast<float>(normWeight) * 0.42f) : 0.88f;
        outL = binL * norm;
        outR = binR * norm;
    }

private:
    struct SpeakerState {
        int channelIndex = 0;
        bool isLfe = false;
        float leftGain = 0.8f, rightGain = 0.8f;
        float leftDelaySamp = 0.0f, rightDelaySamp = 0.0f;
        int torsoDelaySamp = 32;
        float torsoGain = 0.05f;
        StereoBiquad shadowL, shadowR, pinna1, pinna2, fbTilt;
        std::vector<float> delayBuf;
        int delayIdx = 0;
    };

    static inline float readFrac(const std::vector<float>& buf, int writeIdx, float delaySamp) {
        const int len = static_cast<int>(buf.size());
        float r = static_cast<float>(writeIdx) - delaySamp;
        while (r < 0.0f) r += static_cast<float>(len);
        const int i0 = static_cast<int>(r) % len;
        const int i1 = (i0 + 1) % len;
        const float frac = r - std::floor(r);
        return buf[static_cast<size_t>(i0)] * (1.0f - frac) + buf[static_cast<size_t>(i1)] * frac;
    }

    double sampleRate = 48000.0;
    SpeakerLayoutId layoutId = SpeakerLayoutId::Stereo20;
    HRTFConfig hrtfConfig{};
    size_t activeSpeakers = 2;
    std::array<SpeakerState, kMaxSpeakers> states{};
    StereoBiquad lfe1, lfe2;
    std::vector<float> upmixBufL, upmixBufR;
    int upmixLen = 1024, upmixIdx = 0;
    int upmixDelayL = 528, upmixDelayR = 816;
};

} // namespace truephones
