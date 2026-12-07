/**
 * StudioFlow v1.0.8 — Offline Real-Time Stereo WSOLA AudioWorklet Pitch Engine.
 *
 * Design guarantees:
 *  1. 100% ZERO-OVERHEAD BYPASS AT `0 st`:
 *     - AudioContext & MediaElementAudioSourceNode are NEVER created until the user
 *       first requests `semitones !== 0`.
 *     - Returning to `0 st` disconnects the AudioWorklet and reconnects direct
 *       bit-transparent passthrough (`sourceNode -> audioCtx.destination`).
 *  2. LIVE MID-SONG TRANSPOSE (`-12 st` to `+12 st`):
 *     - Tempo stays 100% locked to `<audio>.currentTime` (zero drift for Lyrics & Chords).
 *     - Self-contained inline `Blob`-URL `AudioWorkletProcessor` (zero external WASM/CDN fetches).
 *     - Phase-aligned dual-tap Hann-windowed WSOLA ring-buffer shifter with cubic Hermite
 *       interpolation for smooth vocals & acoustic chords on Android Chromium WebView.
 */

const WSOLA_PITCH_WORKLET_SOURCE = `
class StudioFlowWsolaPitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: "semitones",
        defaultValue: 0,
        minValue: -12,
        maxValue: 12,
        automationRate: "k-rate",
      },
    ];
  }

  constructor() {
    super();
    this.bufSize = 16384;
    this.bufMask = this.bufSize - 1;
    this.ringL = new Float32Array(this.bufSize);
    this.ringR = new Float32Array(this.bufSize);
    this.writePos = 0;

    // ~46ms Hann grain window at 44.1-48kHz keeps musical clarity for both voice & guitar
    this.winSize = 2048;
    this.maxSeek = 160;
    this.baseDelay = this.winSize + this.maxSeek + 64;

    this.phase = 0;
    this.prevPhase0 = 0;
    this.prevPhase1 = 0.5;
    this.offset0 = 0;
    this.offset1 = 0;
    this.smoothedSemitones = 0;
  }

  readCubic(ring, pos) {
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const mask = this.bufMask;
    const xm1 = ring[(idx - 1) & mask];
    const x0 = ring[idx & mask];
    const x1 = ring[(idx + 1) & mask];
    const x2 = ring[(idx + 2) & mask];
    const c = (x1 - xm1) * 0.5;
    const v = x0 - x1;
    const w = c + v;
    const a = w + v + (x2 - x0) * 0.5;
    const bNeg = w + a;
    return (((a * frac - bNeg) * frac + c) * frac + x0);
  }

  findBestPhaseOffset(refReadPos, candCenterPos) {
    // Fast decimated cross-correlation (WSOLA alignment) at grain zero-crossing
    let bestShift = 0;
    let bestScore = -1e18;
    const mask = this.bufMask;
    const ringL = this.ringL;
    const refBase = Math.floor(refReadPos);
    const candBase = Math.floor(candCenterPos);
    const corrLen = 192;

    for (let shift = -this.maxSeek; shift <= this.maxSeek; shift += 4) {
      let score = 0;
      const cStart = candBase + shift;
      for (let k = 0; k < corrLen; k += 4) {
        score += ringL[(refBase + k) & mask] * ringL[(cStart + k) & mask];
      }
      if (score > bestScore) {
        bestScore = score;
        bestShift = shift;
      }
    }
    return bestShift;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || input.length === 0 || output.length === 0) {
      return true;
    }

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : input[0];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const len = outL.length;

    const targetSemi = parameters.semitones[0];
    // Smooth semitone transition cleanly without zipper clicks
    this.smoothedSemitones += (targetSemi - this.smoothedSemitones) * 0.35;
    if (Math.abs(targetSemi - this.smoothedSemitones) < 0.002) {
      this.smoothedSemitones = targetSemi;
    }

    const rate = Math.pow(2, this.smoothedSemitones / 12);
    const phaseInc = Math.abs(1 - rate) / this.winSize;
    const shiftUp = rate >= 1.0;

    if (Math.abs(this.smoothedSemitones) < 0.01) {
      for (let i = 0; i < len; i++) {
        const l = inL[i];
        const r = inR[i];
        this.ringL[this.writePos] = l;
        this.ringR[this.writePos] = r;
        this.writePos = (this.writePos + 1) & this.bufMask;
        outL[i] = l;
        if (outR) outR[i] = r;
      }
      return true;
    }

    const twoPi = Math.PI * 2;
    const winSize = this.winSize;
    const baseDelay = this.baseDelay;
    const ringL = this.ringL;
    const ringR = this.ringR;
    const mask = this.bufMask;

    for (let i = 0; i < len; i++) {
      ringL[this.writePos] = inL[i];
      ringR[this.writePos] = inR[i];

      this.phase += phaseInc;
      if (this.phase >= 1.0) {
        this.phase -= 1.0;
      }

      const p0 = this.phase;
      let p1 = p0 + 0.5;
      if (p1 >= 1.0) p1 -= 1.0;

      // Exact Hann crossfade weights summing to 1.0 everywhere
      const w0 = 0.5 * (1.0 - Math.cos(twoPi * p0));
      const w1 = 0.5 * (1.0 - Math.cos(twoPi * p1));

      // Delay trajectories: shrink when shifting up, grow when shifting down
      const d0 = shiftUp ? (baseDelay - p0 * winSize) : (baseDelay - winSize + p0 * winSize);
      const d1 = shiftUp ? (baseDelay - p1 * winSize) : (baseDelay - winSize + p1 * winSize);

      // Re-align phase via WSOLA correlation strictly when a tap wraps at w=0 (inaudible!)
      if (p0 < this.prevPhase0) {
        const refPos = this.writePos - d1 + this.offset1;
        const candPos = this.writePos - d0;
        this.offset0 = this.findBestPhaseOffset(refPos, candPos);
      }
      if (p1 < this.prevPhase1) {
        const refPos = this.writePos - d0 + this.offset0;
        const candPos = this.writePos - d1;
        this.offset1 = this.findBestPhaseOffset(refPos, candPos);
      }
      this.prevPhase0 = p0;
      this.prevPhase1 = p1;

      const pos0 = this.writePos - d0 + this.offset0 + this.bufSize * 2;
      const pos1 = this.writePos - d1 + this.offset1 + this.bufSize * 2;

      outL[i] = this.readCubic(ringL, pos0) * w0 + this.readCubic(ringL, pos1) * w1;
      if (outR) {
        outR[i] = this.readCubic(ringR, pos0) * w0 + this.readCubic(ringR, pos1) * w1;
      }

      this.writePos = (this.writePos + 1) & mask;
    }

    return true;
  }
}

registerProcessor("studioflow-wsola-pitch", StudioFlowWsolaPitchProcessor);
`;

export interface MobilePitchEngineState {
  initialized: boolean;
  bypassed: boolean;
  semitones: number;
  supported: boolean;
}

export class MobilePitchEngine {
  private audioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletBlobUrl: string | null = null;
  private initialized = false;
  private initPromise: Promise<boolean> | null = null;
  private routedThroughWorklet = false;
  private semitones = 0;
  private supported = true;

  attachAudioElement(el: HTMLAudioElement | null): void {
    if (this.audioEl === el) return;
    this.audioEl = el;
  }

  getState(): MobilePitchEngineState {
    return {
      initialized: this.initialized,
      bypassed: this.semitones === 0 || !this.routedThroughWorklet,
      semitones: this.semitones,
      supported: this.supported,
    };
  }

  private async ensureInitialized(): Promise<boolean> {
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
        const ctx = new AudioCtxCtor();
        if (!ctx.audioWorklet) {
          this.supported = false;
          void ctx.close().catch(() => {});
          return false;
        }

        const blob = new Blob([WSOLA_PITCH_WORKLET_SOURCE], {
          type: "application/javascript",
        });
        const blobUrl = URL.createObjectURL(blob);
        this.workletBlobUrl = blobUrl;

        await ctx.audioWorklet.addModule(blobUrl);

        const source = ctx.createMediaElementSource(this.audioEl);
        const worklet = new AudioWorkletNode(ctx, "studioflow-wsola-pitch", {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });

        this.audioCtx = ctx;
        this.sourceNode = source;
        this.workletNode = worklet;
        this.initialized = true;

        // Start in clean bypass until routed
        source.connect(ctx.destination);
        this.routedThroughWorklet = false;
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

  async resumeIfNeeded(): Promise<void> {
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      try {
        await this.audioCtx.resume();
      } catch {
        // Ignore autoplay restriction until user gesture
      }
    }
  }

  async setSemitones(nextSemitones: number): Promise<MobilePitchEngineState> {
    const clamped = Math.max(-12, Math.min(12, Math.round(nextSemitones)));
    this.semitones = clamped;

    // 0 st before any Web Audio initialization -> keep 100% pure native <audio> bypass!
    if (clamped === 0 && !this.initialized) {
      return this.getState();
    }

    if (clamped === 0 && this.initialized && this.audioCtx && this.sourceNode) {
      if (this.routedThroughWorklet && this.workletNode) {
        try {
          this.sourceNode.disconnect();
          this.workletNode.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        this.sourceNode.connect(this.audioCtx.destination);
        this.routedThroughWorklet = false;
      }
      await this.resumeIfNeeded();
      return this.getState();
    }

    // Non-zero transpose -> lazily initialize AudioWorklet WSOLA pitch shifter mid-song!
    const ok = await this.ensureInitialized();
    if (!ok || !this.audioCtx || !this.sourceNode || !this.workletNode) {
      return this.getState();
    }

    const param = this.workletNode.parameters.get("semitones");
    if (param) {
      param.setValueAtTime(clamped, this.audioCtx.currentTime);
    }

    if (!this.routedThroughWorklet) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.sourceNode.connect(this.workletNode);
      this.workletNode.connect(this.audioCtx.destination);
      this.routedThroughWorklet = true;
    }

    await this.resumeIfNeeded();
    return this.getState();
  }

  dispose(): void {
    try {
      this.sourceNode?.disconnect();
      this.workletNode?.disconnect();
    } catch {
      // Ignore
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
    this.sourceNode = null;
    this.workletNode = null;
    this.initialized = false;
    this.routedThroughWorklet = false;
    this.initPromise = null;
  }
}
