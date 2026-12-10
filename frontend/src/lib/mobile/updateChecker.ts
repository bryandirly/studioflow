import { Capacitor, CapacitorHttp, registerPlugin } from "@capacitor/core";

export const MOBILE_APP_VERSION = "1.0.11";
export const MOBILE_NATIVE_VERSION = 2;

export const GITHUB_UPDATE_MANIFEST_URL =
  "https://github.com/bryandirly/studioflow/releases/latest/download/mobile-update.json";
export const GITHUB_LATEST_RELEASE_API =
  "https://api.github.com/repos/bryandirly/studioflow/releases/latest";
export const FALLBACK_LATEST_APK_URL =
  "https://github.com/bryandirly/studioflow/releases/latest/download/StudioFlow-Mobile.apk";

export type MobileUpdateKind = "ota" | "apk" | "none";

export interface MobileUpdateCheckResult {
  status: "up-to-date" | "available" | "error";
  updateKind: MobileUpdateKind;
  currentVersion: string;
  currentNativeVersion: number;
  latestVersion: string | null;
  latestNativeVersion: number | null;
  releaseUrl: string | null;
  webZipUrl: string | null;
  webZipSha256: string | null;
  apkDownloadUrl: string | null;
  changelogSummary: string | null;
  errorMessage?: string;
}

export interface MobileUpdateProgressEvent {
  stage: "downloading" | "verifying" | "extracting" | "applying" | "installing";
  progress: number;
  message: string;
}

interface MobileUpdaterNativePlugin {
  getNativeInfo(): Promise<{
    nativeVersion: number;
    versionCode: number;
    activeOtaVersion: string;
    isUsingOta: boolean;
  }>;
  confirmBoot(): Promise<{ confirmed: boolean }>;
  downloadAndApplyWebUpdate(opts: {
    url: string;
    version: string;
    sha256?: string;
  }): Promise<{ applied: boolean; version: string }>;
  downloadAndInstallApk(opts: {
    url: string;
    version: string;
  }): Promise<{ launched: boolean; needsPermission: boolean; apkPath?: string }>;
  addListener(
    eventName: "updateProgress",
    listenerFunc: (event: MobileUpdateProgressEvent) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const NativeUpdater = Capacitor.isNativePlatform()
  ? registerPlugin<MobileUpdaterNativePlugin>("MobileUpdater")
  : null;

/**
 * Semantic version comparator (`1.0.10` > `1.0.9`). Returns >0 if `a > b`, <0 if `a < b`, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    String(v || "")
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function summarizeReleaseBody(body: string | null | undefined): string {
  if (!body || !body.trim()) return "Includes latest fixes and mobile improvements.";
  const cleanedLines = body
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#+\s*/, "")
        .replace(/^[-*]\s*/, "")
        .replace(/\*\*/g, "")
        .trim()
    )
    .filter((line) => line.length > 0 && !line.startsWith(">"));
  return cleanedLines.slice(0, 3).join(" • ").slice(0, 260);
}

interface MobileUpdateManifestPayload {
  version?: string;
  nativeVersion?: number;
  webZipUrl?: string;
  webZipSha256?: string;
  apkUrl?: string;
  releaseUrl?: string;
  releaseNotes?: string;
}

interface GithubReleasePayload {
  tag_name?: string;
  html_url?: string;
  body?: string;
  assets?: Array<{
    name?: string;
    browser_download_url?: string;
  }>;
}

async function fetchJsonClean<T>(
  url: string,
  headers: Record<string, string>
): Promise<{ ok: boolean; status: number; data: T | null }> {
  if (Capacitor.isNativePlatform()) {
    const resp = await CapacitorHttp.get({
      url,
      headers,
      connectTimeout: 8000,
      readTimeout: 8000,
    });
    const status = Number(resp.status || 0);
    if (status < 200 || status >= 300) {
      return { ok: false, status, data: null };
    }
    if (typeof resp.data === "string") {
      const trimmed = resp.data.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
        return { ok: false, status, data: null };
      }
      return { ok: true, status, data: JSON.parse(trimmed) as T };
    }
    return { ok: true, status, data: (resp.data ?? null) as T | null };
  }

  const controller = new AbortController();
  const tid = window.setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(url, { headers, signal: controller.signal });
    if (!resp.ok) return { ok: false, status: resp.status, data: null };
    const data = (await resp.json()) as T;
    return { ok: true, status: resp.status, data };
  } finally {
    window.clearTimeout(tid);
  }
}

/**
 * Pure classification helper for hybrid update routing:
 *  - `ota` when `remote.nativeVersion <= local.nativeVersion` AND `webZipUrl` exists
 *  - `apk` when `remote.nativeVersion > local.nativeVersion` OR no web zip exists
 */
export function resolveMobileUpdateCheck(
  manifest: MobileUpdateManifestPayload,
  currentVersion = MOBILE_APP_VERSION,
  currentNativeVersion = MOBILE_NATIVE_VERSION
): MobileUpdateCheckResult {
  const latestVersion = String(manifest.version || "").replace(/^v/i, "").trim();
  const latestNativeVersion =
    typeof manifest.nativeVersion === "number" && Number.isFinite(manifest.nativeVersion)
      ? manifest.nativeVersion
      : currentNativeVersion + 1;
  const isNewer = latestVersion.length > 0 && compareSemver(latestVersion, currentVersion) > 0;
  const webZipUrl = manifest.webZipUrl?.trim() || null;
  const apkDownloadUrl = manifest.apkUrl?.trim() || FALLBACK_LATEST_APK_URL;

  const updateKind: MobileUpdateKind = !isNewer
    ? "none"
    : latestNativeVersion <= currentNativeVersion && webZipUrl
      ? "ota"
      : "apk";

  return {
    status: isNewer ? "available" : "up-to-date",
    updateKind,
    currentVersion,
    currentNativeVersion,
    latestVersion: latestVersion || null,
    latestNativeVersion,
    releaseUrl:
      manifest.releaseUrl ||
      (latestVersion
        ? `https://github.com/bryandirly/studioflow/releases/tag/v${latestVersion}`
        : null),
    webZipUrl,
    webZipSha256: manifest.webZipSha256?.trim() || null,
    apkDownloadUrl,
    changelogSummary: summarizeReleaseBody(manifest.releaseNotes),
  };
}

export async function confirmMobileOtaBoot(): Promise<void> {
  if (!NativeUpdater) return;
  try {
    await NativeUpdater.confirmBoot();
  } catch {
    // Non-blocking boot confirmation
  }
}

export async function getLocalMobileNativeVersion(): Promise<number> {
  if (!NativeUpdater) return MOBILE_NATIVE_VERSION;
  try {
    const info = await NativeUpdater.getNativeInfo();
    if (typeof info?.nativeVersion === "number" && info.nativeVersion > 0) {
      return info.nativeVersion;
    }
  } catch {
    // Fallback to compiled constant
  }
  return MOBILE_NATIVE_VERSION;
}

export function subscribeMobileUpdateProgress(
  listener: (ev: MobileUpdateProgressEvent) => void
): () => void {
  if (!NativeUpdater) return () => {};
  let handle: { remove: () => Promise<void> } | null = null;
  void NativeUpdater.addListener("updateProgress", listener)
    .then((h) => {
      handle = h;
    })
    .catch(() => {});
  return () => {
    void handle?.remove().catch(() => {});
  };
}

export async function checkForMobileUpdate(
  currentVersion = MOBILE_APP_VERSION
): Promise<MobileUpdateCheckResult> {
  const localNativeVersion = await getLocalMobileNativeVersion();
  const headers = {
    Accept: "application/json",
    "User-Agent": `StudioFlow-Mobile/${currentVersion}`,
  };

  try {
    // 1. Primary path: Direct dual-version hybrid manifest (`mobile-update.json`)
    // Only fetch release-download URLs directly on native Capacitor (CapacitorHttp bypasses GitHub's missing CORS header).
    if (Capacitor.isNativePlatform()) {
      try {
        const manifestResp = await fetchJsonClean<MobileUpdateManifestPayload>(
          GITHUB_UPDATE_MANIFEST_URL,
          headers
        );
        if (manifestResp.ok && manifestResp.data?.version) {
          return resolveMobileUpdateCheck(
            manifestResp.data,
            currentVersion,
            localNativeVersion
          );
        }
      } catch {
        // Fall through to GitHub Releases API
      }
    }

    // 2. Fallback path: GitHub Releases latest API
    const apiResp = await fetchJsonClean<GithubReleasePayload>(
      GITHUB_LATEST_RELEASE_API,
      {
        Accept: "application/vnd.github+json",
        "User-Agent": `StudioFlow-Mobile/${currentVersion}`,
      }
    );

    if (!apiResp.ok || !apiResp.data?.tag_name) {
      return {
        status: "error",
        updateKind: "none",
        currentVersion,
        currentNativeVersion: localNativeVersion,
        latestVersion: null,
        latestNativeVersion: null,
        releaseUrl: null,
        webZipUrl: null,
        webZipSha256: null,
        apkDownloadUrl: null,
        changelogSummary: null,
        errorMessage:
          "Could not reach GitHub Releases. Check your internet connection.",
      };
    }

    const latestVersion = String(apiResp.data.tag_name).replace(/^v/i, "").trim();
    const assets = Array.isArray(apiResp.data.assets) ? apiResp.data.assets : [];

    // Check if the release also published `mobile-update.json` as an asset (native only to avoid browser CORS errors)
    const manifestAsset = assets.find((a) => a.name === "mobile-update.json");
    if (Capacitor.isNativePlatform() && manifestAsset?.browser_download_url) {
      try {
        const assetManifest = await fetchJsonClean<MobileUpdateManifestPayload>(
          manifestAsset.browser_download_url,
          headers
        );
        if (assetManifest.ok && assetManifest.data?.version) {
          return resolveMobileUpdateCheck(
            {
              ...assetManifest.data,
              releaseNotes:
                assetManifest.data.releaseNotes || apiResp.data.body || undefined,
            },
            currentVersion,
            localNativeVersion
          );
        }
      } catch {
        // Continue with asset URLs directly
      }
    }

    const apkAsset =
      assets.find((a) => a.name === "StudioFlow-Mobile.apk") ||
      assets.find((a) => String(a.name || "").toLowerCase().endsWith(".apk"));
    const webZipAsset = assets.find((a) => a.name === "StudioFlow-Mobile-Web.zip");
    const isNewer = compareSemver(latestVersion, currentVersion) > 0;

    return {
      status: isNewer ? "available" : "up-to-date",
      updateKind: isNewer ? "apk" : "none",
      currentVersion,
      currentNativeVersion: localNativeVersion,
      latestVersion,
      latestNativeVersion: null,
      releaseUrl:
        apiResp.data.html_url ||
        `https://github.com/bryandirly/studioflow/releases/tag/v${latestVersion}`,
      webZipUrl: webZipAsset?.browser_download_url || null,
      webZipSha256: null,
      apkDownloadUrl: apkAsset?.browser_download_url || FALLBACK_LATEST_APK_URL,
      changelogSummary: summarizeReleaseBody(apiResp.data.body),
    };
  } catch {
    return {
      status: "error",
      updateKind: "none",
      currentVersion,
      currentNativeVersion: localNativeVersion,
      latestVersion: null,
      latestNativeVersion: null,
      releaseUrl: null,
      webZipUrl: null,
      webZipSha256: null,
      apkDownloadUrl: null,
      changelogSummary: null,
      errorMessage: "Offline or unable to check GitHub Releases right now.",
    };
  }
}

export async function applyMobileUpdate(
  result: MobileUpdateCheckResult
): Promise<{
  outcome: "ota-restarting" | "apk-installer-launched" | "needs-install-permission" | "opened-browser";
  message: string;
}> {
  if (result.status !== "available" || !result.latestVersion) {
    throw new Error("No newer update available.");
  }

  if (NativeUpdater) {
    if (result.updateKind === "ota" && result.webZipUrl) {
      await NativeUpdater.downloadAndApplyWebUpdate({
        url: result.webZipUrl,
        version: result.latestVersion,
        sha256: result.webZipSha256 || "",
      });
      return {
        outcome: "ota-restarting",
        message: `Restarting StudioFlow into v${result.latestVersion}...`,
      };
    }

    const apkUrl = result.apkDownloadUrl || FALLBACK_LATEST_APK_URL;
    const res = await NativeUpdater.downloadAndInstallApk({
      url: apkUrl,
      version: result.latestVersion,
    });
    if (res.needsPermission) {
      return {
        outcome: "needs-install-permission",
        message:
          "Allow StudioFlow to install updates in Android Settings, then tap Download & Install again.",
      };
    }
    return {
      outcome: "apk-installer-launched",
      message: "Android update prompt opened. Tap Update to install in-place.",
    };
  }

  // Web preview fallback
  const fallbackUrl = result.apkDownloadUrl || result.releaseUrl || FALLBACK_LATEST_APK_URL;
  if (typeof window !== "undefined") {
    window.open(fallbackUrl, "_blank", "noopener,noreferrer");
  }
  return {
    outcome: "opened-browser",
    message: "Opened update download link.",
  };
}
