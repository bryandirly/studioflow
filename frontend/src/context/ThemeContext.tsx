"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export type SurfaceTexture = "plain" | "marble" | "paper" | "grain";

interface ThemeContextValue {
  mode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  theme: ResolvedTheme;
  surfaceTexture: SurfaceTexture;
  setThemeMode: (mode: ThemeMode) => void;
  setSurfaceTexture: (texture: SurfaceTexture) => void;
  cycleThemeMode: () => void;
  toggleTheme: () => void;
}

const STORAGE_KEY = "studioflow-theme";
const TEXTURE_STORAGE_KEY = "studioflow-surface-texture";

function isSurfaceTexture(val: unknown): val is SurfaceTexture {
  return val === "plain" || val === "marble" || val === "paper" || val === "grain";
}

function applySurfaceTexture(texture: SurfaceTexture) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.texture = texture;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function resolveSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function applyResolvedTheme(resolved: ResolvedTheme) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const changing = root.dataset.theme && root.dataset.theme !== resolved;
  if (changing) {
    root.classList.add("theme-switching");
  }
  root.dataset.theme = resolved;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
  if (changing) {
    // Force style flush so all theme tokens paint atomically before re-enabling hover transitions
    void window.getComputedStyle(root).backgroundColor;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        root.classList.remove("theme-switching");
      });
    });
  }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>("system");
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>("dark");
  const [surfaceTexture, setSurfaceTextureState] =
    useState<SurfaceTexture>("plain");
  const textureDirtyRef = useRef(false);

  // Hydrate saved theme and surface texture preferences on mount
  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    const initialMode: ThemeMode =
      saved === "light" || saved === "dark" || saved === "system"
        ? saved
        : "system";
    setMode(initialMode);
    const resolved: ResolvedTheme =
      initialMode === "system" ? resolveSystemTheme() : initialMode;
    setResolvedTheme(resolved);
    applyResolvedTheme(resolved);

    const savedTexture = window.localStorage.getItem(TEXTURE_STORAGE_KEY);
    const initialTexture: SurfaceTexture = isSurfaceTexture(savedTexture)
      ? savedTexture
      : "plain";
    setSurfaceTextureState(initialTexture);
    applySurfaceTexture(initialTexture);

    // Mirror persisted surface texture from Electron desktop-config.json across sessions/ports
    const desktopBridge = window.studioflowDesktop;
    if (desktopBridge?.getSurfaceTexture) {
      void desktopBridge
        .getSurfaceTexture()
        .then((desktopTex) => {
          if (textureDirtyRef.current) return;
          if (isSurfaceTexture(desktopTex)) {
            setSurfaceTextureState(desktopTex);
            applySurfaceTexture(desktopTex);
            window.localStorage.setItem(TEXTURE_STORAGE_KEY, desktopTex);
          }
        })
        .catch(() => {
          // Ignore IPC read errors in non-desktop environments
        });
    }
  }, []);

  // Listen live to OS color-scheme changes while in "system" mode
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const nextResolved: ResolvedTheme =
        mode === "system" ? (mq.matches ? "dark" : "light") : mode;
      setResolvedTheme(nextResolved);
      applyResolvedTheme(nextResolved);
    };

    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [mode]);

  const setThemeMode = useCallback((nextMode: ThemeMode) => {
    setMode(nextMode);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, nextMode);
    }
    const nextResolved: ResolvedTheme =
      nextMode === "system" ? resolveSystemTheme() : nextMode;
    setResolvedTheme(nextResolved);
    applyResolvedTheme(nextResolved);
  }, []);

  const setSurfaceTexture = useCallback((nextTexture: SurfaceTexture) => {
    textureDirtyRef.current = true;
    setSurfaceTextureState(nextTexture);
    applySurfaceTexture(nextTexture);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(TEXTURE_STORAGE_KEY, nextTexture);
      void window.studioflowDesktop?.saveSurfaceTexture?.(nextTexture);
    }
  }, []);

  const cycleThemeMode = useCallback(() => {
    const order: ThemeMode[] = ["dark", "light", "system"];
    const next = order[(order.indexOf(mode) + 1) % order.length];
    setThemeMode(next);
  }, [mode, setThemeMode]);

  const toggleTheme = useCallback(() => {
    setThemeMode(resolvedTheme === "dark" ? "light" : "dark");
  }, [resolvedTheme, setThemeMode]);

  return (
    <ThemeContext.Provider
      value={{
        mode,
        resolvedTheme,
        theme: resolvedTheme,
        surfaceTexture,
        setThemeMode,
        setSurfaceTexture,
        cycleThemeMode,
        toggleTheme,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
