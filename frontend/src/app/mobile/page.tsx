"use client";

import dynamic from "next/dynamic";

const MobileApp = dynamic(
  () => import("@/components/mobile/MobileApp").then((m) => m.MobileApp),
  { ssr: false }
);

export default function MobilePage() {
  return <MobileApp />;
}
