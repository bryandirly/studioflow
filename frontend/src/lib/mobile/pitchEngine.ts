/**
 * Compatibility re-export for StudioFlow v1.0.10 unified MobileAudioEngine
 * (Signalsmith Stretch WASM AudioWorklet + 5-Band EQ + True Native Bypass).
 */
export {
  MOBILE_NATIVE_HEADROOM_DB,
  MOBILE_NATIVE_HEADROOM_GAIN,
  MobileAudioEngine,
  MobileAudioEngine as MobilePitchEngine,
  type MobileAudioEngineState,
  type MobileAudioEngineState as MobilePitchEngineState,
} from "@/lib/mobile/audioEngine";
