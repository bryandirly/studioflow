import type { Metadata } from "next";
import { Figtree } from "next/font/google";
import { ThemeProvider } from "@/context/ThemeContext";
import { ToastProvider } from "@/context/ToastContext";
import { PlayerProvider } from "@/context/PlayerContext";
import "./globals.css";

const figtree = Figtree({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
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

// Synchronous pre-hydration script to prevent light/dark flash on first paint
const THEME_INIT_SCRIPT = `
(function() {
  try {
    var saved = localStorage.getItem('studioflow-theme');
    var mode = (saved === 'light' || saved === 'dark' || saved === 'system') ? saved : 'system';
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
    var root = document.documentElement;
    root.dataset.theme = resolved;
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
      className={`dark ${figtree.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="overflow-x-hidden bg-[var(--bg-base)] font-sans text-[var(--text-primary)] antialiased">
        <ThemeProvider>
          <ToastProvider>
            <PlayerProvider>{children}</PlayerProvider>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
