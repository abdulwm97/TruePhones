#pragma once
#include "../DSP/PhaseSafeRoomEngine.h"
#include "../DSP/BiquadChain.h"
#include <array>
#include <cstring>
#include <vector>

namespace truephones {

// 5 Decoupled Studio Speaker Pairs (pair with any of the 5 Studio Rooms)
inline const std::array<StudioSpeakerPreset, 5>& getBuiltinStudioSpeakers() {
    static const std::array<StudioSpeakerPreset, 5> kSpeakers {{
        { "nearfields", "Nearfields", 38.0, 20000.0, 1.0, false, 0.0,
          {{ { true, FilterType::Peaking, 140.0, 0.3, 1.4 },
             { true, FilterType::Peaking, 2800.0, 0.2, 1.8 } }}, 2 },
        { "white-cone", "White-Cone (NS)", 85.0, 17500.0, 0.96, false, 0.80,
          {{ { true, FilterType::Peaking, 1800.0, 1.6, 1.3 },
             { true, FilterType::Peaking, 3200.0, 0.8, 1.6 },
             { true, FilterType::HighShelf, 10000.0, -1.0, 0.71 } }}, 3 },
        { "midfields", "Midfields", 32.0, 19500.0, 1.05, false, -0.20,
          {{ { true, FilterType::LowShelf, 95.0, 0.6, 0.71 },
             { true, FilterType::Peaking, 380.0, -0.3, 2.0 },
             { true, FilterType::Peaking, 1800.0, 0.4, 1.5 } }}, 3 },
        { "flush-mains", "Flush Mains", 24.0, 19500.0, 1.10, false, -0.25,
          {{ { true, FilterType::LowShelf, 58.0, 1.8, 0.65 },
             { true, FilterType::Peaking, 210.0, -0.5, 1.6 },
             { true, FilterType::HighShelf, 10000.0, -0.4, 0.7 } }}, 3 },
        { "mono-cube", "Mono Cube", 110.0, 9200.0, 0.0, true, 4.20,
          {{ { true, FilterType::Peaking, 1200.0, 1.6, 1.1 },
             { true, FilterType::Peaking, 2500.0, 1.0, 1.4 },
             { true, FilterType::LowShelf, 220.0, -2.4, 0.71 },
             { true, FilterType::HighShelf, 6800.0, -2.6, 0.71 } }}, 4 }
    }};
    return kSpeakers;
}

// 19 Categorized Environments: 5 Studios, 3 Cars, 6 Phones & Portable, 5 Club & Home
// Calibrated with 2-band Jot FDN RT60 (rt60Sec / lowRt60Sec) and ±0.25 dB loudness-matched makeupGainDb
inline const std::array<RoomPreset, 19>& getBuiltinRooms() {
    static const std::array<RoomPreset, 19> kRooms {{
        // Studios (microDriverDrive = 0.0)
        { "studio-british", "British Console Room", false, 34.0, 20000.0, 0.28, 0.30, 0.28, 0.10, 5800.0, 0.50, 0.72, 1.0, false, 0.0, 0.0, 0.85,
          { 4.7, 7.2, 10.6, 14.8, 19.3, 24.7 },
          {{ { true, FilterType::Peaking, 240.0, 0.8, 1.1 },
             { true, FilterType::HighShelf, 11000.0, -0.6, 0.71 } }}, 2 },
        { "studio-la-pop", "LA Pop / Hip-Hop Room", false, 24.0, 20000.0, 0.32, 0.34, 0.30, 0.11, 6800.0, 0.50, 0.68, 1.05, false, 0.0, 0.0, 0.75,
          { 6.1, 9.5, 13.7, 18.2, 23.8, 30.1 },
          {{ { true, FilterType::LowShelf, 55.0, 1.2, 0.65 },
             { true, FilterType::HighShelf, 10000.0, 0.5, 0.71 } }}, 2 },
        { "studio-mastering", "Ultra-Linear Mastering", false, 22.0, 20000.0, 0.21, 0.21, 0.14, 0.05, 8500.0, 0.33, 0.85, 1.0, false, 0.0, 0.0, 0.90,
          { 5.2, 7.9, 11.6, 15.4, 19.8, 24.9 },
          {{ { true, FilterType::Peaking, 60.0, 0.1, 1.2 } }}, 1 },
        { "studio-home", "Home Project Studio", false, 40.0, 19500.0, 0.32, 0.42, 0.34, 0.14, 5400.0, 0.65, 0.60, 0.94, false, 0.0, 0.0, 0.80,
          { 2.9, 4.8, 7.9, 11.4, 15.8, 21.2 },
          {{ { true, FilterType::Peaking, 115.0, 1.5, 3.0 },
             { true, FilterType::Peaking, 175.0, -1.3, 3.0 },
             { true, FilterType::Peaking, 300.0, 0.8, 2.6 } }}, 3 },

        // Cars (3)
        { "car-luxury", "Luxury Sedan", true, 38.0, 16800.0, 0.16, 0.22, 0.40, 0.08, 4800.0, 0.65, 0.35, 0.88, false, 0.15, 0.0, 1.25,
          { 1.9, 3.1, 4.7, 6.2, 8.9, 11.4 },
          {{ { true, FilterType::Peaking, 62.0, 3.4, 1.1 }, { true, FilterType::Peaking, 480.0, -1.4, 1.4 },
             { true, FilterType::Peaking, 4200.0, 1.8, 1.5 }, { true, FilterType::HighShelf, 11500.0, -1.2, 0.7 } }}, 4 },
        { "car-hatchback", "Compact Hatchback", true, 58.0, 12800.0, 0.19, 0.26, 0.46, 0.10, 3900.0, 0.79, 0.22, 0.78, false, 0.32, 0.0, 1.45,
          { 1.6, 2.7, 4.1, 5.8, 7.9, 10.6 },
          {{ { true, FilterType::Peaking, 108.0, 5.4, 1.5 }, { true, FilterType::Peaking, 320.0, -2.0, 1.3 },
             { true, FilterType::Peaking, 1450.0, 2.1, 1.6 }, { true, FilterType::HighShelf, 6800.0, -4.2, 0.7 } }}, 4 },
        { "car-suv-sub", "SUV w/ Trunk Sub", true, 30.0, 15200.0, 0.24, 0.34, 0.42, 0.11, 4500.0, 0.65, 0.28, 0.85, false, 0.22, 0.0, 1.00,
          { 2.2, 3.6, 5.4, 7.6, 10.3, 13.8 },
          {{ { true, FilterType::Peaking, 54.0, 6.8, 1.15 }, { true, FilterType::Peaking, 195.0, -1.6, 1.4 },
             { true, FilterType::Peaking, 3400.0, 1.5, 1.4 }, { true, FilterType::HighShelf, 9800.0, -2.4, 0.7 } }}, 4 },

        // Phones & Portable (4)
        { "phone-flagship", "Flagship Stereo Phone", true, 250.0, 12000.0, 0.24, 0.26, 0.26, 0.08, 4800.0, 0.79, 0.20, 0.42, false, 0.45, 0.0, 1.95,
          { 2.6, 4.4, 7.1, 10.2, 13.8, 17.6 },
          {{ { true, FilterType::LowShelf, 420.0, -3.8, 0.71 }, { true, FilterType::Peaking, 1350.0, 2.8, 1.2 },
             { true, FilterType::Peaking, 3600.0, 2.2, 1.7 } }}, 3 },
        { "phone-budget-mono", "Budget Mono Phone", true, 350.0, 9200.0, 0.28, 0.28, 0.28, 0.09, 4000.0, 0.95, 0.14, 0.0, true, 0.72, 0.0, -0.70,
          { 2.8, 4.9, 7.6, 11.2, 14.9, 18.8 },
          {{ { true, FilterType::LowShelf, 560.0, -6.2, 0.71 }, { true, FilterType::Peaking, 2000.0, 5.4, 1.4 },
             { true, FilterType::Peaking, 3400.0, 2.8, 2.0 }, { true, FilterType::HighShelf, 6500.0, -3.2, 0.7 } }}, 4 },
        { "portable-laptop", "Laptop Speakers", true, 185.0, 14000.0, 0.30, 0.34, 0.32, 0.09, 5000.0, 0.65, 0.25, 0.62, false, 0.42, 0.0, 1.45,
          { 1.5, 3.2, 5.8, 9.1, 13.4, 18.0 },
          {{ { true, FilterType::LowShelf, 280.0, -4.0, 0.71 }, { true, FilterType::Peaking, 510.0, 4.2, 2.1 },
             { true, FilterType::Peaking, 2400.0, 2.0, 1.6 } }}, 3 },
        { "portable-bluetooth", "Bluetooth Speaker", true, 78.0, 14800.0, 0.34, 0.38, 0.30, 0.11, 4600.0, 0.79, 0.22, 0.48, false, 0.62, 0.0, -0.15,
          { 3.3, 5.6, 8.9, 12.6, 17.1, 22.8 },
          {{ { true, FilterType::Peaking, 100.0, 5.2, 1.35 }, { true, FilterType::Peaking, 440.0, -2.4, 1.4 },
             { true, FilterType::Peaking, 3200.0, 2.2, 1.5 }, { true, FilterType::HighShelf, 9000.0, -1.8, 0.7 } }}, 4 },

        // Club & Home (3)
        { "venue-club-pa", "Nightclub PA", true, 32.0, 16500.0, 1.0, 1.15, 0.44, 0.24, 4400.0, 0.65, 0.24, 0.90, false, 0.20, 140.0, 0.60,
          { 9.4, 15.2, 23.6, 34.8, 46.2, 61.5 },
          {{ { true, FilterType::Peaking, 64.0, 6.2, 0.85 }, { true, FilterType::Peaking, 280.0, -2.0, 1.3 },
             { true, FilterType::Peaking, 2800.0, 2.8, 1.25 }, { true, FilterType::HighShelf, 10500.0, -2.0, 0.71 } }}, 4 },
        { "home-tv-soundbar", "TV / Soundbar", true, 105.0, 14500.0, 0.55, 0.65, 0.38, 0.17, 4900.0, 0.65, 0.28, 0.72, false, 0.28, 0.0, 1.85,
          { 6.4, 10.8, 16.2, 23.5, 31.4, 41.0 },
          {{ { true, FilterType::Peaking, 145.0, 2.4, 1.4 }, { true, FilterType::Peaking, 680.0, -3.1, 1.1 },
             { true, FilterType::Peaking, 3200.0, 2.6, 1.5 }, { true, FilterType::HighShelf, 9500.0, -2.2, 0.7 } }}, 4 },
        { "home-earbuds", "Consumer Earbuds", true, 24.0, 18800.0, 0.08, 0.08, 0.0, 0.0, 8500.0, 0.0, 0.78, 1.0, false, 0.35, 0.0, -1.80,
          { 1.1, 1.8, 2.7, 3.8, 5.1, 6.6 },
          {{ { true, FilterType::LowShelf, 100.0, 4.4, 0.71 }, { true, FilterType::Peaking, 900.0, -2.2, 0.9 },
             { true, FilterType::HighShelf, 7200.0, 3.8, 0.71 } }}, 3 },

        // 5 New Environments (19 total)
        { "classic-large-studio", "Classic Large-Room Studio", false, 30.0, 20000.0, 0.38, 0.42, 0.28, 0.13, 6200.0, 0.50, 0.70, 1.04, false, 0.0, 0.0, 0.80,
          { 7.5, 11.4, 16.2, 22.1, 28.9, 36.4 },
          {{ { true, FilterType::Peaking, 180.0, 0.7, 1.1 },
             { true, FilterType::HighShelf, 11500.0, -0.3, 0.71 } }}, 2 },
        { "over-ear-anc", "Over-Ear ANC Headphones", true, 20.0, 18500.0, 0.05, 0.05, 0.0, 0.0, 8500.0, 0.0, 0.78, 1.0, false, 0.18, 0.0, 0.15,
          { 1.1, 1.8, 2.7, 3.8, 5.1, 6.6 },
          {{ { true, FilterType::LowShelf, 90.0, 5.0, 0.71 },
             { true, FilterType::Peaking, 200.0, 1.5, 1.2 },
             { true, FilterType::Peaking, 3000.0, -2.5, 1.1 },
             { true, FilterType::HighShelf, 9500.0, -1.5, 0.71 } }}, 4 },
        { "studio-closed-back", "Classic Studio Closed-Backs", true, 20.0, 20000.0, 0.05, 0.05, 0.0, 0.0, 8500.0, 0.0, 0.85, 1.0, false, 0.04, 0.0, -0.45,
          { 1.1, 1.8, 2.7, 3.8, 5.1, 6.6 },
          {{ { true, FilterType::LowShelf, 70.0, 2.5, 0.71 },
             { true, FilterType::Peaking, 400.0, -1.0, 1.2 },
             { true, FilterType::Peaking, 8400.0, 3.0, 2.2 } }}, 3 },
        { "outdoor-festival", "Outdoor Festival Mainstage", true, 26.0, 12000.0, 0.22, 0.35, 0.01, 0.11, 3200.0, 0.50, 0.04, 1.06, false, 0.21, 140.0, 1.90,
          { 28.0, 44.0, 62.0, 78.0, 94.0, 110.0 },
          {{ { true, FilterType::Peaking, 43.0, 7.1, 2.0 },
             { true, FilterType::Peaking, 250.0, -3.6, 0.95 },
             { true, FilterType::Peaking, 2800.0, 0.4, 1.4 },
             { true, FilterType::HighShelf, 7000.0, -5.5, 0.71 } }}, 4 },
        { "cafe-ceiling", "Cafe / Retail Ceiling Speakers", true, 140.0, 11500.0, 0.65, 0.70, 0.38, 0.20, 4200.0, 0.0, 0.18, 0.0, true, 0.34, 0.0, 3.30,
          { 7.8, 13.4, 21.0, 30.2, 41.5, 54.0 },
          {{ { true, FilterType::LowShelf, 240.0, -2.8, 0.71 },
             { true, FilterType::Peaking, 2100.0, 2.5, 1.1 },
             { true, FilterType::HighShelf, 6800.0, -4.5, 0.71 } }}, 3 }
    }};
    return kRooms;
}

// Alternate real-time DSP listening modes for dual-mode venues (Nightclub PA, TV/Soundbar)
inline const VenueAltMode* getVenueAltMode(const char* roomId) {
    static const VenueAltMode kDjBooth {
        "dj-booth", "DJ Booth", 42.0, 17500.0, 0.45, 0.52, 0.30, 0.12, 5600.0, 0.96, 0.16, 110.0, 0.60,
        {{ { true, FilterType::Peaking, 62.0, 2.4, 1.1 },
           { true, FilterType::Peaking, 180.0, -2.8, 1.4 },
           { true, FilterType::Peaking, 2200.0, 2.6, 1.3 },
           { true, FilterType::Peaking, 4800.0, 1.2, 1.5 } }}, 4
    };
    static const VenueAltMode kHiFiBookshelves {
        "hifi-bookshelves", "Hi-Fi Bookshelves", 38.0, 18500.0, 0.48, 0.56, 0.34, 0.15, 6200.0, 1.08, 0.12, 0.0, 0.45,
        {{ { true, FilterType::Peaking, 68.0, 3.2, 0.9 },
           { true, FilterType::Peaking, 115.0, 1.4, 1.2 },
           { true, FilterType::Peaking, 520.0, -0.8, 1.1 },
           { true, FilterType::HighShelf, 10500.0, -0.6, 0.7 } }}, 4
    };
    if (!roomId) return nullptr;
    if (std::strcmp(roomId, "venue-club-pa") == 0) return &kDjBooth;
    if (std::strcmp(roomId, "home-tv-soundbar") == 0) return &kHiFiBookshelves;
    return nullptr;
}

struct BuiltinHeadphone {
    const char* name;
    std::vector<EQBand> bands;
};

// Genuine measured AutoEQ / Oratory1990 profiles (MIT license)
inline const std::vector<BuiltinHeadphone>& getBuiltinHeadphones() {
    static const std::vector<BuiltinHeadphone> kPhones = {
        { "Flat / Bypass EQ", {} },
        { "Sennheiser HD 600 (Oratory1990)", {
            { true, FilterType::LowShelf, 105.0, 6.5, 0.70 },
            { true, FilterType::Peaking, 125.0, -2.7, 0.55 },
            { true, FilterType::Peaking, 8445.0, 3.3, 1.61 },
            { true, FilterType::Peaking, 522.0, 0.7, 1.02 },
            { true, FilterType::Peaking, 1298.0, -1.2, 2.14 },
            { true, FilterType::HighShelf, 10000.0, -3.1, 0.70 },
            { true, FilterType::Peaking, 3158.0, -1.8, 3.67 },
            { true, FilterType::Peaking, 2166.0, 0.9, 3.32 },
            { true, FilterType::Peaking, 6639.0, 2.2, 5.82 },
            { true, FilterType::Peaking, 5433.0, -1.2, 5.70 } } }
    };
    return kPhones;
}

} // namespace truephones
