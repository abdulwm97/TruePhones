#pragma once
#include "BiquadChain.h"
#include <regex>
#include <sstream>
#include <vector>
#include <cctype>
#include <string>

namespace truephones {

struct ParsedAutoEQ {
    std::string name;
    double preampDb = 0.0;
    std::vector<EQBand> bands;
    bool ok = false;
};

class AutoEQParser {
public:
    static ParsedAutoEQ parse(const std::string& text, const std::string& fallbackName = "Imported EQ") {
        ParsedAutoEQ out;
        out.name = fallbackName;

        std::istringstream iss(text);
        std::string line;
        bool hasPreamp = false;

        std::regex preampRe(R"(^Preamp\s*:\s*([+-]?\d+(?:\.\d+)?)\s*dB)", std::regex::icase);
        std::regex filterRe(
            R"(^Filter(?:\s+\d+)?\s*:\s*(ON|OFF)\s+([A-Z]+)\s+Fc\s+([\d.]+)\s*Hz(?:\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB)?(?:\s+Q\s+([\d.]+))?)",
            std::regex::icase);

        while (std::getline(iss, line)) {
            if (line.empty() || line[0] == '#' || line[0] == '/') continue;

            std::smatch m;
            if (std::regex_search(line, m, preampRe)) {
                out.preampDb = std::stod(m[1].str());
                hasPreamp = true;
                continue;
            }
            if (std::regex_search(line, m, filterRe) && out.bands.size() < BiquadChain::kMaxBands) {
                EQBand b;
                b.enabled = (toUpper(m[1].str()) == "ON");
                b.type = mapType(toUpper(m[2].str()));
                b.freq = std::clamp(std::stod(m[3].str()), 20.0, 20000.0);
                b.gainDb = m[4].matched ? std::clamp(std::stod(m[4].str()), -18.0, 18.0) : 0.0;
                b.q = m[5].matched ? std::clamp(std::stod(m[5].str()), 0.1, 15.0)
                                   : ((b.type == FilterType::LowShelf || b.type == FilterType::HighShelf) ? 0.71 : 1.41);
                out.bands.push_back(b);
            }
        }

        if (!out.bands.empty()) {
            out.ok = true;
            if (!hasPreamp) {
                double maxPos = 0.0;
                for (const auto& b : out.bands)
                    if (b.enabled) maxPos = std::max(maxPos, b.gainDb);
                out.preampDb = -(maxPos + 0.5);
            }
        }
        return out;
    }

private:
    static std::string toUpper(std::string s) {
        for (auto& ch : s) ch = static_cast<char>(std::toupper(static_cast<unsigned char>(ch)));
        return s;
    }

    static FilterType mapType(const std::string& code) {
        if (code == "LS" || code == "LSC" || code == "LSQ" || code == "LOWSHELF") return FilterType::LowShelf;
        if (code == "HS" || code == "HSC" || code == "HSQ" || code == "HIGHSHELF") return FilterType::HighShelf;
        if (code == "LP" || code == "LPQ" || code == "LOWPASS") return FilterType::LowPass;
        if (code == "HP" || code == "HPQ" || code == "HIGHPASS") return FilterType::HighPass;
        if (code == "NO" || code == "NOTCH") return FilterType::Notch;
        if (code == "AP" || code == "ALLPASS") return FilterType::AllPass;
        return FilterType::Peaking;
    }
};

} // namespace truephones
