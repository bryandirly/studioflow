import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";

export type MobileEqPresetId =
  | "flat"
  | "bass_boost"
  | "treble_boost"
  | "vocal"
  | "classic"
  | "rock"
  | "pop"
  | "jazz"
  | "custom";

export interface MobileEqBandSpec {
  id: string;
  frequency: number;
  label: string;
  shortRole: string;
  type: BiquadFilterType;
  q: number;
}

export const MOBILE_EQ_BANDS: readonly MobileEqBandSpec[] = [
  { id: "60hz", frequency: 60, label: "60 Hz", shortRole: "Bass", type: "lowshelf", q: 0.7 },
  { id: "230hz", frequency: 230, label: "230 Hz", shortRole: "Warmth", type: "peaking", q: 1.0 },
  { id: "910hz", frequency: 910, label: "910 Hz", shortRole: "Vocal", type: "peaking", q: 1.0 },
  { id: "3.6khz", frequency: 3600, label: "3.6 kHz", shortRole: "Presence", type: "peaking", q: 1.0 },
  { id: "14khz", frequency: 14000, label: "14 kHz", shortRole: "Air", type: "highshelf", q: 0.7 },
] as const;

export interface MobileEqPreset {
  id: MobileEqPresetId;
  label: string;
  gains: [number, number, number, number, number];
}

export const MOBILE_EQ_PRESETS: readonly MobileEqPreset[] = [
  { id: "flat", label: "Flat (Off)", gains: [0, 0, 0, 0, 0] },
  { id: "bass_boost", label: "Bass Boost", gains: [5.5, 3.0, 0.0, 0.5, 1.0] },
  { id: "treble_boost", label: "Treble Boost", gains: [0.0, 0.0, 1.0, 3.5, 5.5] },
  { id: "vocal", label: "Vocal", gains: [-2.0, -0.5, 3.5, 3.0, 1.5] },
  { id: "classic", label: "Classic", gains: [3.0, 1.5, -0.5, 2.0, 3.0] },
  { id: "rock", label: "Rock", gains: [4.0, 2.0, -1.5, 2.5, 4.0] },
  { id: "pop", label: "Pop", gains: [-1.0, 2.0, 3.5, 2.0, -0.5] },
  { id: "jazz", label: "Jazz", gains: [3.0, 1.5, -1.5, 2.0, 3.5] },
  { id: "custom", label: "Custom", gains: [0, 0, 0, 0, 0] },
] as const;

export interface MobileEqState {
  presetId: MobileEqPresetId;
  gains: [number, number, number, number, number];
  customGains: [number, number, number, number, number];
}

export const DEFAULT_MOBILE_EQ_STATE: MobileEqState = {
  presetId: "flat",
  gains: [0, 0, 0, 0, 0],
  customGains: [0, 0, 0, 0, 0],
};

const EQ_PREF_KEY = "studioflow_mobile_eq_v1";

export function clampEqGainDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(-12, Math.min(12, Math.round(db * 2) / 2));
}

export function isEqFlat(state: MobileEqState): boolean {
  if (state.presetId === "flat") return true;
  return state.gains.every((g) => Math.abs(g) < 0.05);
}

/**
 * Automatic negative preamp compensation whenever any EQ band is boosted (> 0 dB)
 * so boosting bass or treble NEVER clips digital peaks or causes ear fatigue.
 */
export function computeEqAutoPreampDb(gains: readonly number[]): number {
  let maxBoost = 0;
  for (const g of gains) {
    if (Number.isFinite(g) && g > maxBoost) {
      maxBoost = g;
    }
  }
  return maxBoost > 0 ? -Math.min(12, maxBoost) : 0;
}

export function getEqPresetLabel(presetId: MobileEqPresetId): string {
  return MOBILE_EQ_PRESETS.find((p) => p.id === presetId)?.label ?? "Flat (Off)";
}

export function applyEqPreset(
  prev: MobileEqState,
  presetId: MobileEqPresetId
): MobileEqState {
  if (presetId === "custom") {
    const cg: [number, number, number, number, number] = [
      clampEqGainDb(prev.customGains[0]),
      clampEqGainDb(prev.customGains[1]),
      clampEqGainDb(prev.customGains[2]),
      clampEqGainDb(prev.customGains[3]),
      clampEqGainDb(prev.customGains[4]),
    ];
    return { presetId: "custom", gains: cg, customGains: cg };
  }
  const preset = MOBILE_EQ_PRESETS.find((p) => p.id === presetId);
  const gains: [number, number, number, number, number] = preset
    ? [...preset.gains]
    : [0, 0, 0, 0, 0];
  return {
    presetId,
    gains,
    customGains: prev.customGains,
  };
}

export function updateEqBandGain(
  prev: MobileEqState,
  bandIndex: number,
  nextDb: number
): MobileEqState {
  const next: [number, number, number, number, number] = [...prev.gains];
  if (bandIndex >= 0 && bandIndex < 5) {
    next[bandIndex] = clampEqGainDb(nextDb);
  }
  return {
    presetId: "custom",
    gains: next,
    customGains: next,
  };
}

function sanitizeTuple(raw: unknown): [number, number, number, number, number] {
  if (!Array.isArray(raw) || raw.length < 5) return [0, 0, 0, 0, 0];
  return [
    clampEqGainDb(Number(raw[0])),
    clampEqGainDb(Number(raw[1])),
    clampEqGainDb(Number(raw[2])),
    clampEqGainDb(Number(raw[3])),
    clampEqGainDb(Number(raw[4])),
  ];
}

export async function loadMobileEqState(): Promise<MobileEqState> {
  try {
    let raw: string | null = null;
    if (Capacitor.isNativePlatform()) {
      const res = await Preferences.get({ key: EQ_PREF_KEY });
      raw = res.value;
    } else if (typeof window !== "undefined") {
      raw = window.localStorage.getItem(EQ_PREF_KEY);
    }
    if (!raw) return DEFAULT_MOBILE_EQ_STATE;
    const parsed = JSON.parse(raw) as Partial<MobileEqState>;
    const validPreset = MOBILE_EQ_PRESETS.some((p) => p.id === parsed.presetId)
      ? (parsed.presetId as MobileEqPresetId)
      : "flat";
    const gains = sanitizeTuple(parsed.gains);
    const customGains = sanitizeTuple(parsed.customGains ?? gains);
    if (validPreset === "flat") {
      return { presetId: "flat", gains: [0, 0, 0, 0, 0], customGains };
    }
    return { presetId: validPreset, gains, customGains };
  } catch {
    return DEFAULT_MOBILE_EQ_STATE;
  }
}

export async function saveMobileEqState(state: MobileEqState): Promise<void> {
  try {
    const serialized = JSON.stringify(state);
    if (Capacitor.isNativePlatform()) {
      await Preferences.set({ key: EQ_PREF_KEY, value: serialized });
      return;
    }
    if (typeof window !== "undefined") {
      window.localStorage.setItem(EQ_PREF_KEY, serialized);
    }
  } catch {
    // Non-blocking preference save
  }
}
