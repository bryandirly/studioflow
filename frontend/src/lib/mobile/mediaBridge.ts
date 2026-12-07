import { Capacitor, registerPlugin } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";

interface StudioFlowMediaNativePlugin {
  startOrUpdateMetadata(opts: {
    title: string;
    artist: string;
    album?: string;
    coverPath?: string | null;
    durationMs?: number;
    positionMs?: number;
    isPlaying: boolean;
  }): Promise<void>;
  clearNotification(): Promise<void>;
  setSystemBarAppearance(opts: {
    backgroundColor: string;
    isLight: boolean;
  }): Promise<void>;
  addListener(
    eventName: "mediaAction",
    listenerFunc: (event: {
      action: "play" | "pause" | "next" | "prev" | "seekTo";
      positionSec?: number;
    }) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const NativeMedia = Capacitor.isNativePlatform()
  ? registerPlugin<StudioFlowMediaNativePlugin>("StudioFlowMedia")
  : null;

export interface MediaActionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeekTo?: (sec: number) => void;
}

export function bindMobileMediaControls(handlers: MediaActionHandlers): () => void {
  if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
    try {
      navigator.mediaSession.setActionHandler("play", () => handlers.onPlay());
      navigator.mediaSession.setActionHandler("pause", () => handlers.onPause());
      navigator.mediaSession.setActionHandler("nexttrack", () => handlers.onNext());
      navigator.mediaSession.setActionHandler("previoustrack", () => handlers.onPrev());
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (typeof details.seekTime === "number" && handlers.onSeekTo) {
          handlers.onSeekTo(details.seekTime);
        }
      });
    } catch {
      // Partial MediaSession implementations
    }
  }

  let nativeHandle: { remove: () => Promise<void> } | null = null;
  if (NativeMedia) {
    void NativeMedia.addListener("mediaAction", ({ action, positionSec }) => {
      if (action === "play") handlers.onPlay();
      else if (action === "pause") handlers.onPause();
      else if (action === "next") handlers.onNext();
      else if (action === "prev") handlers.onPrev();
      else if (
        action === "seekTo" &&
        typeof positionSec === "number" &&
        handlers.onSeekTo
      ) {
        handlers.onSeekTo(positionSec);
      }
    })
      .then((h) => {
        nativeHandle = h;
      })
      .catch(() => {});
  }

  return () => {
    void nativeHandle?.remove().catch(() => {});
  };
}

export function syncMobileMediaMetadata(opts: {
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string | null;
  nativeCoverPath?: string | null;
  durationSec?: number;
  positionSec?: number;
  isPlaying: boolean;
}): void {
  const durationSec = Number.isFinite(opts.durationSec)
    ? Math.max(0, Number(opts.durationSec))
    : 0;
  const positionSec = Number.isFinite(opts.positionSec)
    ? Math.max(0, Math.min(durationSec || Infinity, Number(opts.positionSec)))
    : 0;

  if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
    try {
      const artwork: MediaImage[] = opts.artworkUrl
        ? [{ src: opts.artworkUrl, sizes: "320x320", type: "image/jpeg" }]
        : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: opts.title,
        artist: opts.artist,
        album: opts.album || "StudioFlow",
        artwork,
      });
      navigator.mediaSession.playbackState = opts.isPlaying ? "playing" : "paused";
      if (
        durationSec > 0 &&
        typeof navigator.mediaSession.setPositionState === "function"
      ) {
        navigator.mediaSession.setPositionState({
          duration: durationSec,
          playbackRate: 1.0,
          position: positionSec,
        });
      }
    } catch {
      // Ignore MediaSession errors
    }
  }

  if (NativeMedia) {
    void NativeMedia.startOrUpdateMetadata({
      title: opts.title,
      artist: opts.artist,
      album: opts.album || "StudioFlow",
      coverPath: opts.nativeCoverPath || "",
      durationMs: Math.round(durationSec * 1000),
      positionMs: Math.round(positionSec * 1000),
      isPlaying: opts.isPlaying,
    }).catch(() => {});
  }
}

export function stopMobileMediaService(): void {
  if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
    try {
      navigator.mediaSession.playbackState = "none";
    } catch {
      // Ignore
    }
  }
  if (NativeMedia) {
    void NativeMedia.clearNotification().catch(() => {});
  }
}

/**
 * Blend a `#RRGGBB` base surface color with an `"r, g, b"` accent tint at `alpha` (0..1)
 * and determine whether dark status-bar icons (`isLight=true`) should be used.
 */
export function blendSurfaceWithAccent(
  baseHex: string,
  accentRgb: string | null | undefined,
  alpha: number
): { hex: string; isLightSurface: boolean } {
  const cleanHex = baseHex.replace(/^#/, "");
  const br = parseInt(cleanHex.slice(0, 2), 16) || 18;
  const bg = parseInt(cleanHex.slice(2, 4), 16) || 18;
  const bb = parseInt(cleanHex.slice(4, 6), 16) || 18;

  let r = br;
  let g = bg;
  let b = bb;

  if (accentRgb && alpha > 0) {
    const nums = accentRgb.match(/\d+/g);
    if (nums && nums.length >= 3) {
      const ar = Number(nums[0]);
      const ag = Number(nums[1]);
      const ab = Number(nums[2]);
      const a = Math.max(0, Math.min(1, alpha));
      r = Math.round(br * (1 - a) + ar * a);
      g = Math.round(bg * (1 - a) + ag * a);
      b = Math.round(bb * (1 - a) + ab * a);
    }
  }

  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return { hex, isLightSurface: luminance > 0.58 };
}

/**
 * Synchronize Android status bar, navigation bar, icon contrast, and browser theme-color
 * with StudioFlow Mobile's exact top surface color (cover-adaptive tint or Dark/Light neutral).
 */
export function syncMobileSystemBars(
  resolvedThemeOrOpts:
    | "light"
    | "dark"
    | { backgroundColor: string; isLight: boolean }
): void {
  const { backgroundColor, isLight } =
    typeof resolvedThemeOrOpts === "string"
      ? {
          backgroundColor:
            resolvedThemeOrOpts === "light" ? "#EFECE6" : "#121212",
          isLight: resolvedThemeOrOpts === "light",
        }
      : resolvedThemeOrOpts;

  if (typeof document !== "undefined") {
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.appendChild(meta);
    }
    meta.content = backgroundColor;
    document.documentElement.dataset.mobileStatusBarColor = backgroundColor;
  }

  if (!Capacitor.isNativePlatform()) return;

  void StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
  void StatusBar.setBackgroundColor({ color: backgroundColor }).catch(() => {});
  void StatusBar.setStyle({ style: isLight ? Style.Light : Style.Dark }).catch(() => {});

  if (NativeMedia) {
    void NativeMedia.setSystemBarAppearance({ backgroundColor, isLight }).catch(() => {});
  }
}
