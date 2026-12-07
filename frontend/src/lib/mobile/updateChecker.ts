import { Capacitor, CapacitorHttp } from "@capacitor/core";

export const GITHUB_LATEST_RELEASE_API =
  "https://api.github.com/repos/bryandirly/studioflow/releases/latest";
export const FALLBACK_LATEST_APK_URL =
  "https://github.com/bryandirly/studioflow/releases/latest/download/StudioFlow-Mobile.apk";

export interface MobileUpdateCheckResult {
  status: "up-to-date" | "available" | "error";
  currentVersion: string;
  latestVersion: string | null;
  releaseUrl: string | null;
  apkDownloadUrl: string | null;
  changelogSummary: string | null;
  errorMessage?: string;
}

/**
 * Semantic version comparator (`1.0.9` > `1.0.8`). Returns >0 if `a > b`, <0 if `a < b`, 0 if equal.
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
    .map((line) => line.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").replace(/\*\*/g, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith(">"));
  return cleanedLines.slice(0, 3).join(" • ").slice(0, 260);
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

export async function checkForMobileUpdate(
  currentVersion: string
): Promise<MobileUpdateCheckResult> {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": `StudioFlow-Mobile/${currentVersion}`,
  };

  try {
    let status = 0;
    let data: GithubReleasePayload | null = null;

    if (Capacitor.isNativePlatform()) {
      const resp = await CapacitorHttp.get({
        url: GITHUB_LATEST_RELEASE_API,
        headers,
        connectTimeout: 8000,
        readTimeout: 8000,
      });
      status = Number(resp.status || 0);
      data =
        typeof resp.data === "string"
          ? (JSON.parse(resp.data) as GithubReleasePayload)
          : (resp.data as GithubReleasePayload);
    } else {
      const controller = new AbortController();
      const tid = window.setTimeout(() => controller.abort(), 8000);
      try {
        const resp = await fetch(GITHUB_LATEST_RELEASE_API, {
          headers,
          signal: controller.signal,
        });
        status = resp.status;
        if (resp.ok) {
          data = (await resp.json()) as GithubReleasePayload;
        }
      } finally {
        window.clearTimeout(tid);
      }
    }

    if (status < 200 || status >= 300 || !data?.tag_name) {
      return {
        status: "error",
        currentVersion,
        latestVersion: null,
        releaseUrl: null,
        apkDownloadUrl: null,
        changelogSummary: null,
        errorMessage: "Could not reach GitHub Releases. Check your internet connection.",
      };
    }

    const latestVersion = String(data.tag_name).replace(/^v/i, "").trim();
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const apkAsset =
      assets.find((a) => a.name === "StudioFlow-Mobile.apk") ||
      assets.find((a) => String(a.name || "").toLowerCase().endsWith(".apk"));
    const apkDownloadUrl =
      apkAsset?.browser_download_url || FALLBACK_LATEST_APK_URL;
    const isNewer = compareSemver(latestVersion, currentVersion) > 0;

    return {
      status: isNewer ? "available" : "up-to-date",
      currentVersion,
      latestVersion,
      releaseUrl:
        data.html_url ||
        `https://github.com/bryandirly/studioflow/releases/tag/v${latestVersion}`,
      apkDownloadUrl,
      changelogSummary: summarizeReleaseBody(data.body),
    };
  } catch {
    return {
      status: "error",
      currentVersion,
      latestVersion: null,
      releaseUrl: null,
      apkDownloadUrl: null,
      changelogSummary: null,
      errorMessage: "Offline or unable to check GitHub Releases right now.",
    };
  }
}
