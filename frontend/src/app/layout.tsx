import type { Metadata } from "next";
import { ThemeProvider } from "@/context/ThemeContext";
import { ToastProvider } from "@/context/ToastContext";
import { PlayerProvider } from "@/context/PlayerContext";
import "./globals.css";

export const metadata: Metadata = {
  title: "StudioFlow — Offline Music Player & Library",
  description:
    "Local-first, offline-capable audio player with interactive waveform seeking and A-B loop practice controls.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="bg-white text-zinc-900 antialiased dark:bg-zinc-950 dark:text-zinc-100">
        <ThemeProvider>
          <ToastProvider>
            <PlayerProvider>{children}</PlayerProvider>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
