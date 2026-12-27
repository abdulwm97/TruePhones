cmake_minimum_required(VERSION 3.22)
project(TruePhones VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(FetchContent)

FetchContent_Declare(
    JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        8.0.6
    GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(JUCE)

juce_add_plugin(TruePhones
    COMPANY_NAME                "TruePhones Audio"
    BUNDLE_ID                   "com.truephones.vst3"
    IS_SYNTH                    FALSE
    NEEDS_MIDI_INPUT            FALSE
    NEEDS_MIDI_OUTPUT           FALSE
    IS_MIDI_EFFECT              FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    COPY_PLUGIN_AFTER_BUILD     FALSE
    PLUGIN_MANUFACTURER_CODE    TrPh
    PLUGIN_CODE                 Tp02
    FORMATS                     VST3 Standalone
    PRODUCT_NAME                "TruePhones"
)

target_sources(TruePhones
    PRIVATE
        Source/PluginProcessor.cpp
        Source/PluginProcessor.h
        Source/PluginEditor.cpp
        Source/PluginEditor.h
        Source/DSP/BiquadChain.h
        Source/DSP/AutoEQParser.h
        Source/DSP/PersonalizedHRTF.h
        Source/DSP/PhaseSafeRoomEngine.h
        Source/DSP/MultichannelBinaural.h
        Source/DSP/LoudnessLimiter.h
        Source/DSP/MonitorController.h
        Source/Presets/BuiltinData.h
)

target_compile_definitions(TruePhones
    PUBLIC
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_DISPLAY_SPLASH_SCREEN=0
)

target_link_libraries(TruePhones
    PRIVATE
        juce::juce_audio_utils
        juce::juce_dsp
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags
)
