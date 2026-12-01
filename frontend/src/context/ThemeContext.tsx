"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

interface ThemeContextValue {
  mode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  theme: ResolvedTheme;
  setThemeMode: (mode: ThemeMode) => void;
  cycleThemeMode: () => void;
  toggleTheme: () => void;
}

const STORAGE_KEY = "studioflow-theme";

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
  root.dataset.theme = resolved;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>("system");
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>("dark");

  // Hydrate saved theme preference on mount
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
        setThemeMode,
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
