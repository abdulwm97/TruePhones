#pragma once
#include <array>
#include <cmath>
#include <algorithm>

namespace truephones {

enum class FilterType {
    Peaking,
    LowShelf,
    HighShelf,
    LowPass,
    HighPass,
    Notch,
    AllPass
};

struct EQBand {
    bool enabled = true;
    FilterType type = FilterType::Peaking;
    double freq = 1000.0;
    double gainDb = 0.0;
    double q = 1.0;
};

struct BiquadCoeffs {
    double b0 = 1.0, b1 = 0.0, b2 = 0.0;
    double a1 = 0.0, a2 = 0.0;

    static BiquadCoeffs compute(const EQBand& band, double sampleRate, double depthScale = 1.0, double detailDepth = 1.0) {
        BiquadCoeffs c;
        if (!band.enabled) return c;

        constexpr double kPi = 3.14159265358979323846;
        const double f = std::clamp(band.freq, 12.0, sampleRate * 0.48);
        const double q = std::clamp(band.q, 0.1, 20.0);
        const double effScale = (band.q >= 2.5 && band.freq >= 2000.0) ? (depthScale * detailDepth) : depthScale;
        const double g = std::clamp(band.gainDb * effScale, -24.0, 24.0);

        if (std::abs(g) < 1e-4 && (band.type == FilterType::Peaking || band.type == FilterType::LowShelf || band.type == FilterType::HighShelf))
            return c;

        const double w0 = 2.0 * kPi * f / sampleRate;
        const double cosW0 = std::cos(w0);
        const double sinW0 = std::sin(w0);
        const double alpha = sinW0 / (2.0 * q);
        const double A = std::pow(10.0, g / 40.0);

        double b0 = 1.0, b1 = 0.0, b2 = 0.0, a0 = 1.0, a1 = 0.0, a2 = 0.0;

        switch (band.type) {
            case FilterType::Peaking:
                b0 = 1.0 + alpha * A; b1 = -2.0 * cosW0; b2 = 1.0 - alpha * A;
                a0 = 1.0 + alpha / A; a1 = -2.0 * cosW0; a2 = 1.0 - alpha / A;
                break;
            case FilterType::LowShelf: {
                const double s = 2.0 * std::sqrt(A) * alpha;
                b0 = A * ((A + 1.0) - (A - 1.0) * cosW0 + s);
                b1 = 2.0 * A * ((A - 1.0) - (A + 1.0) * cosW0);
                b2 = A * ((A + 1.0) - (A - 1.0) * cosW0 - s);
                a0 = (A + 1.0) + (A - 1.0) * cosW0 + s;
                a1 = -2.0 * ((A - 1.0) + (A + 1.0) * cosW0);
                a2 = (A + 1.0) + (A - 1.0) * cosW0 - s;
                break;
            }
            case FilterType::HighShelf: {
                const double s = 2.0 * std::sqrt(A) * alpha;
                b0 = A * ((A + 1.0) + (A - 1.0) * cosW0 + s);
                b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cosW0);
                b2 = A * ((A + 1.0) + (A - 1.0) * cosW0 - s);
                a0 = (A + 1.0) - (A - 1.0) * cosW0 + s;
                a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cosW0);
                a2 = (A + 1.0) - (A - 1.0) * cosW0 - s;
                break;
            }
            case FilterType::LowPass:
                b0 = (1.0 - cosW0) * 0.5; b1 = 1.0 - cosW0; b2 = b0;
                a0 = 1.0 + alpha; a1 = -2.0 * cosW0; a2 = 1.0 - alpha;
                break;
            case FilterType::HighPass:
                b0 = (1.0 + cosW0) * 0.5; b1 = -(1.0 + cosW0); b2 = b0;
                a0 = 1.0 + alpha; a1 = -2.0 * cosW0; a2 = 1.0 - alpha;
                break;
            case FilterType::Notch:
                b0 = 1.0; b1 = -2.0 * cosW0; b2 = 1.0;
                a0 = 1.0 + alpha; a1 = -2.0 * cosW0; a2 = 1.0 - alpha;
                break;
            case FilterType::AllPass:
                b0 = 1.0 - alpha; b1 = -2.0 * cosW0; b2 = 1.0 + alpha;
                a0 = 1.0 + alpha; a1 = -2.0 * cosW0; a2 = 1.0 - alpha;
                break;
        }

        if (std::abs(a0) > 1e-9 && std::isfinite(a0)) {
            c.b0 = b0 / a0; c.b1 = b1 / a0; c.b2 = b2 / a0;
            c.a1 = a1 / a0; c.a2 = a2 / a0;
        }
        return c;
    }

    double magnitudeDb(double freqHz, double sampleRate) const {
        constexpr double kPi = 3.14159265358979323846;
        const double w = 2.0 * kPi * freqHz / sampleRate;
        const double c1 = std::cos(w), s1 = std::sin(w);
        const double c2 = std::cos(2.0 * w), s2 = std::sin(2.0 * w);
        const double nRe = b0 + b1 * c1 + b2 * c2;
        const double nIm = -(b1 * s1 + b2 * s2);
        const double dRe = 1.0 + a1 * c1 + a2 * c2;
        const double dIm = -(a1 * s1 + a2 * s2);
        const double dSq = dRe * dRe + dIm * dIm;
        if (dSq < 1e-18) return 0.0;
        const double hRe = (nRe * dRe + nIm * dIm) / dSq;
        const double hIm = (nIm * dRe - nRe * dIm) / dSq;
        return 20.0 * std::log10(std::max(1e-6, std::sqrt(hRe * hRe + hIm * hIm)));
    }
};

inline double flushDenormal(double v) noexcept {
    return std::abs(v) < 1e-25 ? 0.0 : v;
}

inline float flushDenormal(float v) noexcept {
    return std::abs(v) < 1e-25f ? 0.0f : v;
}

struct StereoBiquad {
    BiquadCoeffs c;
    double z1L = 0.0, z2L = 0.0;
    double z1R = 0.0, z2R = 0.0;

    void reset() { z1L = z2L = z1R = z2R = 0.0; }

    inline double processL(double x) {
        const double y = c.b0 * x + z1L;
        z1L = flushDenormal(c.b1 * x - c.a1 * y + z2L);
        z2L = flushDenormal(c.b2 * x - c.a2 * y);
        return std::isfinite(y) ? flushDenormal(y) : 0.0;
    }

    inline double processR(double x) {
        const double y = c.b0 * x + z1R;
        z1R = flushDenormal(c.b1 * x - c.a1 * y + z2R);
        z2R = flushDenormal(c.b2 * x - c.a2 * y);
        return std::isfinite(y) ? flushDenormal(y) : 0.0;
    }

    inline float processMono(float x) {
        return static_cast<float>(processL(static_cast<double>(x)));
    }
};

class BiquadChain {
public:
    static constexpr size_t kMaxBands = 24;

    void setSampleRate(double sr) { sampleRate = sr; reset(); }

    void reset() {
        for (auto& b : filters) b.reset();
    }

    void updateBands(const std::array<EQBand, kMaxBands>& newBands, size_t count, double depthScale = 1.0, double detailDepth = 1.0) {
        activeCount = std::min(count, kMaxBands);
        bands = newBands;
        for (size_t i = 0; i < activeCount; ++i)
            filters[i].c = BiquadCoeffs::compute(bands[i], sampleRate, depthScale, detailDepth);
    }

    inline void processStereo(float& left, float& right) {
        double l = left, r = right;
        for (size_t i = 0; i < activeCount; ++i) {
            l = filters[i].processL(l);
            r = filters[i].processR(r);
        }
        left = static_cast<float>(l);
        right = static_cast<float>(r);
    }

    double evaluateMagnitudeDb(double freqHz) const {
        double sum = 0.0;
        for (size_t i = 0; i < activeCount; ++i)
            sum += filters[i].c.magnitudeDb(freqHz, sampleRate);
        return sum;
    }

    double computePeakBoostDb() const {
        double maxDb = 0.0;
        constexpr int kPoints = 128;
        const double logMin = std::log10(20.0);
        const double logMax = std::log10(20000.0);
        for (int i = 0; i < kPoints; ++i) {
            const double f = std::pow(10.0, logMin + (double(i) / (kPoints - 1)) * (logMax - logMin));
            maxDb = std::max(maxDb, evaluateMagnitudeDb(f));
        }
        return maxDb;
    }

private:
    double sampleRate = 48000.0;
    size_t activeCount = 0;
    std::array<EQBand, kMaxBands> bands{};
    std::array<StereoBiquad, kMaxBands> filters{};
};

} // namespace truephones
