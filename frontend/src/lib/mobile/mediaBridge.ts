import { Capacitor, registerPlugin } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";

interface StudioFlowMediaNativePlugin {
  startOrUpdateMetadata(opts: {
    title: string;
    artist: string;
    album?: string;
    coverPath?: string | null;
    coverBase64?: string | null;
    durationMs?: number;
    positionMs?: number;
    isPlaying: boolean;
    isLiked?: boolean;
    shuffle?: boolean;
  }): Promise<void>;
  clearNotification(): Promise<void>;
  setSystemBarAppearance(opts: {
    statusBarColor: string;
    isLightStatus: boolean;
    navBarColor: string;
    isLightNav: boolean;
    backgroundColor?: string;
    isLight?: boolean;
  }): Promise<void>;
  addListener(
    eventName: "mediaAction",
    listenerFunc: (event: {
      action:
        | "play"
        | "pause"
        | "next"
        | "prev"
        | "seekTo"
        | "toggleLike"
        | "toggleShuffle";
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
  onToggleLike?: () => void;
  onToggleShuffle?: () => void;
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
      else if (action === "toggleLike") handlers.onToggleLike?.();
      else if (action === "toggleShuffle") handlers.onToggleShuffle?.();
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
  coverBase64?: string | null;
  durationSec?: number;
  positionSec?: number;
  isPlaying: boolean;
  isLiked?: boolean;
  shuffle?: boolean;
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
        ? [{ src: opts.artworkUrl, sizes: "512x512", type: "image/jpeg" }]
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
          playbackRate: opts.isPlaying ? 1.0 : 0.0,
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
      coverBase64: opts.coverBase64 || "",
      durationMs: Math.round(durationSec * 1000),
      positionMs: Math.round(positionSec * 1000),
      isPlaying: opts.isPlaying,
      isLiked: Boolean(opts.isLiked),
      shuffle: Boolean(opts.shuffle),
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

export interface MobileSystemBarOptions {
  statusBarColor: string;
  isLightStatus: boolean;
  navBarColor: string;
  isLightNav: boolean;
}

/**
 * Synchronize Android status bar & navigation bar independently so the top status bar
 * blends with the cover-adaptive header tint while the bottom gesture bar ALWAYS matches
 * the opaque bottom navigation bar / Now Playing bottom surface (zero cover-color bleed).
 */
export function syncMobileSystemBars(
  resolvedThemeOrOpts: "light" | "dark" | MobileSystemBarOptions
): void {
  const opts: MobileSystemBarOptions =
    typeof resolvedThemeOrOpts === "string"
      ? {
          statusBarColor: resolvedThemeOrOpts === "light" ? "#EFECE6" : "#121212",
          isLightStatus: resolvedThemeOrOpts === "light",
          navBarColor: resolvedThemeOrOpts === "light" ? "#EFECE6" : "#121212",
          isLightNav: resolvedThemeOrOpts === "light",
        }
      : resolvedThemeOrOpts;

  if (typeof document !== "undefined") {
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.appendChild(meta);
    }
    meta.content = opts.statusBarColor;
    document.documentElement.dataset.mobileStatusBarColor = opts.statusBarColor;
    document.documentElement.dataset.mobileNavBarColor = opts.navBarColor;
  }

  if (!Capacitor.isNativePlatform()) return;

  void StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
  void StatusBar.setBackgroundColor({ color: opts.statusBarColor }).catch(() => {});
  void StatusBar.setStyle({
    style: opts.isLightStatus ? Style.Light : Style.Dark,
  }).catch(() => {});

  if (NativeMedia) {
    void NativeMedia.setSystemBarAppearance({
      statusBarColor: opts.statusBarColor,
      isLightStatus: opts.isLightStatus,
      navBarColor: opts.navBarColor,
      isLightNav: opts.isLightNav,
      backgroundColor: opts.statusBarColor,
      isLight: opts.isLightStatus,
    }).catch(() => {});
  }
}
