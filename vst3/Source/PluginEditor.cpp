#include "PluginEditor.h"

void EQCurveComponent::paint(juce::Graphics& g) {
    const auto bounds = getLocalBounds().toFloat();
    g.setColour(juce::Colour(0xff0b0f16));
    g.fillRoundedRectangle(bounds, 8.0f);
    g.setColour(juce::Colour(0xff253247));
    g.drawRoundedRectangle(bounds, 8.0f, 1.0f);

    const auto plot = bounds.reduced(34.0f, 18.0f);
    g.setColour(juce::Colour(0xff33445f));
    g.drawHorizontalLine(static_cast<int>(plot.getCentreY()), plot.getX(), plot.getRight());

    juce::Path curve;
    const double logMin = std::log10(20.0);
    const double logMax = std::log10(20000.0);
    constexpr int kPts = 140;
    for (int i = 0; i < kPts; ++i) {
        const double t = static_cast<double>(i) / (kPts - 1);
        const double f = std::pow(10.0, logMin + t * (logMax - logMin));
        const double db = std::clamp(processor.evaluateTotalEqDb(f), -18.0, 18.0);
        const float x = plot.getX() + static_cast<float>(t) * plot.getWidth();
        const float y = plot.getY() + static_cast<float>((18.0 - db) / 36.0) * plot.getHeight();
        if (i == 0) curve.startNewSubPath(x, y);
        else curve.lineTo(x, y);
    }

    g.setColour(juce::Colour(0xff22d3ee));
    g.strokePath(curve, juce::PathStrokeType(2.2f));
    g.setColour(juce::Colours::lightgrey);
    g.setFont(juce::FontOptions(12.0f));
    g.drawText(processor.getCurrentProfileName() + " (" + juce::String(processor.getBandCount()) + " bands)",
               plot.toNearestInt().removeFromTop(18), juce::Justification::left);
}

TruePhonesAudioProcessorEditor::TruePhonesAudioProcessorEditor(TruePhonesAudioProcessor& p)
    : AudioProcessorEditor(&p), audioProcessor(p), curveView(p) {
    setSize(860, 560);

    addAndMakeVisible(curveView);

    const auto& hps = truephones::getBuiltinHeadphones();
    for (int i = 0; i < static_cast<int>(hps.size()); ++i)
        headphoneBox.addItem(hps[static_cast<size_t>(i)].name, i + 1);
    headphoneBox.setSelectedId(2, juce::dontSendNotification);
    headphoneBox.onChange = [this] {
        audioProcessor.selectBuiltinHeadphone(headphoneBox.getSelectedId() - 1);
        curveView.repaint();
    };
    addAndMakeVisible(headphoneBox);

    const auto& rooms = truephones::getBuiltinRooms();
    for (int i = 0; i < static_cast<int>(rooms.size()); ++i)
        roomBox.addItem(rooms[static_cast<size_t>(i)].name, i + 1);
    addAndMakeVisible(roomBox);
    roomAtt = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        audioProcessor.apvts, "roomPreset", roomBox);

    layoutBox.addItemList({ "2.0 Stereo", "5.1 Surround", "7.1 Surround", "7.1.4 Spatial" }, 1);
    addAndMakeVisible(layoutBox);
    layoutAtt = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        audioProcessor.apvts, "speakerLayout", layoutBox);

    targetCurveBox.addItemList({ "Harman OE 2018", "SoundGuys", "Studio Flat", "Diffuse Field" }, 1);
    targetCurveBox.onChange = [this] { curveView.repaint(); };
    addAndMakeVisible(targetCurveBox);
    targetCurveAtt = std::make_unique<juce::AudioProcessorValueTreeState::ComboBoxAttachment>(
        audioProcessor.apvts, "targetCurve", targetCurveBox);

    importAutoEqBtn.onClick = [this] {
        fileChooser = std::make_unique<juce::FileChooser>("Select AutoEQ / Oratory1990 .txt", juce::File{}, "*.txt");
        fileChooser->launchAsync(juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
            [this](const juce::FileChooser& fc) {
                if (audioProcessor.importAutoEQFile(fc.getResult())) curveView.repaint();
            });
    };
    addAndMakeVisible(importAutoEqBtn);

    importIrBtn.onClick = [this] {
        fileChooser = std::make_unique<juce::FileChooser>("Select Stereo IR .wav", juce::File{}, "*.wav");
        fileChooser->launchAsync(juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
            [this](const juce::FileChooser& fc) {
                if (audioProcessor.loadCustomHRIRFile(fc.getResult())) curveView.repaint();
            });
    };
    addAndMakeVisible(importIrBtn);

    clearIrBtn.onClick = [this] {
        audioProcessor.clearCustomHRIRFile();
        curveView.repaint();
    };
    clearIrBtn.setEnabled(audioProcessor.hasCustomHRIRLoaded() || audioProcessor.isCustomIRActive());
    addAndMakeVisible(clearIrBtn);

    addAndMakeVisible(bypassBtn);
    bypassAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        audioProcessor.apvts, "bypassed", bypassBtn);
    addAndMakeVisible(upmixBtn);
    upmixAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        audioProcessor.apvts, "upmixStereo", upmixBtn);
    forceDfBtn.onClick = [this] { curveView.repaint(); };
    addAndMakeVisible(forceDfBtn);
    forceDfAtt = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
        audioProcessor.apvts, "brirForceDiffuseField", forceDfBtn);

    configureSlider(depthSlider, depthLabel, "Correction Depth");
    configureSlider(airSlider, airLabel, "HF Air Preservation");
    configureSlider(crossfeedSlider, crossfeedLabel, "Phase-Safe Crossfeed");
    configureSlider(ambienceSlider, ambienceLabel, "Room Ambience");
    configureSlider(headWidthSlider, headWidthLabel, "Head Width (cm)");
    configureSlider(pinnaSlider, pinnaLabel, "Pinna Notch (Hz)");

    depthAtt = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(audioProcessor.apvts, "correctionDepth", depthSlider);
    depthSlider.onValueChange = [this] { curveView.repaint(); };
    airAtt = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(audioProcessor.apvts, "airPreservation", airSlider);
    crossfeedAtt = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(audioProcessor.apvts, "crossfeed", crossfeedSlider);
    ambienceAtt = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(audioProcessor.apvts, "roomAmbience", ambienceSlider);
    headWidthAtt = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(audioProcessor.apvts, "headWidthCm", headWidthSlider);
    pinnaAtt = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(audioProcessor.apvts, "pinnaNotch1Hz", pinnaSlider);

    statusLabel.setColour(juce::Label::textColourId, juce::Colour(0xff22d3ee));
    addAndMakeVisible(statusLabel);

    startTimerHz(15);
}

void TruePhonesAudioProcessorEditor::configureSlider(juce::Slider& s, juce::Label& l, const juce::String& name) {
    s.setSliderStyle(juce::Slider::LinearHorizontal);
    s.setTextBoxStyle(juce::Slider::TextBoxRight, false, 64, 20);
    addAndMakeVisible(s);
    l.setText(name, juce::dontSendNotification);
    l.setFont(juce::FontOptions(12.0f));
    l.setColour(juce::Label::textColourId, juce::Colour(0xffcbd5e1));
    addAndMakeVisible(l);
}

void TruePhonesAudioProcessorEditor::paint(juce::Graphics& g) {
    g.fillAll(juce::Colour(0xff0a0d12));
    g.setColour(juce::Colours::white);
    g.setFont(juce::FontOptions(18.0f, juce::Font::bold));
    g.drawText("TRUEPHONES", 20, 14, 180, 26, juce::Justification::left);
    g.setColour(juce::Colour(0xff22d3ee));
    g.setFont(juce::FontOptions(11.0f));
    g.drawText("OPEN CALIBRATION + PERSONALIZED HRTF + 7.1.4", 155, 19, 360, 20, juce::Justification::left);
}

void TruePhonesAudioProcessorEditor::resized() {
    auto area = getLocalBounds().reduced(20);
    area.removeFromTop(38);

    auto topRow = area.removeFromTop(32);
    headphoneBox.setBounds(topRow.removeFromLeft(220));
    topRow.removeFromLeft(10);
    roomBox.setBounds(topRow.removeFromLeft(160));
    topRow.removeFromLeft(10);
    layoutBox.setBounds(topRow.removeFromLeft(130));
    topRow.removeFromLeft(10);
    bypassBtn.setBounds(topRow.removeFromRight(170));

    area.removeFromTop(10);
    curveView.setBounds(area.removeFromTop(210));
    area.removeFromTop(10);

    auto actionRow = area.removeFromTop(30);
    importAutoEqBtn.setBounds(actionRow.removeFromLeft(145));
    actionRow.removeFromLeft(6);
    importIrBtn.setBounds(actionRow.removeFromLeft(148));
    actionRow.removeFromLeft(6);
    clearIrBtn.setBounds(actionRow.removeFromLeft(66));
    actionRow.removeFromLeft(6);
    targetCurveBox.setBounds(actionRow.removeFromLeft(152));
    actionRow.removeFromLeft(6);
    forceDfBtn.setBounds(actionRow.removeFromLeft(134));
    actionRow.removeFromLeft(6);
    upmixBtn.setBounds(actionRow.removeFromLeft(118));

    area.removeFromTop(14);
    auto placeRow = [&](juce::Label& l, juce::Slider& s) {
        auto r = area.removeFromTop(26);
        l.setBounds(r.removeFromLeft(155));
        s.setBounds(r);
        area.removeFromTop(6);
    };
    placeRow(depthLabel, depthSlider);
    placeRow(airLabel, airSlider);
    placeRow(crossfeedLabel, crossfeedSlider);
    placeRow(ambienceLabel, ambienceSlider);
    placeRow(headWidthLabel, headWidthSlider);
    placeRow(pinnaLabel, pinnaSlider);

    statusLabel.setBounds(area.removeFromBottom(24));
}

void TruePhonesAudioProcessorEditor::timerCallback() {
    const float inL = audioProcessor.meterInLufs.load();
    const float outL = audioProcessor.meterOutLufs.load();
    const float pk = audioProcessor.meterPeakDb.load();
    const float gr = audioProcessor.meterGrDb.load();
    const float hr = audioProcessor.meterHeadroomDb.load();
    const bool irActive = audioProcessor.isCustomIRActive();
    clearIrBtn.setEnabled(audioProcessor.hasCustomHRIRLoaded() || irActive);

    statusLabel.setText(
        "IN: " + juce::String(inL, 1) + " LUFS  |  OUT: " + juce::String(outL, 1) +
        " LUFS  |  TP: " + juce::String(pk, 1) + " dB  |  LIM GR: -" + juce::String(gr, 1) +
        " dB  |  HEADROOM: " + juce::String(hr, 1) + " dB" +
        (irActive ? "  |  IR: ACTIVE" : ""),
        juce::dontSendNotification);
}
