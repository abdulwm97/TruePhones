#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include "PluginProcessor.h"

class EQCurveComponent final : public juce::Component {
public:
    explicit EQCurveComponent(TruePhonesAudioProcessor& p) : processor(p) {}
    void paint(juce::Graphics& g) override;
private:
    TruePhonesAudioProcessor& processor;
};

class TruePhonesAudioProcessorEditor final : public juce::AudioProcessorEditor,
                                             private juce::Timer {
public:
    explicit TruePhonesAudioProcessorEditor(TruePhonesAudioProcessor&);
    ~TruePhonesAudioProcessorEditor() override { stopTimer(); }

    void paint(juce::Graphics&) override;
    void resized() override;

private:
    void timerCallback() override;
    void configureSlider(juce::Slider& s, juce::Label& l, const juce::String& name);

    TruePhonesAudioProcessor& audioProcessor;
    EQCurveComponent curveView;

    juce::ComboBox headphoneBox, roomBox, layoutBox, targetCurveBox;
    juce::TextButton importAutoEqBtn { "Import AutoEQ .txt" };
    juce::TextButton importIrBtn { "Load Custom IR .wav" };
    juce::TextButton clearIrBtn { "Clear IR" };
    juce::ToggleButton bypassBtn { "Bypass (LUFS Match)" };
    juce::ToggleButton upmixBtn { "Upmix Stereo" };
    juce::ToggleButton forceDfBtn { "Force DF (BRIR)" };

    juce::Slider depthSlider, airSlider, crossfeedSlider, ambienceSlider, headWidthSlider, pinnaSlider;
    juce::Label depthLabel, airLabel, crossfeedLabel, ambienceLabel, headWidthLabel, pinnaLabel;
    juce::Label statusLabel;

    std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment>
        depthAtt, airAtt, crossfeedAtt, ambienceAtt, headWidthAtt, pinnaAtt;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ComboBoxAttachment> roomAtt, layoutAtt, targetCurveAtt;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> bypassAtt, upmixAtt, forceDfAtt;

    std::unique_ptr<juce::FileChooser> fileChooser;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(TruePhonesAudioProcessorEditor)
};
