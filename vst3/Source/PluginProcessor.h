#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <atomic>
#include <array>
#include <cstdint>
#include "DSP/BiquadChain.h"
#include "DSP/AutoEQParser.h"
#include "DSP/PersonalizedHRTF.h"
#include "DSP/PhaseSafeRoomEngine.h"
#include "DSP/MultichannelBinaural.h"
#include "DSP/LoudnessLimiter.h"
#include "DSP/MonitorController.h"
#include "Presets/BuiltinData.h"

class TruePhonesAudioProcessor final : public juce::AudioProcessor {
public:
    struct BandBank {
        std::array<truephones::EQBand, truephones::BiquadChain::kMaxBands> bands{};
        size_t count = 0;
    };

    TruePhonesAudioProcessor();
    ~TruePhonesAudioProcessor() override = default;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 1.2; }

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    // Public helpers for editor
    juce::AudioProcessorValueTreeState apvts;
    void selectBuiltinHeadphone(int index);
    bool importAutoEQFile(const juce::File& file);
    bool loadCustomHRIRFile(const juce::File& file);
    void clearCustomHRIRFile();
    bool isCustomIRActive() const noexcept;
    bool hasCustomHRIRLoaded() const noexcept { return hrtf.hasCustomIR(); }
    void setBand(size_t index, const truephones::EQBand& band);
    std::array<truephones::EQBand, truephones::BiquadChain::kMaxBands> getBands() const;
    size_t getBandCount() const { return bandBanks[static_cast<size_t>(activeBankIdx.load(std::memory_order_acquire))].count; }
    double evaluateTotalEqDb(double freqHz) const;
    juce::String getCurrentProfileName() const { return currentProfileName; }

    // Lock-free telemetry for UI meters
    std::atomic<float> meterInLufs { -70.0f };
    std::atomic<float> meterOutLufs { -70.0f };
    std::atomic<float> meterPeakDb { -96.0f };
    std::atomic<float> meterGrDb { 0.0f };
    std::atomic<float> meterHeadroomDb { 0.0f };

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createParameters();
    void syncDspFromParams() noexcept;
    void publishBands(const BandBank& nextBank);
    truephones::TargetCurveId resolveEffectiveTargetCurve() const noexcept;
    void buildEffectiveBands(const BandBank& base, truephones::TargetCurveId target, BandBank& out) const noexcept;

    truephones::BiquadChain calChain;
    truephones::PersonalizedHRTF hrtf;
    truephones::PhaseSafeRoomEngine room;
    truephones::MultichannelBinaural mc;
    truephones::LoudnessLimiter limiter;
    truephones::MonitorController monitorController;

    // Wait-free double-buffered band snapshot (zero locks in processBlock)
    std::array<BandBank, 2> bandBanks{};
    std::atomic<int> activeBankIdx { 0 };
    std::atomic<uint32_t> bandVersion { 0 };
    uint32_t lastBandVersion = 0;

    juce::String currentProfileName { "Sennheiser HD 600" };
    int lastRoomIdx = -1;
    int lastSpeakerIdx = -1;
    int lastVenueModeIdx = -1;
    int lastLayoutIdx = -1;
    int lastTargetCurveIdx = -1;
    bool lastForceDfActive = false;
    float lastDepth = -1.0f;
    float lastDetailDepth = -1.0f;
    bool lastAutoHr = true;
    bool lastRoomEnabled = true;
    float lastRoomTone = -1.0f;
    double lastHeadWidth = -1.0;
    double lastPinnaHz = -1.0;
    double lastPinnaDepth = -1.0;
    double lastFbContrast = -1.0;
    double lastSampleRate = 48000.0;
    float currentHeadroomLinear = 1.0f;

    juce::AudioBuffer<float> wetScratch;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(TruePhonesAudioProcessor)
};
