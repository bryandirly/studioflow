"use client";

import React from "react";
import dynamic from "next/dynamic";
import { Capacitor } from "@capacitor/core";

const IS_MOBILE_APK_BUILD =
  process.env.NEXT_PUBLIC_STUDIOFLOW_MOBILE_APK === "1";

const MobileApp = dynamic(
  () => import("@/components/mobile/MobileApp").then((m) => m.MobileApp),
  {
    ssr: false,
    loading: () => (
      <div
        data-studioflow-mobile-boot="true"
        className="h-[100dvh] w-full bg-[var(--bg-panel)]"
      />
    ),
  }
);

// Statically eliminated when building the Android Mobile APK (`NEXT_PUBLIC_STUDIOFLOW_MOBILE_APK=1`)
// so zero Desktop UI code, providers, or localhost API calls ever enter the mobile bundle.
const DesktopStudioShell =
  process.env.NEXT_PUBLIC_STUDIOFLOW_MOBILE_APK === "1"
    ? null
    : dynamic(
        () =>
          import("@/components/DesktopStudioShell").then(
            (m) => m.DesktopStudioShell
          ),
        {
          ssr: false,
          loading: () => <div className="h-screen w-screen bg-[var(--bg-base)]" />,
        }
      );

function isCapacitorNativeRuntime(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (Capacitor.isNativePlatform()) return true;
  } catch {
    // Ignore
  }
  const winCap = (
    window as unknown as {
      Capacitor?: { isNativePlatform?: () => boolean };
    }
  ).Capacitor;
  return Boolean(winCap?.isNativePlatform?.());
}

export default function RootPage() {
  if (IS_MOBILE_APK_BUILD || isCapacitorNativeRuntime() || !DesktopStudioShell) {
    return <MobileApp />;
  }
  return <DesktopStudioShell />;
}
