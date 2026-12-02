import type { Metadata } from "next";
import localFont from "next/font/local";
import { ThemeProvider } from "@/context/ThemeContext";
import { ToastProvider } from "@/context/ToastContext";
import { ShortcutsProvider } from "@/context/ShortcutsContext";
import { PlayerProvider } from "@/context/PlayerContext";
import "./globals.css";

const figtree = localFont({
  src: [
    { path: "./fonts/figtree-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/figtree-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/figtree-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "./fonts/figtree-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "./fonts/figtree-latin-800-normal.woff2", weight: "800", style: "normal" },
  ],
  variable: "--font-figtree",
  display: "swap",
});

export const metadata: Metadata = {
  title: "StudioFlow — Offline Music Player & Library",
  description:
    "Local-first, offline-capable music player with interactive waveform seeking, A-B loop practice controls, online synced lyrics, and YouTube/Spotify URL imports.",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "any" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-icon.png",
  },
};

// Synchronous pre-hydration script to prevent theme/texture flash on first paint
const THEME_INIT_SCRIPT = `
(function() {
  try {
    var saved = localStorage.getItem('studioflow-theme');
    var mode = (saved === 'light' || saved === 'dark' || saved === 'system') ? saved : 'system';
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
    var savedTex = localStorage.getItem('studioflow-surface-texture');
    var texture = (savedTex === 'plain' || savedTex === 'marble' || savedTex === 'paper' || savedTex === 'grain') ? savedTex : 'plain';
    var root = document.documentElement;
    root.dataset.theme = resolved;
    root.dataset.texture = texture;
    root.classList.toggle('dark', resolved === 'dark');
    root.style.colorScheme = resolved;
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme="dark"
      data-texture="plain"
      className={`dark ${figtree.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="overflow-x-hidden bg-[var(--bg-base)] font-sans text-[var(--text-primary)] antialiased">
        <ThemeProvider>
          <ToastProvider>
            <ShortcutsProvider>
              <PlayerProvider>{children}</PlayerProvider>
            </ShortcutsProvider>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
