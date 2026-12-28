#include "PluginProcessor.h"
#include "PluginEditor.h"

TruePhonesAudioProcessor::TruePhonesAudioProcessor()
    : AudioProcessor(BusesProperties()
                         .withInput("Input", juce::AudioChannelSet::stereo(), true)
                         .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "TRUEPHONES_STATE", createParameters()) {
    selectBuiltinHeadphone(1); // Default to Sennheiser HD 600
}

juce::AudioProcessorValueTreeState::ParameterLayout TruePhonesAudioProcessor::createParameters() {
    std::vector<std::unique_ptr<juce::RangedAudioParameter>> p;

    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("correctionDepth", 1), "Correction Depth", 0.0f, 1.0f, 1.0f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("detailDepth", 1), "High-Q Detail Depth", 0.0f, 1.0f, 1.0f));
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("targetCurve", 1), "Target Curve",
        juce::StringArray { "Harman OE 2018", "SoundGuys", "Studio Flat", "Diffuse Field" }, 0));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("brirForceDiffuseField", 1), "Force Diffuse Field for BRIR", false));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("roomEnabled", 1), "Room Enabled", true));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("roomTone", 1), "Room Tone", 0.0f, 1.0f, 1.0f));
    p.push_back(std::make_unique<juce::AudioParameterInt>(
        juce::ParameterID("roomPreset", 1), "Environment", 0, 18, 0));
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("studioSpeaker", 1), "Studio Speaker Pair",
        juce::StringArray { "Nearfields", "White-Cone (NS)", "Midfields", "Flush Mains", "Mono Cube" }, 0));
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("venueMode", 1), "Venue Listening Mode",
        juce::StringArray { "Primary", "Alternate" }, 0));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("roomAmbience", 1), "Room Ambience", 0.0f, 1.5f, 0.85f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("earlyReflections", 1), "Early Reflections", 0.0f, 1.5f, 0.90f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("crossfeed", 1), "Crossfeed", 0.0f, 1.0f, 0.50f));
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("crossfeedMode", 1), "Crossfeed Mode",
        juce::StringArray { "Phase-Safe", "M/S Contour", "Natural", "Off" }, 0));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("airPreservation", 1), "HF Air Preservation", 0.0f, 1.0f, 0.72f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("stereoWidth", 1), "Stereo Width", 0.0f, 1.5f, 1.0f));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("monoSum", 1), "Mono Check", false));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("speakerTrimDb", 1), "Speaker Level Trim (dB)", -3.0f, 3.0f, 0.0f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("outputTiltDb", 1), "Global Output Tilt (dB/oct)", -3.0f, 3.0f, 0.0f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("balanceDb", 1), "Headphone L/R Balance (dB)", -2.0f, 2.0f, 0.0f));

    // Personalized HRTF geometry
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("headWidthCm", 1), "Head Width (cm)", 13.0f, 19.0f, 15.6f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("pinnaNotch1Hz", 1), "Pinna Notch 1 (Hz)", 6000.0f, 10000.0f, 7800.0f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("pinnaDepthDb", 1), "Pinna Depth (dB)", 0.0f, 12.0f, 7.5f));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("frontBackContrast", 1), "Front/Back Contrast", 0.0f, 1.0f, 0.65f));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("useCustomIR", 1), "Use Custom HRIR", false));

    // Multichannel
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("speakerLayout", 1), "Speaker Layout",
        juce::StringArray { "2.0", "5.1", "7.1", "7.1.4" }, 0));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("upmixStereo", 1), "Upmix Stereo", false));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("lfeGainDb", 1), "LFE Gain (dB)", -12.0f, 10.0f, 0.0f));

    // Protection & Bypass
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("autoHeadroom", 1), "Auto Headroom", true));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("limiterEnabled", 1), "Peak Limiter", true));
    p.push_back(std::make_unique<juce::AudioParameterFloat>(
        juce::ParameterID("limiterCeilingDb", 1), "Limiter Ceiling (dBTP)", -3.0f, -0.1f, -0.3f));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("loudnessMatchedBypass", 1), "Loudness-Matched Bypass", true));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("bypassed", 1), "Bypass", false));

    // Pro Monitor Controller
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("monitorMono", 1), "Monitor Mono", false));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("monitorSingleCenter", 1), "Single Center Speaker (1-SPK)", false));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("monitorSideOnly", 1), "Monitor Side Only", false));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("monitorDim", 1), "Monitor Dim (-20 dB)", false));
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("monitorSoloChannel", 1), "Monitor Channel Solo",
        juce::StringArray { "Off", "Left", "Right" }, 0));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("monitorSwapLR", 1), "Monitor Swap L/R", false));
    p.push_back(std::make_unique<juce::AudioParameterBool>(
        juce::ParameterID("monitorPolarityInvert", 1), "Monitor Polarity Invert", false));
    p.push_back(std::make_unique<juce::AudioParameterChoice>(
        juce::ParameterID("monitorBandSolo", 1), "Monitor Band Solo",
        juce::StringArray { "Off", "Low (<250 Hz)", "Mid (250 Hz-4 kHz)", "High (>4 kHz)" }, 0));

    return { p.begin(), p.end() };
}

void TruePhonesAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
    lastSampleRate = sampleRate;
    calChain.setSampleRate(sampleRate);
    room.prepare(sampleRate);
    mc.prepare(sampleRate);
    limiter.prepare(sampleRate);
    monitorController.prepare(sampleRate);

    // Report exact 2 ms lookahead limiter latency to DAW for accurate PDC
    setLatencySamples(limiter.getLatencySamples());

    const int scratchFrames = std::max(samplesPerBlock, 4096);
    juce::dsp::ProcessSpec spec;
    spec.sampleRate = sampleRate;
    spec.maximumBlockSize = static_cast<juce::uint32>(scratchFrames);
    spec.numChannels = 2;
    hrtf.prepareCustomIR(spec);

    // Pre-allocate scratch buffer once; processBlock never allocates or resizes
    wetScratch.setSize(2, scratchFrames, false, true, false);

    lastRoomIdx = -1;
    lastSpeakerIdx = -1;
    lastVenueModeIdx = -1;
    lastLayoutIdx = -1;
    lastTargetCurveIdx = -1;
    lastForceDfActive = false;
    lastRoomEnabled = true;
    lastRoomTone = -1.0f;
    lastDepth = -1.0f;
    lastDetailDepth = -1.0f;
    lastHeadWidth = -1.0;
    lastBandVersion = bandVersion.load(std::memory_order_acquire) - 1;
    syncDspFromParams();
}

void TruePhonesAudioProcessor::releaseResources() {
    calChain.reset();
    monitorController.reset();
}

bool TruePhonesAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    const auto out = layouts.getMainOutputChannelSet();
    if (out != juce::AudioChannelSet::stereo()) return false;

    const auto in = layouts.getMainInputChannelSet();
    return in == juce::AudioChannelSet::stereo()
        || in == juce::AudioChannelSet::create5point1()
        || in == juce::AudioChannelSet::create7point1()
        || in == juce::AudioChannelSet::create7point1point4();
}

void TruePhonesAudioProcessor::publishBands(const BandBank& nextBank) {
    const int cur = activeBankIdx.load(std::memory_order_relaxed);
    const int next = 1 - cur;
    bandBanks[static_cast<size_t>(next)] = nextBank;
    activeBankIdx.store(next, std::memory_order_release);
    bandVersion.fetch_add(1, std::memory_order_release);
}

void TruePhonesAudioProcessor::selectBuiltinHeadphone(int index) {
    const auto& list = truephones::getBuiltinHeadphones();
    if (index < 0 || index >= static_cast<int>(list.size())) return;
    const auto& hp = list[static_cast<size_t>(index)];

    currentProfileName = hp.name;
    BandBank next;
    next.count = std::min(hp.bands.size(), truephones::BiquadChain::kMaxBands);
    for (size_t i = 0; i < next.count; ++i) next.bands[i] = hp.bands[i];
    publishBands(next);
}

bool TruePhonesAudioProcessor::importAutoEQFile(const juce::File& file) {
    if (!file.existsAsFile()) return false;
    const auto parsed = truephones::AutoEQParser::parse(
        file.loadFileAsString().toStdString(),
        file.getFileNameWithoutExtension().toStdString());
    if (!parsed.ok) return false;

    currentProfileName = parsed.name;
    BandBank next;
    next.count = std::min(parsed.bands.size(), truephones::BiquadChain::kMaxBands);
    for (size_t i = 0; i < next.count; ++i) next.bands[i] = parsed.bands[i];
    publishBands(next);
    return true;
}

bool TruePhonesAudioProcessor::loadCustomHRIRFile(const juce::File& file) {
    if (!file.existsAsFile()) return false;
    hrtf.loadCustomWavIR(file);
    if (!hrtf.hasCustomIR()) return false;
    if (auto* param = apvts.getParameter("useCustomIR")) {
        param->beginChangeGesture();
        param->setValueNotifyingHost(1.0f);
        param->endChangeGesture();
    }
    return true;
}

void TruePhonesAudioProcessor::clearCustomHRIRFile() {
    hrtf.clearCustomIR();
    if (auto* param = apvts.getParameter("useCustomIR")) {
        param->beginChangeGesture();
        param->setValueNotifyingHost(0.0f);
        param->endChangeGesture();
    }
}

bool TruePhonesAudioProcessor::isCustomIRActive() const noexcept {
    return apvts.getRawParameterValue("useCustomIR")->load() > 0.5f && hrtf.hasCustomIR();
}

void TruePhonesAudioProcessor::setBand(size_t index, const truephones::EQBand& band) {
    if (index >= truephones::BiquadChain::kMaxBands) return;
    const int cur = activeBankIdx.load(std::memory_order_acquire);
    BandBank next = bandBanks[static_cast<size_t>(cur)];
    next.bands[index] = band;
    if (index >= next.count) next.count = index + 1;
    publishBands(next);
}

std::array<truephones::EQBand, truephones::BiquadChain::kMaxBands> TruePhonesAudioProcessor::getBands() const {
    const int cur = activeBankIdx.load(std::memory_order_acquire);
    return bandBanks[static_cast<size_t>(cur)].bands;
}

truephones::TargetCurveId TruePhonesAudioProcessor::resolveEffectiveTargetCurve() const noexcept {
    const bool useIR = isCustomIRActive();
    const bool forceDf = apvts.getRawParameterValue("brirForceDiffuseField")->load() > 0.5f;
    if (useIR && forceDf) return truephones::TargetCurveId::DiffuseField;
    const int idx = std::clamp(
        static_cast<int>(apvts.getRawParameterValue("targetCurve")->load()), 0, 3);
    return static_cast<truephones::TargetCurveId>(idx);
}

void TruePhonesAudioProcessor::buildEffectiveBands(
    const BandBank& base,
    truephones::TargetCurveId target,
    BandBank& out) const noexcept {
    out.count = std::min(base.count, truephones::BiquadChain::kMaxBands);
    for (size_t i = 0; i < out.count; ++i) out.bands[i] = base.bands[i];

    std::array<truephones::EQBand, 3> targetBands{};
    const size_t tCount = truephones::getTargetCurveTrimBands(target, targetBands);
    for (size_t i = 0; i < tCount && out.count < truephones::BiquadChain::kMaxBands; ++i) {
        out.bands[out.count++] = targetBands[i];
    }
}

double TruePhonesAudioProcessor::evaluateTotalEqDb(double freqHz) const {
    // Thread-safe read directly from the atomic active bank (never touches audio-thread calChain)
    const int cur = activeBankIdx.load(std::memory_order_acquire);
    const auto& bank = bandBanks[static_cast<size_t>(cur)];
    BandBank combined;
    buildEffectiveBands(bank, resolveEffectiveTargetCurve(), combined);
    const float depth = apvts.getRawParameterValue("correctionDepth")->load();
    const float detailDepth = apvts.getRawParameterValue("detailDepth")->load();
    double sumDb = 0.0;
    for (size_t i = 0; i < combined.count; ++i) {
        const auto c = truephones::BiquadCoeffs::compute(combined.bands[i], lastSampleRate, depth, detailDepth);
        sumDb += c.magnitudeDb(freqHz, lastSampleRate);
    }
    return sumDb;
}

void TruePhonesAudioProcessor::syncDspFromParams() noexcept {
    // Wait-free calibration band + target curve update (only recomputed when dirty)
    const uint32_t ver = bandVersion.load(std::memory_order_acquire);
    const float depth = apvts.getRawParameterValue("correctionDepth")->load();
    const float detailDepth = apvts.getRawParameterValue("detailDepth")->load();
    const bool autoHr = apvts.getRawParameterValue("autoHeadroom")->load() > 0.5f;
    const int targetIdx = std::clamp(
        static_cast<int>(apvts.getRawParameterValue("targetCurve")->load()), 0, 3);
    const bool forceDfActive =
        isCustomIRActive()
        && apvts.getRawParameterValue("brirForceDiffuseField")->load() > 0.5f;

    const bool calDirty = ver != lastBandVersion
        || std::abs(depth - lastDepth) > 1e-4f
        || std::abs(detailDepth - lastDetailDepth) > 1e-4f
        || targetIdx != lastTargetCurveIdx
        || forceDfActive != lastForceDfActive;

    if (calDirty) {
        const int cur = activeBankIdx.load(std::memory_order_acquire);
        const auto& bank = bandBanks[static_cast<size_t>(cur)];
        const auto effTarget = forceDfActive
            ? truephones::TargetCurveId::DiffuseField
            : static_cast<truephones::TargetCurveId>(targetIdx);
        BandBank combined;
        buildEffectiveBands(bank, effTarget, combined);
        calChain.updateBands(combined.bands, combined.count, depth, detailDepth);

        lastBandVersion = ver;
        lastDepth = depth;
        lastDetailDepth = detailDepth;
        lastTargetCurveIdx = targetIdx;
        lastForceDfActive = forceDfActive;
    }

    const int roomIdx = static_cast<int>(apvts.getRawParameterValue("roomPreset")->load());
    const int speakerIdx = std::clamp(
        static_cast<int>(apvts.getRawParameterValue("studioSpeaker")->load()), 0, 4);
    const int venueModeIdx = std::clamp(
        static_cast<int>(apvts.getRawParameterValue("venueMode")->load()), 0, 1);
    const bool roomOn = apvts.getRawParameterValue("roomEnabled")->load() > 0.5f;
    const float roomTone = apvts.getRawParameterValue("roomTone")->load();
    const bool roomDirty = roomIdx != lastRoomIdx || speakerIdx != lastSpeakerIdx || venueModeIdx != lastVenueModeIdx;
    const auto& rooms = truephones::getBuiltinRooms();
    const auto& studioSpeakers = truephones::getBuiltinStudioSpeakers();
    if (roomDirty && roomIdx >= 0 && roomIdx < static_cast<int>(rooms.size())) {
        const auto& preset = rooms[static_cast<size_t>(roomIdx)];
        const truephones::VenueAltMode* altMode =
            (preset.isConsumer && venueModeIdx == 1) ? truephones::getVenueAltMode(preset.id) : nullptr;
        room.applyRoomAndSpeaker(
            preset,
            preset.isConsumer ? nullptr : &studioSpeakers[static_cast<size_t>(speakerIdx)],
            altMode);
        lastRoomIdx = roomIdx;
        lastSpeakerIdx = speakerIdx;
        lastVenueModeIdx = venueModeIdx;
    }

    const int cfModeIdx = std::clamp(
        static_cast<int>(apvts.getRawParameterValue("crossfeedMode")->load()), 0, 3);
    room.setTuning(
        apvts.getRawParameterValue("earlyReflections")->load(),
        apvts.getRawParameterValue("roomAmbience")->load(),
        apvts.getRawParameterValue("crossfeed")->load(),
        static_cast<truephones::CrossfeedMode>(cfModeIdx),
        apvts.getRawParameterValue("airPreservation")->load(),
        apvts.getRawParameterValue("stereoWidth")->load(),
        apvts.getRawParameterValue("monoSum")->load() > 0.5f,
        roomOn,
        apvts.getRawParameterValue("speakerTrimDb")->load(),
        apvts.getRawParameterValue("outputTiltDb")->load(),
        apvts.getRawParameterValue("balanceDb")->load(),
        roomTone,
        apvts.getRawParameterValue("monitorSingleCenter")->load() > 0.5f);

    // Match JS headroom formula in src/dsp/loudness.ts (zero-allocation)
    if (calDirty || roomDirty || autoHr != lastAutoHr || roomOn != lastRoomEnabled
        || std::abs(roomTone - lastRoomTone) > 1e-4f) {
        const double calPeak = calChain.computePeakBoostDb();
        const double colPeak = roomOn ? room.computeColorationPeakBoostDb() : 0.0;
        const double totalBoost = calPeak + colPeak * 0.75 + ((calPeak > 0.1 || colPeak > 0.1) ? 0.5 : 0.0);
        const double hrDb = autoHr ? -std::min(18.0, std::round(totalBoost * 10.0) / 10.0) : 0.0;
        currentHeadroomLinear = static_cast<float>(std::pow(10.0, hrDb / 20.0));
        meterHeadroomDb.store(static_cast<float>(hrDb), std::memory_order_relaxed);
        lastAutoHr = autoHr;
        lastRoomEnabled = roomOn;
        lastRoomTone = roomTone;
    }

    const double headWidth = apvts.getRawParameterValue("headWidthCm")->load();
    const double pinnaHz = apvts.getRawParameterValue("pinnaNotch1Hz")->load();
    const double pinnaDepth = apvts.getRawParameterValue("pinnaDepthDb")->load();
    const double fbContrast = apvts.getRawParameterValue("frontBackContrast")->load();
    const int layoutIdx = static_cast<int>(apvts.getRawParameterValue("speakerLayout")->load());

    if (layoutIdx != lastLayoutIdx
        || std::abs(headWidth - lastHeadWidth) > 1e-3
        || std::abs(pinnaHz - lastPinnaHz) > 0.5
        || std::abs(pinnaDepth - lastPinnaDepth) > 1e-3
        || std::abs(fbContrast - lastFbContrast) > 1e-3) {
        truephones::HRTFConfig hcfg;
        hcfg.headWidthCm = headWidth;
        hcfg.pinnaNotch1Hz = pinnaHz;
        hcfg.pinnaDepthDb = pinnaDepth;
        hcfg.frontBackContrast = fbContrast;
        const auto layoutEnum = static_cast<truephones::SpeakerLayoutId>(std::clamp(layoutIdx, 0, 3));
        mc.configureLayout(layoutEnum, hcfg);

        lastLayoutIdx = layoutIdx;
        lastHeadWidth = headWidth;
        lastPinnaHz = pinnaHz;
        lastPinnaDepth = pinnaDepth;
        lastFbContrast = fbContrast;
    }
}

void TruePhonesAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer&) {
    juce::ScopedNoDenormals noDenormals;

    syncDspFromParams();

    const int totalSamples = buffer.getNumSamples();
    const int bufCh = buffer.getNumChannels();
    const int numInCh = std::min(getTotalNumInputChannels(), bufCh);
    const int scratchCap = wetScratch.getNumSamples();
    if (scratchCap <= 0 || totalSamples <= 0 || bufCh <= 0) return;

    const bool roomOn = apvts.getRawParameterValue("roomEnabled")->load() > 0.5f;
    const bool upmix = apvts.getRawParameterValue("upmixStereo")->load() > 0.5f;
    const float lfeGain = static_cast<float>(std::pow(10.0, apvts.getRawParameterValue("lfeGainDb")->load() / 20.0));
    const bool bypassed = apvts.getRawParameterValue("bypassed")->load() > 0.5f;
    const bool lufsMatch = apvts.getRawParameterValue("loudnessMatchedBypass")->load() > 0.5f;
    const bool limOn = apvts.getRawParameterValue("limiterEnabled")->load() > 0.5f;
    const float ceilingDb = apvts.getRawParameterValue("limiterCeilingDb")->load();
    const bool useIR = isCustomIRActive();

    truephones::MonitorController::Params monParams;
    monParams.mono = apvts.getRawParameterValue("monitorMono")->load() > 0.5f;
    monParams.sideOnly = apvts.getRawParameterValue("monitorSideOnly")->load() > 0.5f;
    monParams.dim = apvts.getRawParameterValue("monitorDim")->load() > 0.5f;
    monParams.soloChannel = static_cast<truephones::MonitorController::SoloChannel>(
        std::clamp(static_cast<int>(apvts.getRawParameterValue("monitorSoloChannel")->load()), 0, 2));
    monParams.swapLR = apvts.getRawParameterValue("monitorSwapLR")->load() > 0.5f;
    monParams.polarityInvert = apvts.getRawParameterValue("monitorPolarityInvert")->load() > 0.5f;
    monParams.bandSolo = static_cast<truephones::MonitorController::BandSolo>(
        std::clamp(static_cast<int>(apvts.getRawParameterValue("monitorBandSolo")->load()), 0, 3));

    std::array<float, 12> frameCh{};

    const bool singleCenter = apvts.getRawParameterValue("monitorSingleCenter")->load() > 0.5f;

    // Process in bounded sub-chunks so zero heap allocation can ever happen in processBlock
    int offset = 0;
    while (offset < totalSamples) {
        const int chunk = std::min(totalSamples - offset, scratchCap);

        for (int i = 0; i < chunk; ++i) {
            const int sIdx = offset + i;
            for (int ch = 0; ch < std::min(12, numInCh); ++ch)
                frameCh[static_cast<size_t>(ch)] = buffer.getSample(ch, sIdx) * currentHeadroomLinear;

            float wetL = frameCh[0];
            float wetR = numInCh >= 2 ? frameCh[1] : wetL;
            if (singleCenter) {
                const float mIn = 0.5f * (wetL + wetR);
                wetL = mIn;
                wetR = mIn;
            }

            if (roomOn) {
                float rL = 0.0f, rR = 0.0f, airL = 0.0f, airR = 0.0f;
                room.splitAir(wetL, wetR, rL, rR, airL, airR);
                if (lastLayoutIdx > 0) {
                    // Multichannel (5.1 / 7.1 / 7.1.4): full binaural HRTF speaker array
                    frameCh[0] = rL;
                    frameCh[1] = rR;
                    mc.processFrame(frameCh.data(), numInCh, upmix, lfeGain, wetL, wetR);
                } else {
                    // Clean direct stereo 2.0 path (no duplicate HRTF crossfeed or pinna coloration)
                    wetL = rL;
                    wetR = rR;
                }
                room.processRoomAndColor(wetL, wetR, airL, airR);
            }

            // Crossfeed stays active in both Virtual Room and EQ-Only modes (JS parity)
            room.processCrossfeed(wetL, wetR);

            wetScratch.setSample(0, i, wetL);
            wetScratch.setSample(1, i, wetR);
        }

        if (useIR) {
            juce::AudioBuffer<float> view(wetScratch.getArrayOfWritePointers(), 2, chunk);
            hrtf.processCustomIR(view);
        }

        for (int i = 0; i < chunk; ++i) {
            const int sIdx = offset + i;
            const float dryL = numInCh >= 1 ? buffer.getSample(0, sIdx) : 0.0f;
            const float dryR = numInCh >= 2 ? buffer.getSample(1, sIdx) : dryL;
            float wetL = wetScratch.getSample(0, i);
            float wetR = wetScratch.getSample(1, i);
            calChain.processStereo(wetL, wetR);
            room.processBalance(wetL, wetR);
            room.processOutputTilt(wetL, wetR);

            float outL = 0.0f, outR = 0.0f;
            limiter.processFrame(dryL, dryR, wetL, wetR, bypassed, lufsMatch, limOn, ceilingDb, outL, outR);
            monitorController.processFrame(outL, outR, monParams);
            buffer.setSample(0, sIdx, outL);
            if (bufCh > 1) buffer.setSample(1, sIdx, outR);
        }

        offset += chunk;
    }

    meterInLufs.store(limiter.getInLufs(), std::memory_order_relaxed);
    meterOutLufs.store(limiter.getOutLufs(), std::memory_order_relaxed);
    meterGrDb.store(limiter.consumeMaxGR(), std::memory_order_relaxed);
    const float pk = limiter.consumeOutPeak();
    meterPeakDb.store(pk > 1e-6f ? static_cast<float>(20.0 * std::log10(pk)) : -96.0f, std::memory_order_relaxed);
}

void TruePhonesAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    auto state = apvts.copyState();
    std::unique_ptr<juce::XmlElement> xml(state.createXml());
    copyXmlToBinary(*xml, destData);
}

void TruePhonesAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    std::unique_ptr<juce::XmlElement> xml(getXmlFromBinary(data, sizeInBytes));
    if (xml && xml->hasTagName(apvts.state.getType()))
        apvts.replaceState(juce::ValueTree::fromXml(*xml));
}

juce::AudioProcessorEditor* TruePhonesAudioProcessor::createEditor() {
    return new TruePhonesAudioProcessorEditor(*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new TruePhonesAudioProcessor();
}
