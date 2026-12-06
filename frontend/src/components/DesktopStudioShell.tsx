"use client";

import React from "react";
import { ToastProvider } from "@/context/ToastContext";
import { ShortcutsProvider } from "@/context/ShortcutsContext";
import { PlayerProvider } from "@/context/PlayerContext";
import DesktopStudioApp from "@/components/DesktopStudioApp";

/**
 * Full Desktop PC Studio shell (Electron + desktop web).
 * Isolated from RootLayout so the Android Mobile APK NEVER instantiates
 * desktop PlayerProvider / ShortcutsProvider or fires 127.0.0.1 API calls.
 */
export function DesktopStudioShell() {
  return (
    <ToastProvider>
      <ShortcutsProvider>
        <PlayerProvider>
          <DesktopStudioApp />
        </PlayerProvider>
      </ShortcutsProvider>
    </ToastProvider>
  );
}
