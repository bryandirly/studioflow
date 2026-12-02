"use client";

import React, { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";
import {
  AudioWaveform,
  ChevronDown,
  Download,
  FileMusic,
  Gauge,
  Heart,
  LayoutGrid,
  ListMusic,
  Loader2,
  Maximize2,
  Mic2,
  Minus,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  SquarePlay,
  Volume2,
  VolumeX,
} from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { useShortcuts } from "@/context/ShortcutsContext";
import { useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import {
  api,
  getCoverUrl,
  getStreamUrl,
  getTransposedReleaseBeaconUrl,
  getTransposedStreamUrl,
  resolveApiUrl,
} from "@/lib/api";
import { StemAudioEngine } from "@/lib/stemAudioEngine";
import { formatPreciseTime, formatTime } from "@/lib/format";
import type { RightPanelTab } from "@/components/RightPanel";
import { Tooltip } from "@/components/Tooltip";
import { ArtistLinks } from "@/components/ArtistLinks";

interface PlayerBarProps {
  rightPanelOpen: boolean;
  rightPanelTab: RightPanelTab;
  activeJobsCount: number;
  onToggleRightTab: (tab: RightPanelTab) => void;
  onToggleLike?: (trackId: string) => void;
  onSelectArtist?: (artistName: string) => void;
}

// Valid 0.5-second PCM 8-bit mono silence WAV data URI (8kHz, all 0x80 zero-amplitude samples).
// Played unmuted on a hidden loop ONLY while 6-stem Web Audio Mixer is active so Chromium keeps
// Windows 11 Quick Settings / Lock Screen SMTC controls alive while the main <audio> is muted.
function buildSilentWavBlobUrl(): string {
  const sampleRate = 8000;
  const numSamples = 4000; // 0.5s
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, numSamples, true);
  new Uint8Array(buffer, 44).fill(128); // 8-bit unsigned PCM zero-point = 128 (pure silence)
  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

export function PlayerBar({
  rightPanelOpen,
  rightPanelTab,
  activeJobsCount,
  onToggleRightTab,
  onToggleLike,
  onSelectArtist,
}: PlayerBarProps) {
  const {
    currentTrack,
    isPlaying,
    currentTime,
    duration,
    volume,
    isMuted,
    shuffle,
    repeat,
    abLoop,
    artworkPalette,
    isWaveformOpen,
    isLyricsOpen,
    isChordsOpen,
    isStemsOpen,
    isSheetOpen,
    currentStems,
    stemMixerState,
    activeStemMixerPlayback,
    transposeSemitones,
    isTransposing,
    playbackSpeed,
    toggleWaveform,
    toggleLyrics,
    toggleChords,
    toggleStems,
    toggleSheet,
    setIsTransposingState,
    stepTranspose,
    resetTranspose,
    stepPlaybackSpeed,
    resetPlaybackSpeed,
    setIsFullscreenOpen,
    setPeaks,
    registerController,
    setIsPlayingState,
    setCurrentTimeState,
    setDurationState,
    togglePlay,
    playNext,
    playPrevious,
    seekTo,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    setLoopPointA,
    setLoopPointB,
    toggleABLoop,
    clearABLoop,
    setABLoopBounds,
  } = usePlayer();
  const { resolvedTheme } = useTheme();
  const { showToast } = useToast();
  const { getShortcutLabel } = useShortcuts();

  const waveformContainerRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const smtcKeepAliveRef = useRef<HTMLAudioElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<RegionsPlugin | null>(null);
  const abLoopRef = useRef(abLoop);
  const playNextRef = useRef(playNext);
  const setABLoopBoundsRef = useRef(setABLoopBounds);
  const playbackSpeedRef = useRef(playbackSpeed);
  const transposeSemitonesRef = useRef(transposeSemitones);
  const isPlayingRef = useRef(isPlaying);
  const volumeRef = useRef(volume);
  const isMutedRef = useRef(isMuted);
  const loadedSourceKeyRef = useRef<string>("");
  const isSwappingSourceRef = useRef<boolean>(false);
  const transposeSeqRef = useRef<number>(0);
  const prevTrackIdRef = useRef<string | null>(null);
  const transposedTrackIdsRef = useRef<Set<string>>(new Set());
  const stemEngineRef = useRef<StemAudioEngine | null>(null);
  const activeStemMixerPlaybackRef = useRef<boolean>(activeStemMixerPlayback);
  const [waveformReady, setWaveformReady] = useState(false);

  abLoopRef.current = abLoop;
  playNextRef.current = playNext;
  setABLoopBoundsRef.current = setABLoopBounds;
  playbackSpeedRef.current = playbackSpeed;
  transposeSemitonesRef.current = transposeSemitones;
  isPlayingRef.current = isPlaying;
  volumeRef.current = volume;
  isMutedRef.current = isMuted;
  activeStemMixerPlaybackRef.current = activeStemMixerPlayback;

  // Initialize WaveSurfer bound to persistent <audio> (HTTP Range + Repeat/Loop logic intact)
  useEffect(() => {
    const container = waveformContainerRef.current;
    const audioEl = audioRef.current;
    if (!container || !audioEl) return;

    const regions = RegionsPlugin.create();
    const ws = WaveSurfer.create({
      container,
      media: audioEl,
      height: 44,
      barWidth: 2,
      barGap: 1.5,
      barRadius: 2,
      cursorWidth: 2,
      normalize: true,
      waveColor: "#4D4D4D",
      progressColor: artworkPalette.accentDark.color,
      cursorColor: "#FFFFFF",
      plugins: [regions],
    });

    wsRef.current = ws;
    regionsRef.current = regions;

    ws.on("ready", (dur) => {
      setWaveformReady(true);
      if (Number.isFinite(dur) && dur > 0) {
        setDurationState(dur);
      }
      try {
        const exported = ws.exportPeaks({ maxLength: 180 });
        if (exported && exported[0] && exported[0].length > 0) {
          setPeaks(Array.from(exported[0]));
        }
      } catch {
        // Non-blocking peak export
      }
    });

    ws.on("decode", (dur) => {
      if (Number.isFinite(dur) && dur > 0) {
        setDurationState(dur);
      }
    });

    regions.on("region-updated", (region) => {
      if (region.id === "ab-loop") {
        setABLoopBoundsRef.current(region.start, region.end);
      }
    });

    // ResizeObserver for crisp redraws on window resize or panel collapse/expand
    let resizeRaf = 0;
    const observer = new ResizeObserver(() => {
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      resizeRaf = window.requestAnimationFrame(() => {
        if (wsRef.current && container.clientWidth > 0) {
          wsRef.current.setOptions({ height: 44 });
        }
      });
    });
    observer.observe(container);

    const onPlay = () => {
      setIsPlayingState(true);
      if (activeStemMixerPlaybackRef.current) {
        audioEl.muted = true;
        audioEl.volume = 0;
        stemEngineRef.current?.playAt(audioEl.currentTime || 0);
      }
    };
    const onPause = () => {
      if (audioEl.ended || isSwappingSourceRef.current) return;
      setIsPlayingState(false);
      stemEngineRef.current?.pause();
    };
    const onLoadedMeta = () => {
      if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
        setDurationState(audioEl.duration);
      }
    };
    const onTimeUpdate = () => {
      const now = audioEl.currentTime;
      const loop = abLoopRef.current;
      if (
        loop.active &&
        loop.start !== null &&
        loop.end !== null &&
        loop.start < loop.end &&
        now >= loop.end
      ) {
        audioEl.currentTime = loop.start;
        if (activeStemMixerPlaybackRef.current) {
          stemEngineRef.current?.seekTo(loop.start);
        }
        try {
          wsRef.current?.setTime(loop.start);
        } catch {
          // Ignore if waveform not decoded yet
        }
        setCurrentTimeState(loop.start);
        if (audioEl.paused) {
          setIsPlayingState(true);
          void audioEl.play().catch(() => {});
        }
        return;
      }
      setCurrentTimeState(now);
    };
    const onEnded = () => {
      stemEngineRef.current?.pause();
      const loop = abLoopRef.current;
      if (
        loop.active &&
        loop.start !== null &&
        loop.end !== null &&
        loop.start < loop.end
      ) {
        audioEl.currentTime = loop.start;
        if (activeStemMixerPlaybackRef.current) {
          stemEngineRef.current?.seekTo(loop.start);
        }
        try {
          wsRef.current?.setTime(loop.start);
        } catch {
          // Ignore if waveform not decoded yet
        }
        setCurrentTimeState(loop.start);
        setIsPlayingState(true);
        void audioEl.play().catch(() => {});
        return;
      }
      playNextRef.current(true);
    };

    const onSeeked = () => {
      if (activeStemMixerPlaybackRef.current) {
        stemEngineRef.current?.seekTo(audioEl.currentTime || 0);
      }
    };

    audioEl.addEventListener("play", onPlay);
    audioEl.addEventListener("pause", onPause);
    audioEl.addEventListener("loadedmetadata", onLoadedMeta);
    audioEl.addEventListener("timeupdate", onTimeUpdate);
    audioEl.addEventListener("ended", onEnded);
    audioEl.addEventListener("seeked", onSeeked);

    registerController({
      play: () => {
        void audioEl.play().catch(() => {});
      },
      pause: () => {
        audioEl.pause();
        stemEngineRef.current?.pause();
      },
      seekTo: (seconds: number) => {
        audioEl.currentTime = seconds;
        if (activeStemMixerPlaybackRef.current) {
          stemEngineRef.current?.seekTo(seconds);
        }
        try {
          wsRef.current?.setTime(seconds);
        } catch {
          // Non-blocking cursor sync
        }
      },
      restart: () => {
        audioEl.currentTime = 0;
        if (activeStemMixerPlaybackRef.current) {
          stemEngineRef.current?.seekTo(0);
        }
        try {
          wsRef.current?.setTime(0);
        } catch {
          // Non-blocking cursor sync
        }
        setCurrentTimeState(0);
        setIsPlayingState(true);
        void audioEl.play().catch(() => {});
      },
      getCurrentTime: () => audioEl.currentTime || 0,
    });

    return () => {
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      observer.disconnect();
      registerController(null);
      audioEl.removeEventListener("play", onPlay);
      audioEl.removeEventListener("pause", onPause);
      audioEl.removeEventListener("loadedmetadata", onLoadedMeta);
      audioEl.removeEventListener("timeupdate", onTimeUpdate);
      audioEl.removeEventListener("ended", onEnded);
      audioEl.removeEventListener("seeked", onSeeked);
      ws.destroy();
      wsRef.current = null;
      regionsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-measure waveform smoothly whenever the expandable drawer opens
  useEffect(() => {
    if (!isWaveformOpen) return;
    const id = window.requestAnimationFrame(() => {
      if (wsRef.current && waveformContainerRef.current?.clientWidth) {
        wsRef.current.setOptions({ height: 44 });
      }
    });
    return () => window.cancelAnimationFrame(id);
  }, [isWaveformOpen]);

  // High-precision A-B loop check while playing
  useEffect(() => {
    if (
      !isPlaying ||
      !abLoop.active ||
      abLoop.start === null ||
      abLoop.end === null ||
      abLoop.start >= abLoop.end
    ) {
      return;
    }
    let rafId = 0;
    const tick = () => {
      const audioEl = audioRef.current;
      const loop = abLoopRef.current;
      if (
        audioEl &&
        loop.active &&
        loop.start !== null &&
        loop.end !== null &&
        loop.start < loop.end
      ) {
        if (audioEl.currentTime >= loop.end) {
          audioEl.currentTime = loop.start;
          if (activeStemMixerPlaybackRef.current) {
            stemEngineRef.current?.seekTo(loop.start);
          }
          try {
            wsRef.current?.setTime(loop.start);
          } catch {
            // Non-blocking
          }
          setCurrentTimeState(loop.start);
          if (audioEl.paused) {
            setIsPlayingState(true);
            void audioEl.play().catch(() => {});
          }
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, abLoop.active, abLoop.start, abLoop.end, setCurrentTimeState, setIsPlayingState]);

  // Load new track when currentTrack changes (always direct native <audio>, zero Web Audio double routing)
  useEffect(() => {
    const audioEl = audioRef.current;
    const ws = wsRef.current;
    if (!audioEl || !ws) return;

    regionsRef.current?.clearRegions();
    setWaveformReady(false);
    isSwappingSourceRef.current = false;

    if (!currentTrack) {
      loadedSourceKeyRef.current = "";
      setIsTransposingState(false);
      audioEl.pause();
      audioEl.removeAttribute("src");
      audioEl.load();
      ws.empty();
      return;
    }

    const originalUrl = getStreamUrl(currentTrack.id);
    const targetTrackId = currentTrack.id;
    const targetDuration = currentTrack.duration_sec;
    let cancelled = false;

    loadedSourceKeyRef.current = `${targetTrackId}:0`;
    audioEl.src = originalUrl;
    if (activeStemMixerPlaybackRef.current) {
      audioEl.volume = 0;
      audioEl.muted = true;
    } else {
      audioEl.volume = isMutedRef.current ? 0 : volumeRef.current;
      audioEl.muted = isMutedRef.current;
    }
    audioEl.preservesPitch = true;
    (audioEl as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    (audioEl as unknown as { mozPreservesPitch?: boolean }).mozPreservesPitch = true;
    audioEl.playbackRate = playbackSpeedRef.current;

    // Fetch tiny cached backend peaks (~5 KB) so WaveSurfer renders instantly without full audio decode
    void api
      .getTrackPeaks(targetTrackId)
      .then((res) => {
        if (cancelled || !wsRef.current) return;
        if (Array.isArray(res.peaks) && res.peaks.length > 0) {
          setPeaks(res.peaks);
          const dur = res.duration_sec > 0 ? res.duration_sec : targetDuration || undefined;
          void wsRef.current.load(originalUrl, [res.peaks], dur).catch(() => {});
        } else {
          void wsRef.current.load(originalUrl).catch(() => {});
        }
      })
      .catch(() => {
        if (cancelled || !wsRef.current) return;
        void wsRef.current.load(originalUrl).catch(() => {});
      });

    // If no pitch transposition is active, start playing immediately
    if (isPlayingRef.current && transposeSemitonesRef.current === 0) {
      void audioEl.play().catch(() => {});
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id]);

  // Native pitch-preserving speed control (0.50x to 1.50x) synced 100% with WaveSurfer
  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl) return;
    audioEl.preservesPitch = true;
    (audioEl as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    (audioEl as unknown as { mozPreservesPitch?: boolean }).mozPreservesPitch = true;
    audioEl.playbackRate = playbackSpeed;
  }, [playbackSpeed, currentTrack?.id]);

  // Release temporary transposed .wav files automatically on track switch & browser tab close
  useEffect(() => {
    const prevId = prevTrackIdRef.current;
    const nextId = currentTrack?.id ?? null;
    if (prevId && prevId !== nextId && transposedTrackIdsRef.current.has(prevId)) {
      transposedTrackIdsRef.current.delete(prevId);
      void api.releaseTransposedCache({ trackId: prevId }).catch(() => {});
    }
    prevTrackIdRef.current = nextId;
  }, [currentTrack?.id]);

  useEffect(() => {
    let beaconSent = false;
    const releaseOnLeave = () => {
      if (beaconSent || transposedTrackIdsRef.current.size === 0) return;
      beaconSent = true;
      transposedTrackIdsRef.current.clear();
      try {
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
          navigator.sendBeacon(getTransposedReleaseBeaconUrl());
        }
      } catch {
        // Non-blocking unload cleanup
      }
    };
    window.addEventListener("pagehide", releaseOnLeave);
    window.addEventListener("beforeunload", releaseOnLeave);
    return () => {
      window.removeEventListener("pagehide", releaseOnLeave);
      window.removeEventListener("beforeunload", releaseOnLeave);
    };
  }, []);

  // Studio-quality backend Rubber Band pitch transposition (-12..+12 semitones) with seamless source swap
  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl || !currentTrack) {
      setIsTransposingState(false);
      return;
    }

    const trackId = currentTrack.id;
    const targetKey = `${trackId}:${transposeSemitones}`;
    if (loadedSourceKeyRef.current === targetKey) {
      setIsTransposingState(false);
      return;
    }

    let cancelled = false;
    const seq = ++transposeSeqRef.current;

    const swapSourceSeamless = (nextUrl: string, keyVal: string) => {
      if (cancelled || transposeSeqRef.current !== seq) return;
      const savedTime = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
      const shouldResume = !audioEl.paused || isPlayingRef.current;

      isSwappingSourceRef.current = true;

      const onReady = () => {
        audioEl.removeEventListener("loadedmetadata", onReady);
        audioEl.removeEventListener("canplay", onReady);
        audioEl.removeEventListener("error", onErr);
        if (cancelled || transposeSeqRef.current !== seq) {
          isSwappingSourceRef.current = false;
          return;
        }
        const dur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
        const clampedTime = dur > 0 ? Math.min(savedTime, Math.max(0, dur - 0.05)) : savedTime;
        audioEl.preservesPitch = true;
        (audioEl as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
        (audioEl as unknown as { mozPreservesPitch?: boolean }).mozPreservesPitch = true;
        audioEl.playbackRate = playbackSpeedRef.current;
        if (activeStemMixerPlaybackRef.current) {
          audioEl.volume = 0;
          audioEl.muted = true;
        } else {
          audioEl.volume = isMutedRef.current ? 0 : volumeRef.current;
          audioEl.muted = isMutedRef.current;
        }
        audioEl.currentTime = clampedTime;
        try {
          wsRef.current?.setTime(clampedTime);
        } catch {
          // Non-blocking cursor sync
        }
        loadedSourceKeyRef.current = keyVal;
        isSwappingSourceRef.current = false;
        if (shouldResume) {
          setIsPlayingState(true);
          void audioEl.play().catch(() => {});
          if (activeStemMixerPlaybackRef.current) {
            stemEngineRef.current?.playAt(clampedTime);
          }
        } else if (activeStemMixerPlaybackRef.current) {
          stemEngineRef.current?.seekTo(clampedTime);
        }
        // Session-only temporary .wav cache cleanup once <audio> has switched cleanly
        if (keyVal.endsWith(":0")) {
          if (transposedTrackIdsRef.current.has(trackId)) {
            transposedTrackIdsRef.current.delete(trackId);
            void api.releaseTransposedCache({ trackId }).catch(() => {});
          }
        } else {
          void api
            .releaseTransposedCache({ trackId, keepSemitones: transposeSemitones })
            .catch(() => {});
        }
      };

      const onErr = () => {
        audioEl.removeEventListener("loadedmetadata", onReady);
        audioEl.removeEventListener("canplay", onReady);
        audioEl.removeEventListener("error", onErr);
        isSwappingSourceRef.current = false;
      };

      audioEl.addEventListener("loadedmetadata", onReady);
      audioEl.addEventListener("canplay", onReady);
      audioEl.addEventListener("error", onErr);
      audioEl.src = nextUrl;
      audioEl.load();
    };

    if (transposeSemitones === 0) {
      setIsTransposingState(false);
      swapSourceSeamless(getStreamUrl(trackId), targetKey);
      return () => {
        cancelled = true;
      };
    }

    setIsTransposingState(true);
    const debounceId = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await api.prepareTransposedAudio(trackId, transposeSemitones);
          if (cancelled || transposeSeqRef.current !== seq) return;
          transposedTrackIdsRef.current.add(trackId);
          const nextUrl =
            resolveApiUrl(res.stream_url) ??
            getTransposedStreamUrl(trackId, transposeSemitones);
          swapSourceSeamless(nextUrl, targetKey);
        } catch (err) {
          if (!cancelled && transposeSeqRef.current === seq) {
            showToast(
              err instanceof Error
                ? err.message
                : "Could not render transposed audio.",
              "error"
            );
          }
        } finally {
          if (!cancelled && transposeSeqRef.current === seq) {
            setIsTransposingState(false);
          }
        }
      })();
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(debounceId);
    };
  }, [currentTrack?.id, transposeSemitones, setIsPlayingState, setIsTransposingState, showToast]);

  // Initialize & dispose synchronized 6-Stem Web Audio Engine
  useEffect(() => {
    const engine = new StemAudioEngine();
    stemEngineRef.current = engine;
    return () => {
      engine.dispose();
      stemEngineRef.current = null;
    };
  }, []);

  // Lazy 6-stem Web Audio handoff: only attach stem streams while Mixer is active,
  // and immediately unload/abort all 6 streams when disengaged (eliminates socket starvation on Re-separate)
  useEffect(() => {
    const audioEl = audioRef.current;
    const engine = stemEngineRef.current;
    if (!audioEl || !engine) return;

    const canRunMixer = Boolean(
      activeStemMixerPlayback &&
        currentTrack &&
        currentStems &&
        currentStems.track_id === currentTrack.id &&
        currentStems.status === "completed" &&
        currentStems.stems.length > 0
    );

    if (canRunMixer && currentTrack && currentStems) {
      audioEl.muted = true;
      audioEl.volume = 0;
      const versionTag = currentStems.updated_at ?? currentStems.created_at ?? "";
      engine.loadStems(currentTrack.id, currentStems.stems, versionTag);
      engine.setPlaybackRate(playbackSpeedRef.current);
      engine.applyMix(stemMixerState, volumeRef.current, isMutedRef.current);
      if (!audioEl.paused || isPlayingRef.current) {
        engine.playAt(audioEl.currentTime || 0);
      } else {
        engine.seekTo(audioEl.currentTime || 0);
      }
    } else {
      engine.unload();
      audioEl.muted = isMutedRef.current;
      audioEl.volume = isMutedRef.current ? 0 : volumeRef.current;
      if (isPlayingRef.current && audioEl.paused && audioEl.src) {
        void audioEl.play().catch(() => {});
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeStemMixerPlayback,
    currentTrack?.id,
    currentStems?.status,
    currentStems?.stems.length,
    currentStems?.updated_at,
  ]);

  // Apply zero-click per-stem Volume / Mute / Solo and Master Volume to StemAudioEngine
  useEffect(() => {
    stemEngineRef.current?.applyMix(stemMixerState, volume, isMuted);
  }, [stemMixerState, volume, isMuted]);

  // Keep all 6 stems locked to native pitch-preserving playbackSpeed
  useEffect(() => {
    stemEngineRef.current?.setPlaybackRate(playbackSpeed);
  }, [playbackSpeed]);

  // Periodic < 25ms drift & dry-audio mute guard while 6-stem mixer playback is active
  useEffect(() => {
    if (!activeStemMixerPlayback || !isPlaying) return;
    const id = window.setInterval(() => {
      const audioEl = audioRef.current;
      if (audioEl) {
        if (!audioEl.muted || audioEl.volume !== 0) {
          audioEl.muted = true;
          audioEl.volume = 0;
        }
        if (!audioEl.paused) {
          stemEngineRef.current?.syncDrift(audioEl.currentTime || 0);
        }
      }
    }, 400);
    return () => window.clearInterval(id);
  }, [activeStemMixerPlayback, isPlaying]);

  // Sync volume & mute to master audio element (kept muted when 6-stem mixer is producing audio)
  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl) return;
    if (activeStemMixerPlayback) {
      audioEl.volume = 0;
      audioEl.muted = true;
    } else {
      audioEl.volume = isMuted ? 0 : volume;
      audioEl.muted = isMuted;
    }
  }, [volume, isMuted, activeStemMixerPlayback]);

  // Keep Chromium's Windows 11 SMTC media session alive while 6-stem Web Audio Mixer is playing
  useEffect(() => {
    const keepAlive = smtcKeepAliveRef.current;
    if (!keepAlive) return;
    const blobUrl = buildSilentWavBlobUrl();
    keepAlive.src = blobUrl;
    keepAlive.loop = true;
    keepAlive.muted = false;
    keepAlive.volume = 1;
    return () => {
      keepAlive.pause();
      keepAlive.removeAttribute("src");
      URL.revokeObjectURL(blobUrl);
    };
  }, []);

  useEffect(() => {
    const keepAlive = smtcKeepAliveRef.current;
    if (!keepAlive) return;
    if (activeStemMixerPlayback && isPlaying) {
      keepAlive.muted = false;
      keepAlive.volume = 1;
      void keepAlive.play().catch(() => {});
    } else if (!keepAlive.paused) {
      keepAlive.pause();
    }
  }, [activeStemMixerPlayback, isPlaying]);

  // Render A-B Loop region & marker on WaveSurfer (cover-adaptive tint)
  useEffect(() => {
    const regions = regionsRef.current;
    if (!regions) return;

    regions.clearRegions();
    if (!currentTrack) return;

    const activeAccent =
      resolvedTheme === "light"
        ? artworkPalette.accentLight
        : artworkPalette.accentDark;

    if (abLoop.start !== null && abLoop.end !== null && abLoop.end > abLoop.start) {
      regions.addRegion({
        id: "ab-loop",
        start: abLoop.start,
        end: abLoop.end,
        color: abLoop.active
          ? `rgba(${activeAccent.rgb}, 0.34)`
          : "rgba(179, 179, 179, 0.22)",
        drag: true,
        resize: true,
      });
    } else if (abLoop.start !== null) {
      regions.addRegion({
        id: "ab-start-marker",
        start: abLoop.start,
        color: `rgba(${activeAccent.rgb}, 0.88)`,
        drag: false,
        resize: false,
      });
    }
  }, [
    abLoop.start,
    abLoop.end,
    abLoop.active,
    currentTrack,
    waveformReady,
    artworkPalette,
    resolvedTheme,
  ]);

  const cover = currentTrack ? getCoverUrl(currentTrack) : null;
  const totalDuration = duration || currentTrack?.duration_sec || 0;
  const progressPct =
    totalDuration > 0 ? Math.min(100, Math.max(0, (currentTime / totalDuration) * 100)) : 0;
  const hasLoopBounds = abLoop.start !== null && abLoop.end !== null;
  const loopStartPct =
    totalDuration > 0 && abLoop.start !== null ? (abLoop.start / totalDuration) * 100 : 0;
  const loopWidthPct =
    totalDuration > 0 && abLoop.start !== null && abLoop.end !== null
      ? Math.max(0.5, ((abLoop.end - abLoop.start) / totalDuration) * 100)
      : 0;
  const effectiveVolume = isMuted ? 0 : volume;

  const repeatTooltip =
    repeat === "off"
      ? "Enable repeat"
      : repeat === "all"
        ? "Enable repeat one"
        : "Disable repeat";

  const handleSeekBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!currentTrack || totalDuration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(ratio * totalDuration);
  };

  // Keep WaveSurfer waveform bar contrast & cover-adaptive progressColor aligned with active theme
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws) return;
    if (resolvedTheme === "light") {
      ws.setOptions({
        waveColor: "#C8C1B6",
        progressColor: artworkPalette.accentLight.color,
        cursorColor: "#1C1B18",
      });
    } else {
      ws.setOptions({
        waveColor: "#4D4D4D",
        progressColor: artworkPalette.accentDark.color,
        cursorColor: "#FFFFFF",
      });
    }
  }, [resolvedTheme, artworkPalette]);

  return (
    <footer className="shrink-0 bg-[var(--bg-base)] px-2 pb-2 pt-0.5">
      <audio ref={audioRef} crossOrigin="anonymous" preload="metadata" className="hidden" />
      <audio ref={smtcKeepAliveRef} aria-hidden="true" className="hidden" />

      {/* Expandable Practice Drawer: WaveSurfer + A-B Loop + Pitch Transpose + Speed */}
      <div
        className={`overflow-hidden transition-[max-height,opacity,margin] duration-200 ${
          isWaveformOpen
            ? "mb-1.5 max-h-[240px] opacity-100"
            : "pointer-events-none mb-0 max-h-0 opacity-0"
        }`}
      >
        <div className="marble-panel rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-panel)] px-4 py-2.5 shadow-[var(--panel-shadow)]">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <AudioWaveform className="h-4 w-4 text-[var(--accent-text)]" />
              <span className="text-xs font-bold text-[var(--text-primary)]">
                Practice Deck
              </span>
              {isTransposing && (
                <span className="adaptive-accent-soft inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Tuning pitch...
                </span>
              )}
              {(abLoop.start !== null || abLoop.end !== null) && (
                <span className="adaptive-accent rounded-full border border-[var(--accent-border)] px-2.5 py-0.5 text-[11px] font-semibold tabular-nums">
                  A: {formatPreciseTime(abLoop.start)}
                  {hasLoopBounds ? ` – B: ${formatPreciseTime(abLoop.end)}` : " – ..."}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Real-Time Pitch Transpose (-12 to +12 semitones) */}
              <div className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5">
                <span className="hidden items-center gap-1 pl-2 pr-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-subdued)] sm:inline-flex">
                  <SlidersHorizontal className="h-3 w-3 text-[var(--accent-text)]" />
                  Pitch
                </span>
                <Tooltip content="Transpose down (-1 semitone)">
                  <button
                    type="button"
                    disabled={transposeSemitones <= -12}
                    onClick={() => stepTranspose(-1)}
                    aria-label="Transpose down"
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-35"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                </Tooltip>
                <Tooltip content="Reset pitch (0 semitones)">
                  <button
                    type="button"
                    onClick={resetTranspose}
                    aria-label="Reset pitch"
                    className={`min-w-[44px] rounded-full px-1.5 py-0.5 text-center text-[11px] font-semibold tabular-nums transition-colors ${
                      transposeSemitones !== 0
                        ? "adaptive-accent"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {transposeSemitones > 0
                      ? `+${transposeSemitones}`
                      : transposeSemitones}{" "}
                    st
                  </button>
                </Tooltip>
                <Tooltip content="Transpose up (+1 semitone)">
                  <button
                    type="button"
                    disabled={transposeSemitones >= 12}
                    onClick={() => stepTranspose(1)}
                    aria-label="Transpose up"
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-35"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </Tooltip>
              </div>

              {/* Real-Time Pitch-Preserving Speed (0.50x to 1.50x) */}
              <div className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5">
                <span className="hidden items-center gap-1 pl-2 pr-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-subdued)] sm:inline-flex">
                  <Gauge className="h-3 w-3 text-[var(--accent-text)]" />
                  Speed
                </span>
                <Tooltip content="Playback speed slower (-0.05x)">
                  <button
                    type="button"
                    disabled={playbackSpeed <= 0.5}
                    onClick={() => stepPlaybackSpeed(-0.05)}
                    aria-label="Decrease playback speed"
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-35"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                </Tooltip>
                <Tooltip content="Playback speed (click to reset to 1.00x)">
                  <button
                    type="button"
                    onClick={resetPlaybackSpeed}
                    aria-label="Reset playback speed"
                    className={`min-w-[46px] rounded-full px-1.5 py-0.5 text-center text-[11px] font-semibold tabular-nums transition-colors ${
                      Math.abs(playbackSpeed - 1) > 0.001
                        ? "adaptive-accent"
                        : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {playbackSpeed.toFixed(2)}x
                  </button>
                </Tooltip>
                <Tooltip content="Playback speed faster (+0.05x)">
                  <button
                    type="button"
                    disabled={playbackSpeed >= 1.5}
                    onClick={() => stepPlaybackSpeed(0.05)}
                    aria-label="Increase playback speed"
                    className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-35"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </Tooltip>
              </div>

              {/* A-B Loop Controls */}
              <div className="flex flex-wrap items-center gap-1.5">
                <Tooltip content="Set loop start point (A)">
                  <button
                    type="button"
                    disabled={!currentTrack}
                    onClick={setLoopPointA}
                    className="rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    Set A
                  </button>
                </Tooltip>
                <Tooltip content="Set loop end point (B)">
                  <button
                    type="button"
                    disabled={!currentTrack}
                    onClick={setLoopPointB}
                    className="rounded-full bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    Set B
                  </button>
                </Tooltip>
                <Tooltip
                  content={abLoop.active ? "Disable A-B loop" : "Enable A-B loop"}
                  shortcut={getShortcutLabel("toggleABLoop")}
                >
                  <button
                    type="button"
                    disabled={!currentTrack}
                    onClick={toggleABLoop}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors disabled:opacity-40 ${
                      abLoop.active
                        ? "adaptive-accent border border-[var(--accent-border)]"
                        : "bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    Loop A-B
                  </button>
                </Tooltip>
                {(abLoop.start !== null || abLoop.end !== null) && (
                  <Tooltip content="Clear A-B loop">
                    <button
                      type="button"
                      onClick={clearABLoop}
                      aria-label="Clear A-B Loop"
                      className="rounded-full p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                )}
                <Tooltip content="Hide Practice Deck">
                  <button
                    type="button"
                    onClick={toggleWaveform}
                    aria-label="Hide waveform drawer"
                    className="ml-0.5 rounded-full p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </button>
                </Tooltip>
              </div>
            </div>
          </div>

          <div className="relative overflow-hidden rounded-xl border border-[var(--border-panel)] bg-[var(--bg-elevated)] px-2.5 py-1">
            <div ref={waveformContainerRef} className="w-full cursor-pointer" />
            {!currentTrack && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-[var(--text-subdued)]">
                Select a track to display interactive waveform
              </div>
            )}
          </div>
        </div>
      </div>

      {/* StudioFlow Floating Docked Playback Capsule */}
      <div className="marble-panel rounded-2xl border border-[var(--border-panel)] bg-[var(--bg-panel)] px-3 py-2.5 shadow-[var(--panel-shadow)] sm:px-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 md:grid-cols-[minmax(180px,28%)_minmax(280px,42%)_minmax(190px,30%)]">
          {/* LEFT: 52x52 Cover Art + Title/Artist */}
          <div className="flex min-w-0 items-center gap-3">
            <Tooltip content="Now Playing view">
              <button
                type="button"
                onClick={() => onToggleRightTab("now_playing")}
                aria-label="Open Now Playing view"
                className="group relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-panel)] bg-[var(--bg-card)] sm:h-13 sm:w-13"
              >
                {cover ? (
                  <img
                    src={cover}
                    alt={currentTrack?.title ?? "Cover"}
                    className="h-full w-full object-cover transition-transform group-hover:scale-105"
                  />
                ) : (
                  <Music className="h-5 w-5 text-[var(--text-subdued)]" />
                )}
              </button>
            </Tooltip>

            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => onToggleRightTab("now_playing")}
                className="block max-w-full truncate text-left text-sm font-semibold text-[var(--text-primary)] hover:underline"
              >
                {currentTrack ? currentTrack.title : "No track playing"}
              </button>
              {currentTrack ? (
                <ArtistLinks
                  artist={currentTrack.artist}
                  onSelectArtist={onSelectArtist}
                  className="text-xs text-[var(--text-secondary)]"
                />
              ) : (
                <p className="truncate text-xs text-[var(--text-secondary)]">
                  Upload or import audio to start
                </p>
              )}
            </div>

            {currentTrack && onToggleLike && (
              <Tooltip
                content={
                  currentTrack.is_liked
                    ? "Remove from Liked Songs"
                    : "Save to Liked Songs"
                }
              >
                <button
                  type="button"
                  onClick={() => onToggleLike(currentTrack.id)}
                  aria-label={
                    currentTrack.is_liked
                      ? "Remove from Liked Songs"
                      : "Save to Liked Songs"
                  }
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
                    currentTrack.is_liked
                      ? "text-rose-500 hover:bg-rose-500/10"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Heart
                    className={`h-4 w-4 ${currentTrack.is_liked ? "fill-current" : ""}`}
                  />
                </button>
              </Tooltip>
            )}
          </div>

          {/* CENTER (Desktop/Tablet): Transport + Slim Pill Seekbar */}
          <div className="hidden min-w-0 flex-col items-center gap-1.5 md:flex">
            {/* Transport Buttons */}
            <div className="flex items-center gap-3">
              <Tooltip content={shuffle ? "Disable shuffle" : "Enable shuffle"}>
                <button
                  type="button"
                  onClick={toggleShuffle}
                  aria-label="Toggle shuffle"
                  className={`relative rounded-full p-1.5 transition-colors ${
                    shuffle
                      ? "text-[var(--accent-text)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Shuffle className="h-4 w-4" />
                  {shuffle && (
                    <span className="absolute bottom-0 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-[var(--accent-text)]" />
                  )}
                </button>
              </Tooltip>

              <Tooltip content="Previous" shortcut={getShortcutLabel("prevTrack")}>
                <button
                  type="button"
                  disabled={!currentTrack}
                  onClick={playPrevious}
                  aria-label="Previous track"
                  className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-35"
                >
                  <SkipBack className="h-4 w-4 fill-current" />
                </button>
              </Tooltip>

              <Tooltip content={isPlaying ? "Pause" : "Play"} shortcut={getShortcutLabel("playPause")}>
                <button
                  type="button"
                  disabled={!currentTrack}
                  onClick={togglePlay}
                  aria-label={isPlaying ? "Pause" : "Play"}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)] shadow-md transition-transform hover:scale-105 disabled:opacity-40"
                >
                  {isPlaying ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                  )}
                </button>
              </Tooltip>

              <Tooltip content="Next" shortcut={getShortcutLabel("nextTrack")}>
                <button
                  type="button"
                  disabled={!currentTrack}
                  onClick={() => playNext(false)}
                  aria-label="Next track"
                  className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-35"
                >
                  <SkipForward className="h-4 w-4 fill-current" />
                </button>
              </Tooltip>

              <Tooltip content={repeatTooltip}>
                <button
                  type="button"
                  onClick={cycleRepeat}
                  aria-label={repeatTooltip}
                  className={`relative rounded-full p-1.5 transition-colors ${
                    repeat !== "off"
                      ? "text-[var(--accent-text)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {repeat === "one" ? (
                    <Repeat1 className="h-4 w-4" />
                  ) : (
                    <Repeat className="h-4 w-4" />
                  )}
                  {repeat !== "off" && (
                    <span className="absolute bottom-0 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-[var(--accent-text)]" />
                  )}
                </button>
              </Tooltip>
            </div>

            {/* Slim Pill Seekbar */}
            <div className="flex w-full max-w-[540px] items-center gap-2.5">
              <span className="w-9 text-right text-[11px] tabular-nums text-[var(--text-secondary)]">
                {formatTime(currentTime)}
              </span>

              <div
                onClick={handleSeekBarClick}
                role="slider"
                aria-label="Seek audio position"
                aria-valuemin={0}
                aria-valuemax={Math.round(totalDuration)}
                aria-valuenow={Math.round(currentTime)}
                tabIndex={0}
                className="group relative flex h-4 flex-1 cursor-pointer items-center"
              >
                <div className="relative h-1 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                  {hasLoopBounds && (
                    <div
                      className="absolute inset-y-0 bg-[var(--accent-color)]/45"
                      style={{
                        left: `${loopStartPct}%`,
                        width: `${loopWidthPct}%`,
                      }}
                    />
                  )}
                  <div
                    className="h-full rounded-full bg-[var(--text-primary)] transition-colors group-hover:bg-[var(--accent-text)]"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div
                  className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--text-primary)] opacity-0 shadow transition-opacity group-hover:opacity-100"
                  style={{ left: `${progressPct}%` }}
                />
              </div>

              <span className="w-9 text-[11px] tabular-nums text-[var(--text-secondary)]">
                {formatTime(totalDuration)}
              </span>
            </div>
          </div>

          {/* RIGHT: Segmented Studio Tool Dock Cluster + Volume + Fullscreen */}
          <div className="flex items-center justify-end gap-1.5">
            {/* Mobile Inline Play + Next */}
            <div className="flex items-center gap-1 md:hidden">
              <Tooltip content={isPlaying ? "Pause" : "Play"} shortcut="Space">
                <button
                  type="button"
                  disabled={!currentTrack}
                  onClick={togglePlay}
                  aria-label={isPlaying ? "Pause" : "Play"}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--pill-primary-bg)] text-[var(--pill-primary-fg)] disabled:opacity-40"
                >
                  {isPlaying ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 translate-x-[1px] fill-current" />
                  )}
                </button>
              </Tooltip>
              <Tooltip content="Next">
                <button
                  type="button"
                  disabled={!currentTrack}
                  onClick={() => playNext(false)}
                  aria-label="Next track"
                  className="rounded-full p-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35"
                >
                  <SkipForward className="h-4 w-4 fill-current" />
                </button>
              </Tooltip>
            </div>

            {/* Active Transpose / Speed Modifier Pills */}
            {(transposeSemitones !== 0 || Math.abs(playbackSpeed - 1) > 0.001) && (
              <div className="hidden items-center gap-1 md:flex">
                {transposeSemitones !== 0 && (
                  <Tooltip
                    content={
                      isTransposing
                        ? "Tuning pitch via Rubber Band..."
                        : "Active pitch transpose (click to reset to 0)"
                    }
                  >
                    <button
                      type="button"
                      onClick={resetTranspose}
                      className="adaptive-accent inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums"
                    >
                      {isTransposing && (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      )}
                      {transposeSemitones > 0
                        ? `+${transposeSemitones}`
                        : transposeSemitones}
                      st
                    </button>
                  </Tooltip>
                )}
                {Math.abs(playbackSpeed - 1) > 0.001 && (
                  <Tooltip content="Active playback speed (click to reset to 1.00x)">
                    <button
                      type="button"
                      onClick={resetPlaybackSpeed}
                      className="adaptive-accent rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums"
                    >
                      {playbackSpeed.toFixed(2)}x
                    </button>
                  </Tooltip>
                )}
              </div>
            )}

            {/* Segmented Musician Tool Cluster */}
            <div className="flex items-center gap-0.5 rounded-full border border-[var(--border-panel)] bg-[var(--bg-elevated)] p-0.5">
              <Tooltip content={isChordsOpen ? "Hide Chords" : "Show Chords"}>
                <button
                  type="button"
                  onClick={toggleChords}
                  aria-label={isChordsOpen ? "Hide Chords" : "Show Chords"}
                  className={`relative rounded-full p-1.5 transition-colors ${
                    isChordsOpen
                      ? "adaptive-accent"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
              </Tooltip>

              <Tooltip content={isLyricsOpen ? "Hide lyrics" : "Show lyrics"}>
                <button
                  type="button"
                  onClick={toggleLyrics}
                  aria-label={isLyricsOpen ? "Hide lyrics" : "Show lyrics"}
                  className={`relative rounded-full p-1.5 transition-colors ${
                    isLyricsOpen
                      ? "adaptive-accent"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Mic2 className="h-3.5 w-3.5" />
                </button>
              </Tooltip>

              <Tooltip content="Stem Mixer">
                <button
                  type="button"
                  onClick={toggleStems}
                  aria-label={isStemsOpen ? "Hide Stem Mixer" : "Show Stem Mixer"}
                  className={`relative rounded-full p-1.5 transition-colors ${
                    isStemsOpen
                      ? "adaptive-accent"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  {activeStemMixerPlayback && !isStemsOpen && (
                    <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-text)]" />
                  )}
                </button>
              </Tooltip>

              <Tooltip content="Sheet Music">
                <button
                  type="button"
                  onClick={toggleSheet}
                  aria-label={isSheetOpen ? "Hide Sheet Music" : "Show Sheet Music"}
                  className={`relative rounded-full p-1.5 transition-colors ${
                    isSheetOpen
                      ? "adaptive-accent"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <FileMusic className="h-3.5 w-3.5" />
                </button>
              </Tooltip>

              <Tooltip content={isWaveformOpen ? "Hide Practice Deck" : "Show Waveform, Pitch & Speed"}>
                <button
                  type="button"
                  onClick={toggleWaveform}
                  aria-label={isWaveformOpen ? "Hide Waveform" : "Show Waveform"}
                  className={`relative rounded-full p-1.5 transition-colors ${
                    isWaveformOpen ||
                    abLoop.active ||
                    transposeSemitones !== 0 ||
                    Math.abs(playbackSpeed - 1) > 0.001
                      ? "adaptive-accent"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <AudioWaveform className="h-3.5 w-3.5" />
                </button>
              </Tooltip>

              <Tooltip content="Now Playing view" className="hidden sm:inline-flex">
                <button
                  type="button"
                  onClick={() => onToggleRightTab("now_playing")}
                  aria-label="Now Playing view"
                  className={`relative rounded-full p-1.5 transition-colors ${
                    rightPanelOpen && rightPanelTab === "now_playing"
                      ? "adaptive-accent"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <SquarePlay className="h-3.5 w-3.5" />
                </button>
              </Tooltip>

              <Tooltip content="Queue">
                <button
                  type="button"
                  onClick={() => onToggleRightTab("queue")}
                  aria-label="Queue"
                  className={`relative rounded-full p-1.5 transition-colors ${
                    rightPanelOpen && rightPanelTab === "queue"
                      ? "adaptive-accent"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <ListMusic className="h-3.5 w-3.5" />
                </button>
              </Tooltip>

              <Tooltip content="Downloads & Jobs" className="hidden lg:inline-flex">
                <button
                  type="button"
                  onClick={() => onToggleRightTab("downloads")}
                  aria-label="Downloads and Jobs"
                  className={`relative rounded-full p-1.5 transition-colors ${
                    rightPanelOpen && rightPanelTab === "downloads"
                      ? "adaptive-accent"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Download className="h-3.5 w-3.5" />
                  {activeJobsCount > 0 && (
                    <span className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-[var(--accent-text)]" />
                  )}
                </button>
              </Tooltip>
            </div>

            {/* Volume Control (Desktop) */}
            <div className="hidden items-center gap-1.5 xl:flex">
              <Tooltip
                content={isMuted || effectiveVolume === 0 ? "Unmute" : "Mute"}
                shortcut={getShortcutLabel("toggleMute")}
              >
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? "Unmute" : "Mute"}
                  className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  {effectiveVolume === 0 ? (
                    <VolumeX className="h-4 w-4" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
              </Tooltip>

              <div className="group relative flex h-4 w-20 items-center">
                <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                  <div
                    className="h-full rounded-full bg-[var(--text-primary)] transition-colors group-hover:bg-[var(--accent-text)]"
                    style={{ width: `${effectiveVolume * 100}%` }}
                  />
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={effectiveVolume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  aria-label="Volume"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </div>
            </div>

            {/* Full-Screen Expand Button */}
            <Tooltip
              content="Expand Now Playing"
              shortcut={getShortcutLabel("toggleFullscreen")}
            >
              <button
                type="button"
                disabled={!currentTrack}
                onClick={() => setIsFullscreenOpen(true)}
                aria-label="Expand Now Playing"
                className="rounded-full p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
              >
                <Maximize2 className="h-4 w-4" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Mobile Compact Slim Seekbar (< 768px) */}
        <div className="mt-2 flex items-center gap-2 md:hidden">
          <span className="w-8 text-right text-[10px] tabular-nums text-[var(--text-secondary)]">
            {formatTime(currentTime)}
          </span>
          <div
            onClick={handleSeekBarClick}
            className="relative flex h-3 flex-1 cursor-pointer items-center"
          >
            <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
              <div
                className="h-full rounded-full bg-[var(--accent-text)]"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
          <span className="w-8 text-[10px] tabular-nums text-[var(--text-secondary)]">
            {formatTime(totalDuration)}
          </span>
        </div>
      </div>
    </footer>
  );
}
