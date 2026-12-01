import type { StemInfo, StemName } from "@/types/studioflow";
import { resolveApiUrl } from "@/lib/api";

export const STEM_ORDER: StemName[] = [
  "vocals",
  "drums",
  "bass",
  "piano",
  "guitar",
  "other",
];

export interface StemMixerChannelState {
  volumes: Record<StemName, number>;
  muted: Record<StemName, boolean>;
  soloed: Record<StemName, boolean>;
}

export function createDefaultStemMixerState(): StemMixerChannelState {
  return {
    volumes: {
      vocals: 1,
      drums: 1,
      bass: 1,
      piano: 1,
      guitar: 1,
      other: 1,
    },
    muted: {
      vocals: false,
      drums: false,
      bass: false,
      piano: false,
      guitar: false,
      other: false,
    },
    soloed: {
      vocals: false,
      drums: false,
      bass: false,
      piano: false,
      guitar: false,
      other: false,
    },
  };
}

interface StemTrackNode {
  name: StemName;
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode | null;
  gain: GainNode | null;
}

/**
 * Synchronized 6-Stem Web Audio Engine.
 *
 * Uses 6 native `HTMLAudioElement` streams (`preservesPitch = true`) routed through a single
 * Web Audio API `AudioContext` (`GainNode` per stem -> `masterGain` -> `destination`):
 * - Zero-click, exact-zero Volume, Mute, and multi-Solo transitions via `linearRampToValueAtTime`.
 * - Version-tagged stream loading so re-separated stems immediately bypass browser audio cache.
 * - Native pitch-preserving `playbackRate` (`0.50x–1.50x`) across all 6 stems simultaneously.
 * - Tight `< 25ms` phase/time alignment against the master playback clock.
 */
export class StemAudioEngine {
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private nodes: Map<StemName, StemTrackNode> = new Map();
  private abortController: AbortController | null = null;
  private loadedTrackId: string | null = null;
  private loadedVersionKey: string | null = null;
  private currentSpeed = 1.0;
  private lastMixState: StemMixerChannelState = createDefaultStemMixerState();
  private lastMasterVol = 0.85;
  private lastMasterMuted = false;

  getTrackId(): string | null {
    return this.loadedTrackId;
  }

  hasLoadedStems(trackId: string): boolean {
    return this.loadedTrackId === trackId && this.nodes.size > 0;
  }

  private rampGain(gainParam: AudioParam, target: number, nowSec: number): void {
    const safeTarget = Number.isFinite(target) ? Math.max(0, Math.min(1, target)) : 0;
    try {
      const currentVal = gainParam.value;
      gainParam.cancelScheduledValues(nowSec);
      gainParam.setValueAtTime(currentVal, nowSec);
      gainParam.linearRampToValueAtTime(safeTarget, nowSec + 0.012);
    } catch {
      gainParam.value = safeTarget;
    }
  }

  private ensureAudioGraph(): void {
    if (typeof window === "undefined") return;
    if (!this.audioCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      this.audioCtx = new AudioCtx();
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = this.lastMasterMuted ? 0 : this.lastMasterVol;
      this.masterGain.connect(this.audioCtx.destination);
    }

    if (this.audioCtx && this.masterGain) {
      for (const node of this.nodes.values()) {
        if (!node.source) {
          try {
            const source = this.audioCtx.createMediaElementSource(node.el);
            const gain = this.audioCtx.createGain();
            // Start silent until applyMix sets exact channel gains (prevents first-frame bleed)
            gain.gain.value = 0;
            source.connect(gain);
            gain.connect(this.masterGain);
            node.source = source;
            node.gain = gain;
            node.el.volume = 1;
            node.el.muted = false;
          } catch {
            // Fallback cleanly if MediaElementSource cannot attach
          }
        }
      }
    }
  }

  loadStems(trackId: string, stems: StemInfo[], versionTag = ""): void {
    const versionKey = `${trackId}:${versionTag}:${stems.length}`;
    if (this.loadedVersionKey === versionKey && this.nodes.size === stems.length) {
      return;
    }
    this.unload();
    this.abortController = new AbortController();
    this.loadedTrackId = trackId;
    this.loadedVersionKey = versionKey;

    for (const info of stems) {
      const name = info.name as StemName;
      if (!STEM_ORDER.includes(name)) continue;
      const rawUrl = resolveApiUrl(info.stream_url);
      if (!rawUrl) continue;
      const url = versionTag
        ? `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}v=${encodeURIComponent(versionTag)}`
        : rawUrl;

      const el = new Audio();
      el.crossOrigin = "anonymous";
      el.preload = "auto";
      el.preservesPitch = true;
      (el as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
      (el as unknown as { mozPreservesPitch?: boolean }).mozPreservesPitch = true;
      el.playbackRate = this.currentSpeed;
      el.src = url;
      el.load();

      this.nodes.set(name, {
        name,
        el,
        source: null,
        gain: null,
      });
    }

    // Attach immediately if AudioContext already initialized from prior gesture
    if (this.audioCtx) {
      this.ensureAudioGraph();
      this.applyMix(this.lastMixState, this.lastMasterVol, this.lastMasterMuted);
    }
  }

  applyMix(
    mixState: StemMixerChannelState,
    masterVolume: number,
    masterMuted: boolean
  ): void {
    this.lastMixState = mixState;
    this.lastMasterVol = masterVolume;
    this.lastMasterMuted = masterMuted;

    const anySolo = STEM_ORDER.some((n) => mixState.soloed[n]);
    const now = this.audioCtx?.currentTime ?? 0;

    if (this.masterGain && this.audioCtx) {
      const masterTarget = masterMuted ? 0 : Math.max(0, Math.min(1, masterVolume));
      this.rampGain(this.masterGain.gain, masterTarget, now);
    }

    for (const [name, node] of this.nodes.entries()) {
      const rawVol = Math.max(0, Math.min(1, mixState.volumes[name] ?? 1));
      const audible = anySolo
        ? mixState.soloed[name] && !mixState.muted[name]
        : !mixState.muted[name];
      const stemVol = audible && rawVol > 0.001 ? rawVol : 0;

      if (node.gain && this.audioCtx) {
        this.rampGain(node.gain.gain, stemVol, now);
      } else {
        // Pre-AudioContext fallback
        const eff = masterMuted ? 0 : stemVol * masterVolume;
        node.el.volume = Math.max(0, Math.min(1, eff));
        node.el.muted = eff <= 0.0001;
      }
    }
  }

  setPlaybackRate(speed: number): void {
    this.currentSpeed = speed;
    for (const node of this.nodes.values()) {
      node.el.preservesPitch = true;
      (node.el as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
      (node.el as unknown as { mozPreservesPitch?: boolean }).mozPreservesPitch = true;
      node.el.playbackRate = speed;
    }
  }

  seekTo(timeSec: number): void {
    const target = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
    for (const node of this.nodes.values()) {
      const dur = Number.isFinite(node.el.duration) ? node.el.duration : 0;
      const clamped = dur > 0 ? Math.min(target, Math.max(0, dur - 0.02)) : target;
      try {
        node.el.currentTime = clamped;
      } catch {
        // Non-blocking while metadata loads
      }
    }
  }

  playAt(timeSec: number): void {
    this.ensureAudioGraph();
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      void this.audioCtx.resume().catch(() => {});
    }
    this.applyMix(this.lastMixState, this.lastMasterVol, this.lastMasterMuted);

    const target = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
    for (const node of this.nodes.values()) {
      node.el.preservesPitch = true;
      node.el.playbackRate = this.currentSpeed;
      const diff = Math.abs((node.el.currentTime || 0) - target);
      if (diff > 0.025) {
        try {
          const dur = Number.isFinite(node.el.duration) ? node.el.duration : 0;
          node.el.currentTime = dur > 0 ? Math.min(target, Math.max(0, dur - 0.02)) : target;
        } catch {
          // Will sync on loadedmetadata/drift check
        }
      }
      if (node.el.paused) {
        void node.el.play().catch(() => {});
      }
    }
  }

  pause(): void {
    for (const node of this.nodes.values()) {
      if (!node.el.paused) {
        node.el.pause();
      }
    }
  }

  /** Re-align any stem that drifted > 25ms from the master playback clock. */
  syncDrift(masterTimeSec: number): void {
    if (!Number.isFinite(masterTimeSec)) return;
    for (const node of this.nodes.values()) {
      if (node.el.readyState < 2) continue;
      if (node.el.paused) {
        void node.el.play().catch(() => {});
      }
      const drift = Math.abs((node.el.currentTime || 0) - masterTimeSec);
      if (drift > 0.025) {
        const dur = Number.isFinite(node.el.duration) ? node.el.duration : 0;
        if (dur === 0 || masterTimeSec < dur - 0.05) {
          try {
            node.el.currentTime = masterTimeSec;
          } catch {
            // Non-blocking
          }
        }
      }
    }
  }

  unload(): void {
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // Ignore abort errors
      }
      this.abortController = null;
    }
    for (const node of this.nodes.values()) {
      try {
        node.el.pause();
        node.el.preload = "none";
        node.el.removeAttribute("src");
        node.el.load();
      } catch {
        // Ignore teardown errors
      }
      try {
        node.source?.disconnect();
        node.gain?.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.nodes.clear();
    this.loadedTrackId = null;
    this.loadedVersionKey = null;
  }

  dispose(): void {
    this.unload();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
      this.masterGain = null;
    }
  }
}
