#!/usr/bin/env node
/**
 * StudioFlow v1.0.7 — Mobile-Only Web Bundle Builder (`frontend/out-mobile/`).
 *
 * Executed after `NEXT_PUBLIC_STUDIOFLOW_MOBILE_APK=1 npm run build` inside `frontend/`:
 *  1. Copies the mobile-only Next.js static export into `frontend/out-mobile/`.
 *  2. Audits `out-mobile/index.html` and the `/` entry chunks to prove ZERO Desktop PC
 *     Studio UI modules (`DesktopStudioApp`, `ConnectPhoneModal`, `ImportUrlModal`,
 *     `Keyboard Shortcuts`, `Analyze Detailed`, etc.) leaked into the Android APK.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const frontendDir = path.join(repoRoot, "frontend");
const outDir = path.join(frontendDir, "out");
const outMobileDir = path.join(frontendDir, "out-mobile");

if (!fs.existsSync(path.join(outDir, "index.html"))) {
  console.error(
    `[StudioFlow Mobile] ERROR: ${path.join(outDir, "index.html")} not found. Run 'NEXT_PUBLIC_STUDIOFLOW_MOBILE_APK=1 npm run build' inside frontend/ first.`
  );
  process.exit(1);
}

// Recreate clean frontend/out-mobile from the mobile-only static export
fs.rmSync(outMobileDir, { recursive: true, force: true });
fs.cpSync(outDir, outMobileDir, { recursive: true });

// Audit root entry HTML + page chunks to guarantee ZERO desktop studio UI leakage
const indexHtmlPath = path.join(outMobileDir, "index.html");
const indexHtml = fs.readFileSync(indexHtmlPath, "utf8");

const chunksDir = path.join(outMobileDir, "_next", "static", "chunks");
const allChunkPaths = [];
function collectJs(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJs(full);
    else if (entry.isFile() && entry.name.endsWith(".js")) allChunkPaths.push(full);
  }
}
collectJs(chunksDir);

const forbiddenDesktopMarkers = [
  "ConnectPhoneModal",
  "ImportUrlModal",
  "EditMetadataModal",
  "AutoDetectLyricsModal",
  "DesktopStudioApp",
  "Analyze Detailed",
  "Re-separate Stems",
  "SheetMusicView",
  "Keyboard Shortcuts",
];

const leaked = [];
for (const jsPath of allChunkPaths) {
  const rel = path.relative(outMobileDir, jsPath);
  const content = fs.readFileSync(jsPath, "utf8");
  for (const marker of forbiddenDesktopMarkers) {
    if (content.includes(marker)) {
      leaked.push(`${rel} contains forbidden desktop marker "${marker}"`);
    }
  }
}

if (leaked.length > 0) {
  console.error("[StudioFlow Mobile] AUDIT FAILED — Desktop UI leaked into out-mobile/:");
  for (const item of leaked) console.error(`  - ${item}`);
  process.exit(1);
}

// Confirm mobile companion UI marker IS present in the bundle
const mobileFound = allChunkPaths.some((jsPath) =>
  fs.readFileSync(jsPath, "utf8").includes("data-studioflow-mobile")
);
if (!mobileFound) {
  console.error(
    "[StudioFlow Mobile] AUDIT FAILED — Mobile companion app bundle (data-studioflow-mobile) not found in out-mobile/!"
  );
  process.exit(1);
}

// Sanity check index.html does not contain old broken redirect or desktop markers
if (indexHtml.includes("window.location.replace('/mobile/'")) {
  console.error(
    "[StudioFlow Mobile] AUDIT FAILED — Legacy head redirect script still present in index.html!"
  );
  process.exit(1);
}

let totalBytes = 0;
let fileCount = 0;
function countTree(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) countTree(full);
    else if (entry.isFile()) {
      totalBytes += fs.statSync(full).size;
      fileCount += 1;
    }
  }
}
countTree(outMobileDir);

console.log(
  `[StudioFlow Mobile] Built & verified clean mobile-only bundle at frontend/out-mobile/ (${fileCount} files, ${(totalBytes / (1024 * 1024)).toFixed(2)} MB, 0 desktop leaks).`
);
