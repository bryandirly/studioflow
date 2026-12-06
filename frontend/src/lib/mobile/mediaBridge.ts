import { Capacitor, registerPlugin } from "@capacitor/core";

interface StudioFlowMediaNativePlugin {
  updateNowPlaying(opts: {
    title: string;
    artist: string;
    album?: string;
    isPlaying: boolean;
  }): Promise<void>;
  stopService(): Promise<void>;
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
