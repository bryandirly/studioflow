"use client";

import React from "react";
import { MobileApp } from "@/components/mobile/MobileApp";

/**
 * Build-time alias target used strictly when `NEXT_PUBLIC_STUDIOFLOW_MOBILE_APK=1`.
 * Guarantees ZERO Desktop Studio UI, Electron bridges, or heavy PC libraries
 * (`wavesurfer.js`, `opensheetmusicdisplay`, `jspdf`, etc.) ever enter `out-mobile/`.
 */
export function DesktopStudioShell() {
  return <MobileApp />;
}
