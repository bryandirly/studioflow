/**
 * StudioFlow v1.0.10 — Unified Mobile Audio Engine (True Native Bypass + Signalsmith Stretch WASM
 * Polyphonic Pitch Shifter + 5-Band Anti-Clipping Equalizer).
 *
 * Forensic Audio Audit Fixes:
 *  1. TRUE-PEAK HEADROOM (`-1.72 dB`, `0.82` linear) MATCHING PC COMFORT:
 *     - Prevents Android AudioFlinger / Bluetooth AAC hard inter-sample clipping on hot
 *       `-7.8` to `-9.1 LUFS` tracks whose true peaks reach `+1.4` to `+1.7 dBTP`.
 *  2. 100% PURE SINGLE-PATH NATIVE BYPASS AT `0 st` & `EQ Flat (Off)`:
 *     - `AudioContext` is NEVER created until Transpose !== 0 or EQ is enabled.
 *     - Returning to `0 st` + `EQ Flat` immediately bypasses all DSP nodes cleanly, and
 *       switching tracks while flat tears down `AudioContext` for fresh pure native `<audio>`.
 *  3. BUZZ-FREE POLYPHONIC TRANSPOSE (`signalsmith-stretch@1.3.2` MIT Offline WASM AudioWorklet):
 *     - Loaded directly from `/worklets/signalsmith-stretch.js` (100% offline, never mangled by
 *       SWC/Webpack minification, zero stale circular-buffer reads, zero 47 Hz WSOLA comb-filter drone).
 *     - Uses `{ latencyHint: "playback" }` + `splitComputation: true` for smooth deep-buffer
 *       background playback on Android WebView.
 *  4. ANTI-CLIPPING 5-BAND EQUALIZER:
 *     - Automatic negative preamp compensation (`-maxPositiveBandDb`) + transparent `-1 dB`
 *       peak safety limiter (`DynamicsCompressorNode`) chained strictly serially (zero double-routing).
 */

import {
  computeEqAutoPreampDb,
  DEFAULT_MOBILE_EQ_STATE,
  isEqFlat,
  MOBILE_EQ_BANDS,
  type MobileEqState,
} from "@/lib/mobile/eqPresets";

/** Clean `-1.72 dB` true-peak headroom matching StudioFlow PC's warm dynamic range */
export const MOBILE_NATIVE_HEADROOM_GAIN = 0.82;
export const MOBILE_NATIVE_HEADROOM_DB = -1.72;

const SIGNALSMITH_WORKLET_URL = "/worklets/signalsmith-stretch.js";
const SIGNALSMITH_NODE_KEY = "signalsmith-stretch";

export interface MobileAudioEngineState {
  initialized: boolean;
  bypassed: boolean;
  semitones: number;
  eqActive: boolean;
  preampDb: number;
  supported: boolean;
}

export class MobileAudioEngine {
  private audioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private stretchNode: AudioWorkletNode | null = null;
  private stretchReady = false;
  private stretchLoadingPromise: Promise<boolean> | null = null;
  private stretchReqId = 0;
  private stretchLatencyReqId: number | null = null;
  private stretchLatencySec = 0.15; // Exact value updated from worklet `latency` RPC (blockMs 120 + intervalMs 30)

  private eqFilters: BiquadFilterNode[] = [];
  private preampGain: GainNode | null = null;
  private safetyLimiter: DynamicsCompressorNode | null = null;

  private initialized = false;
  private initPromise: Promise<boolean> | null = null;
  private semitones = 0;
  private eqState: MobileEqState = DEFAULT_MOBILE_EQ_STATE;
  private supported = true;

  attachAudioElement(el: HTMLAudioElement | null): void {
    if (this.audioEl === el) return;
    // If `<audio>` was remounted cleanly (fresh key), discard any previous context binding
    if (this.audioEl && el && this.initialized) {
      this.dispose();
    }
    this.audioEl = el;
    if (el && !this.initialized) {
      el.volume = MOBILE_NATIVE_HEADROOM_GAIN;
    }
  }

  private isDspNeeded(): boolean {
    return this.semitones !== 0 || !isEqFlat(this.eqState);
  }

  getState(): MobileAudioEngineState {
    const eqActive = !isEqFlat(this.eqState);
    const preampDb = eqActive ? computeEqAutoPreampDb(this.eqState.gains) : 0;
    return {
      initialized: this.initialized,
      bypassed: !this.isDspNeeded(),
      semitones: this.semitones,
      eqActive,
      preampDb,
      supported: this.supported,
    };
  }

  /**
   * Returns true if `AudioContext` was initialized earlier but both Transpose & EQ are now
   * inactive, allowing the player to release `AudioContext` cleanly on track change so
   * subsequent tracks run on 100% pure native `<audio>`.
   */
  shouldResetElementForPureNativeBypass(): boolean {
    return this.initialized && !this.isDspNeeded();
  }

  getOutputLatencySec(): number {
    if (!this.initialized || !this.audioCtx) return 0;
    const eqActive = !isEqFlat(this.eqState);
    const pitchActive =
      this.semitones !== 0 && this.stretchReady && Boolean(this.stretchNode);
    const dspActive = eqActive || pitchActive;
    const baseLat =
      typeof this.audioCtx.baseLatency === "number" &&
      Number.isFinite(this.audioCtx.baseLatency)
        ? Math.max(0, this.audioCtx.baseLatency)
        : 0;
    const outLat =
      typeof this.audioCtx.outputLatency === "number" &&
      Number.isFinite(this.audioCtx.outputLatency)
        ? Math.max(0, this.audioCtx.outputLatency)
        : 0;
    const stretchLat = pitchActive ? Math.max(0, this.stretchLatencySec) : 0;
    // DynamicsCompressorNode introduces ~6ms internal lookahead when active
    const limiterLat = dspActive ? 0.006 : 0;
    return Math.min(0.5, baseLat + outLat + stretchLat + limiterLat);
  }

  private sendStretchRpc(method: string, ...args: unknown[]): number {
    if (!this.stretchNode) return -1;
    const id = this.stretchReqId++;
    try {
      this.stretchNode.port.postMessage([id, method, ...args]);
    } catch {
      // Ignore closed port during teardown
    }
    return id;
  }

  private async ensureContextInitialized(): Promise<boolean> {
    if (this.initialized) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      if (typeof window === "undefined" || !this.audioEl) {
        return false;
      }
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtxCtor) {
        this.supported = false;
        return false;
      }

      try {
        // Explicit deep-buffer playback hint for rock-solid Android WebView music output
        const ctx = new AudioCtxCtor({ latencyHint: "playback" });
        const source = ctx.createMediaElementSource(this.audioEl);
        // Set HTMLAudioElement to 1.0 once captured so headroom is applied precisely in float32
        this.audioEl.volume = 1.0;

        // 5-Band EQ BiquadFilter bank (linked strictly in series: 0 -> 1 -> 2 -> 3 -> 4)
        const filters = MOBILE_EQ_BANDS.map((spec) => {
          const bq = ctx.createBiquadFilter();
          bq.type = spec.type;
          bq.frequency.value = spec.frequency;
          bq.Q.value = spec.q;
          bq.gain.value = 0;
          return bq;
        });
        for (let i = 0; i < filters.length - 1; i++) {
          filters[i].connect(filters[i + 1]);
        }

        // Preamp headroom node + transparent peak safety limiter (-1 dB ceiling, zero clipping)
        const preamp = ctx.createGain();
        preamp.gain.value = MOBILE_NATIVE_HEADROOM_GAIN;

        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1.0;
        limiter.knee.value = 6.0;
        limiter.ratio.value = 12.0;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.12;

        this.audioCtx = ctx;
        this.sourceNode = source;
        this.eqFilters = filters;
        this.preampGain = preamp;
        this.safetyLimiter = limiter;
        this.initialized = true;

        this.rewireGraph();
        return true;
      } catch {
        this.supported = false;
        return false;
      }
    })();

    const ok = await this.initPromise;
    if (!ok) {
      this.initPromise = null;
    }
    return ok;
  }

  private async ensureStretchWorkletReady(): Promise<boolean> {
    if (this.stretchReady && this.stretchNode) return true;
    if (this.stretchLoadingPromise) return this.stretchLoadingPromise;

    this.stretchLoadingPromise = (async () => {
      const ctx = this.audioCtx;
      if (!ctx || !ctx.audioWorklet) return false;

      try {
        // Resolve worklet path cleanly across root (`/`) and subpath (`/mobile/`) static exports
        const workletUrl =
          typeof window !== "undefined" && window.location.origin !== "null"
            ? new URL(SIGNALSMITH_WORKLET_URL, window.location.origin).href
            : SIGNALSMITH_WORKLET_URL;
        await ctx.audioWorklet.addModule(workletUrl);

        const node = new AudioWorkletNode(ctx, SIGNALSMITH_NODE_KEY, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });

        await new Promise<void>((resolve, reject) => {
          const timeoutId = window.setTimeout(() => {
            reject(new Error("Signalsmith Stretch worklet ready timeout"));
          }, 5000);
          node.port.onmessage = (ev: MessageEvent) => {
            const data = ev.data;
            if (Array.isArray(data) && data[0] === "ready") {
              window.clearTimeout(timeoutId);
              resolve();
              return;
            }
            if (
              Array.isArray(data) &&
              this.stretchLatencyReqId !== null &&
              data[0] === this.stretchLatencyReqId &&
              typeof data[1] === "number" &&
              Number.isFinite(data[1]) &&
              data[1] >= 0
            ) {
              this.stretchLatencySec = Math.min(0.4, data[1]);
              this.stretchLatencyReqId = null;
            }
          };
        });

        this.stretchNode = node;
        this.stretchReady = true;

        // Configure studio-grade polyphonic 120ms/30ms STFT with splitComputation for smooth Android CPU load
        this.sendStretchRpc("configure", {
          blockMs: 120,
          intervalMs: 30,
          splitComputation: true,
        });
        this.stretchLatencyReqId = this.sendStretchRpc("latency");
        this.sendStretchRpc("schedule", {
          active: true,
          semitones: this.semitones,
          tonalityHz: 8000,
          formantSemitones: 0,
          formantCompensation: false,
        });
        return true;
      } catch {
        return false;
      }
    })();

    const ok = await this.stretchLoadingPromise;
    if (!ok) {
      this.stretchLoadingPromise = null;
    }
    return ok;
  }

  /**
   * Strict single-path serial rewiring — guarantees ZERO parallel dry/wet bleed
   * and ZERO loudness jump when switching Transpose or EQ states.
   */
  private rewireGraph(): void {
    const ctx = this.audioCtx;
    const source = this.sourceNode;
    const preamp = this.preampGain;
    const limiter = this.safetyLimiter;
    if (!ctx || !source || !preamp || !limiter) return;

    const eqActive = !isEqFlat(this.eqState);
    const pitchActive =
      this.semitones !== 0 && this.stretchReady && Boolean(this.stretchNode);
    const dspActive = eqActive || pitchActive;

    // 1. Safely disconnect mutable junctions (keep eqFilters[0..4] internal links intact)
    try {
      source.disconnect();
    } catch {
      // Ignore
    }
    try {
      this.stretchNode?.disconnect();
    } catch {
      // Ignore
    }
    try {
      this.eqFilters[this.eqFilters.length - 1]?.disconnect();
    } catch {
      // Ignore
    }
    try {
      preamp.disconnect();
    } catch {
      // Ignore
    }
    try {
      limiter.disconnect();
    } catch {
      // Ignore
    }

    // 2. Update EQ filter gains smoothly
    const now = ctx.currentTime;
    for (let i = 0; i < this.eqFilters.length; i++) {
      const targetDb = eqActive ? (this.eqState.gains[i] ?? 0) : 0;
      this.eqFilters[i].gain.setTargetAtTime(targetDb, now, 0.015);
    }

    // 3. Apply unified headroom (-1.72 dB) + automatic negative EQ preamp compensation
    const eqAutoPreampDb = eqActive
      ? computeEqAutoPreampDb(this.eqState.gains)
      : 0;
    const totalPreampDb = MOBILE_NATIVE_HEADROOM_DB + eqAutoPreampDb;
    const linearPreamp = Math.pow(10, totalPreampDb / 20);
    preamp.gain.setTargetAtTime(linearPreamp, now, 0.015);

    // 4. Wire strict single-path serial chain
    let cursor: AudioNode = source;
    if (pitchActive && this.stretchNode) {
      cursor.connect(this.stretchNode);
      cursor = this.stretchNode;
    }
    if (eqActive && this.eqFilters.length > 0) {
      cursor.connect(this.eqFilters[0]);
      cursor = this.eqFilters[this.eqFilters.length - 1];
    }

    cursor.connect(preamp);
    if (dspActive) {
      preamp.connect(limiter);
      limiter.connect(ctx.destination);
    } else {
      preamp.connect(ctx.destination);
    }
  }

  async resumeIfNeeded(): Promise<void> {
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      try {
        await this.audioCtx.resume();
      } catch {
        // Ignore autoplay policy until user gesture
      }
    }
  }

  async setSemitones(nextSemitones: number): Promise<MobileAudioEngineState> {
    const clamped = Math.max(-12, Math.min(12, Math.round(nextSemitones)));
    this.semitones = clamped;

    // Stay 100% pure native `<audio>` when both Transpose & EQ are off and context isn't open
    if (!this.isDspNeeded() && !this.initialized) {
      if (this.audioEl) {
        this.audioEl.volume = MOBILE_NATIVE_HEADROOM_GAIN;
      }
      return this.getState();
    }

    const ctxOk = await this.ensureContextInitialized();
    if (!ctxOk) return this.getState();

    if (clamped !== 0) {
      const workletOk = await this.ensureStretchWorkletReady();
      if (workletOk) {
        this.sendStretchRpc("schedule", {
          active: true,
          semitones: clamped,
          tonalityHz: 8000,
          formantSemitones: 0,
          formantCompensation: false,
        });
      }
    } else if (this.stretchReady && this.stretchNode) {
      this.sendStretchRpc("schedule", {
        active: false,
        semitones: 0,
        tonalityHz: 8000,
      });
    }

    this.rewireGraph();
    await this.resumeIfNeeded();
    return this.getState();
  }

  async setEqState(nextEq: MobileEqState): Promise<MobileAudioEngineState> {
    this.eqState = nextEq;

    // Stay 100% pure native `<audio>` when both Transpose & EQ are off and context isn't open
    if (!this.isDspNeeded() && !this.initialized) {
      if (this.audioEl) {
        this.audioEl.volume = MOBILE_NATIVE_HEADROOM_GAIN;
      }
      return this.getState();
    }

    const ctxOk = await this.ensureContextInitialized();
    if (!ctxOk) return this.getState();

    this.rewireGraph();
    await this.resumeIfNeeded();
    return this.getState();
  }

  dispose(): void {
    try {
      this.sourceNode?.disconnect();
      this.stretchNode?.disconnect();
      for (const f of this.eqFilters) f.disconnect();
      this.preampGain?.disconnect();
      this.safetyLimiter?.disconnect();
    } catch {
      // Ignore teardown errors
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.sourceNode = null;
    this.stretchNode = null;
    this.stretchReady = false;
    this.stretchLoadingPromise = null;
    this.eqFilters = [];
    this.preampGain = null;
    this.safetyLimiter = null;
    this.initialized = false;
    this.initPromise = null;
  }
}
