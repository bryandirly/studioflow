"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

export type ShortcutAction =
  | "playPause"
  | "seekBackward"
  | "seekForward"
  | "nextTrack"
  | "prevTrack"
  | "toggleFullscreen"
  | "toggleABLoop"
  | "toggleMute"
  | "volumeUp"
  | "volumeDown";

export type ShortcutMap = Record<ShortcutAction, string>;

export interface ShortcutMeta {
  action: ShortcutAction;
  label: string;
  description: string;
}

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  playPause: "Space",
  seekBackward: "ArrowLeft",
  seekForward: "ArrowRight",
  nextTrack: "Shift+ArrowRight",
  prevTrack: "Shift+ArrowLeft",
  toggleFullscreen: "KeyF",
  toggleABLoop: "KeyL",
  toggleMute: "KeyM",
  volumeUp: "ArrowUp",
  volumeDown: "ArrowDown",
};

export const SHORTCUT_META: ShortcutMeta[] = [
  {
    action: "playPause",
    label: "Play / Pause",
    description: "Toggle audio playback",
  },
  {
    action: "seekBackward",
    label: "Seek Backward 5s",
    description: "Jump 5 seconds back",
  },
  {
    action: "seekForward",
    label: "Seek Forward 5s",
    description: "Jump 5 seconds forward",
  },
  {
    action: "prevTrack",
    label: "Previous Track",
    description: "Go to previous track or restart",
  },
  {
    action: "nextTrack",
    label: "Next Track",
    description: "Skip to next track in queue",
  },
  {
    action: "toggleFullscreen",
    label: "Toggle Fullscreen Player",
    description: "Enter or exit OS fullscreen Now Playing",
  },
  {
    action: "toggleABLoop",
    label: "Toggle A-B Loop",
    description: "Enable or disable active practice loop",
  },
  {
    action: "toggleMute",
    label: "Mute / Unmute",
    description: "Silence or restore audio volume",
  },
  {
    action: "volumeUp",
    label: "Volume Up",
    description: "Increase volume by 5%",
  },
  {
    action: "volumeDown",
    label: "Volume Down",
    description: "Decrease volume by 5%",
  },
];

const STORAGE_KEY = "studioflow-shortcuts-v1";
const MODIFIER_CODES = new Set([
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
]);

function normalizeShortcutMap(raw: unknown): ShortcutMap {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SHORTCUTS };
  }
  const src = raw as Record<string, unknown>;
  const merged: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  (Object.keys(DEFAULT_SHORTCUTS) as ShortcutAction[]).forEach((action) => {
    const val = src[action];
    if (typeof val === "string") {
      merged[action] = val.trim();
    }
  });
  return merged;
}

/**
 * Convert a KeyboardEvent into a canonical shortcut string such as
 * `"Space"`, `"KeyF"`, `"ArrowLeft"`, `"Shift+ArrowRight"`, `"Ctrl+KeyK"`.
 * Returns null if only a modifier key was pressed or if Escape was pressed.
 */
export function eventToShortcutCombo(event: KeyboardEvent): string | null {
  if (!event.code || MODIFIER_CODES.has(event.code)) return null;
  if (event.code === "Escape") return null;

  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  parts.push(event.code);
  return parts.join("+");
}

/**
 * Check whether a live KeyboardEvent matches a saved shortcut combo string.
 */
export function matchesShortcut(event: KeyboardEvent, combo: string): boolean {
  if (!combo) return false;
  const actual = eventToShortcutCombo(event);
  return actual !== null && actual === combo;
}

function formatSingleCode(code: string): string {
  if (!code) return "Unbound";
  if (code === "Space") return "Space";
  if (code === "ArrowLeft") return "←";
  if (code === "ArrowRight") return "→";
  if (code === "ArrowUp") return "↑";
  if (code === "ArrowDown") return "↓";
  if (code === "Enter") return "Enter";
  if (code === "Backspace") return "Backspace";
  if (code === "Tab") return "Tab";
  if (code === "Minus") return "-";
  if (code === "Equal") return "=";
  if (code === "BracketLeft") return "[";
  if (code === "BracketRight") return "]";
  if (code === "Comma") return ",";
  if (code === "Period") return ".";
  if (code === "Slash") return "/";
  if (code === "Semicolon") return ";";
  if (code === "Quote") return "'";
  if (code === "Backquote") return "`";
  if (code.startsWith("Key") && code.length === 4) return code.slice(3).toUpperCase();
  if (code.startsWith("Digit") && code.length === 6) return code.slice(5);
  if (code.startsWith("Numpad")) return `Num ${code.slice(6)}`;
  return code;
}

/**
 * Format a shortcut combo string (`"Shift+ArrowRight"`, `"KeyF"`, `"Space"`)
 * into a clean keycap label (`"Shift + →"`, `"F"`, `"Space"`).
 */
export function formatShortcutLabel(combo: string): string {
  if (!combo) return "Unbound";
  return combo
    .split("+")
    .map((part) => {
      if (part === "Ctrl" || part === "Alt" || part === "Shift") return part;
      return formatSingleCode(part);
    })
    .join(" + ");
}

interface ShortcutsContextValue {
  shortcuts: ShortcutMap;
  isRecordingShortcut: boolean;
  setIsRecordingShortcut: (recording: boolean) => void;
  setShortcut: (
    action: ShortcutAction,
    combo: string
  ) => { conflictAction: ShortcutAction | null };
  resetShortcuts: () => void;
  getShortcutLabel: (action: ShortcutAction) => string;
}

const ShortcutsContext = createContext<ShortcutsContextValue | null>(null);

export function ShortcutsProvider({ children }: { children: React.ReactNode }) {
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() => ({
    ...DEFAULT_SHORTCUTS,
  }));
  const [isRecordingShortcut, setIsRecordingShortcut] = useState<boolean>(false);

  // Hydrate from localStorage first, then merge any Electron desktop-config mirror
  useEffect(() => {
    let loadedLocal: ShortcutMap | null = null;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        loadedLocal = normalizeShortcutMap(JSON.parse(raw));
        setShortcuts(loadedLocal);
      }
    } catch {
      // Ignore malformed localStorage
    }

    const desktop = window.studioflowDesktop;
    if (desktop?.getShortcuts) {
      void desktop
        .getShortcuts()
        .then((remote) => {
          if (remote && !loadedLocal) {
            const normalized = normalizeShortcutMap(remote);
            setShortcuts(normalized);
            try {
              window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
            } catch {
              // Ignore
            }
          }
        })
        .catch(() => {});
    }
  }, []);

  const persistShortcuts = useCallback((next: ShortcutMap) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Non-blocking storage write
    }
    const desktop = window.studioflowDesktop;
    if (desktop?.saveShortcuts) {
      void desktop.saveShortcuts(next).catch(() => {});
    }
  }, []);

  const setShortcut = useCallback(
    (
      action: ShortcutAction,
      combo: string
    ): { conflictAction: ShortcutAction | null } => {
      let conflictAction: ShortcutAction | null = null;
      setShortcuts((prev) => {
        const next: ShortcutMap = { ...prev };
        // If another action already holds this exact combo, clear the old slot cleanly
        (Object.keys(next) as ShortcutAction[]).forEach((other) => {
          if (other !== action && next[other] === combo && combo !== "") {
            conflictAction = other;
            next[other] = "";
          }
        });
        next[action] = combo;
        persistShortcuts(next);
        return next;
      });
      return { conflictAction };
    },
    [persistShortcuts]
  );

  const resetShortcuts = useCallback(() => {
    const defaults = { ...DEFAULT_SHORTCUTS };
    setShortcuts(defaults);
    persistShortcuts(defaults);
  }, [persistShortcuts]);

  const getShortcutLabel = useCallback(
    (action: ShortcutAction) => formatShortcutLabel(shortcuts[action] ?? ""),
    [shortcuts]
  );

  const value = useMemo<ShortcutsContextValue>(
    () => ({
      shortcuts,
      isRecordingShortcut,
      setIsRecordingShortcut,
      setShortcut,
      resetShortcuts,
      getShortcutLabel,
    }),
    [
      shortcuts,
      isRecordingShortcut,
      setShortcut,
      resetShortcuts,
      getShortcutLabel,
    ]
  );

  return (
    <ShortcutsContext.Provider value={value}>
      {children}
    </ShortcutsContext.Provider>
  );
}

export function useShortcuts(): ShortcutsContextValue {
  const ctx = useContext(ShortcutsContext);
  if (!ctx) {
    throw new Error("useShortcuts must be used inside ShortcutsProvider");
  }
  return ctx;
}
