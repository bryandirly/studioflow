import { Capacitor, registerPlugin } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";

interface StudioFlowMediaNativePlugin {
  updateNowPlaying(opts: {
    title: string;
    artist: string;
    album?: string;
    isPlaying: boolean;
  }): Promise<void>;
  stopService(): Promise<void>;
  setSystemBarAppearance(opts: {
    backgroundColor: string;
    isLight: boolean;
  }): Promise<void>;
  addListener(
    eventName: "mediaAction",
    listenerFunc: (event: { action: "play" | "pause" | "next" | "prev" }) => void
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
    void NativeMedia.addListener("mediaAction", ({ action }) => {
      if (action === "play") handlers.onPlay();
      else if (action === "pause") handlers.onPause();
      else if (action === "next") handlers.onNext();
      else if (action === "prev") handlers.onPrev();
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
  isPlaying: boolean;
}): void {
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
    } catch {
      // Ignore MediaSession errors
    }
  }

  if (NativeMedia) {
    void NativeMedia.updateNowPlaying({
      title: opts.title,
      artist: opts.artist,
      album: opts.album || "StudioFlow",
      isPlaying: opts.isPlaying,
    }).catch(() => {});
  }
}

export function stopMobileMediaService(): void {
  if (NativeMedia) {
    void NativeMedia.stopService().catch(() => {});
  }
}

/**
 * Synchronize Android status bar, navigation bar, icon contrast, and browser theme-color
 * with StudioFlow Mobile's active Dark (#121212) or warm Light (#EFECE6) theme.
 */
export function syncMobileSystemBars(resolvedTheme: "light" | "dark"): void {
  const isLight = resolvedTheme === "light";
  const backgroundColor = isLight ? "#EFECE6" : "#121212";

  if (typeof document !== "undefined") {
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.appendChild(meta);
    }
    meta.content = backgroundColor;
  }

  if (!Capacitor.isNativePlatform()) return;

  void StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
  void StatusBar.setBackgroundColor({ color: backgroundColor }).catch(() => {});
  void StatusBar.setStyle({ style: isLight ? Style.Light : Style.Dark }).catch(() => {});

  if (NativeMedia) {
    void NativeMedia.setSystemBarAppearance({ backgroundColor, isLight }).catch(() => {});
  }
}
