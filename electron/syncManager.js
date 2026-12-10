const { spawn, execFile } = require("child_process");
const fs = require("fs");
const http = require("http");
const https = require("https");
const net = require("net");
const os = require("os");
const path = require("path");

const SYNC_ALLOWED_PATH_RE =
  /^(\/connect$|\/api\/sync\/(ping|info|manifest|tracks\/[^/]+\/(audio|cover))$)/;
const TRY_CLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

const VIRTUAL_ADAPTER_PATTERNS = [
  "vethernet",
  "wsl",
  "hyper-v",
  "vmware",
  "virtualbox",
  "vbox",
  "virtual",
  "docker",
  "loopback",
  "zerotier",
  "tailscale",
  "bluetooth",
  "hamachi",
  "radmin",
  "wireguard",
  "nord",
  "proton",
  "openvpn",
  "teredo",
  "isatap",
  "pseudo",
  "npcap",
  "tap-",
  "tun",
  "utun",
  "awdl",
  "llw",
];

function isPrivateLanIpv4(addr) {
  if (!addr || typeof addr !== "string") return false;
  if (addr.startsWith("169.254.")) return false; // Exclude APIPA link-local
  if (addr.startsWith("192.168.")) return true;
  if (addr.startsWith("10.")) return true;
  const m = addr.match(/^172\.(\d+)\./);
  if (m) {
    const oct = Number(m[1]);
    return oct >= 16 && oct <= 31;
  }
  return false;
}

function isVirtualAdapterName(name) {
  const lowName = String(name || "").toLowerCase();
  return VIRTUAL_ADAPTER_PATTERNS.some((pat) => lowName.includes(pat));
}

function detectLanIpAddresses(interfacesOverride = null) {
  const ifaces = interfacesOverride || os.networkInterfaces();
  const physicalCandidates = [];
  const fallbackCandidates = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!Array.isArray(entries)) continue;
    const lowName = name.toLowerCase();
    const isVirtual = isVirtualAdapterName(lowName);
    const isWifi =
      lowName.includes("wi-fi") ||
      lowName.includes("wifi") ||
      lowName.includes("wlan") ||
      lowName.includes("wireless") ||
      /^wl[a-z0-9]*/.test(lowName);
    const isEthernet =
      !isWifi &&
      (lowName.includes("ethernet") ||
        lowName.startsWith("en") ||
        lowName.startsWith("eth"));

    for (const entry of entries) {
      if (!entry || entry.internal) continue;
      if (entry.family !== "IPv4" && entry.family !== 4) continue;
      if (!isPrivateLanIpv4(entry.address)) continue;

      let score = 10;
      if (isWifi) score += 40;
      else if (isEthernet) score += 25;

      if (entry.address.startsWith("192.168.")) score += 15;
      else if (entry.address.startsWith("10.")) score += 10;
      else score += 5;

      const candidate = {
        name,
        address: entry.address,
        label: `${name} (${entry.address})`,
        isWifi,
        isEthernet,
        isVirtual,
        score,
      };

      if (isVirtual) {
        fallbackCandidates.push({ ...candidate, score: score - 50 });
      } else {
        physicalCandidates.push(candidate);
      }
    }
  }

  const chosen =
    physicalCandidates.length > 0 ? physicalCandidates : fallbackCandidates;
  chosen.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));

  // Deduplicate by IPv4 address keeping highest priority adapter
  const seen = new Set();
  return chosen.filter((c) => {
    if (seen.has(c.address)) return false;
    seen.add(c.address);
    return true;
  });
}

function findAvailablePort(preferredPort = 8788) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", () => {
      if (preferredPort !== 0) {
        findAvailablePort(0).then(resolve, reject);
      } else {
        reject(new Error("Could not allocate a free TCP port for mobile sync."));
      }
    });
    srv.listen(preferredPort, "0.0.0.0", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : preferredPort;
      srv.close(() => resolve(port));
    });
  });
}

function getCloudflaredBinaryPath() {
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA ||
      path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "StudioFlow", "runtime", "bin", "cloudflared.exe");
  }
  return path.join(os.homedir(), ".local", "share", "studioflow", "bin", "cloudflared");
}

function getCloudflaredDownloadUrl() {
  const base = "https://github.com/cloudflare/cloudflared/releases/latest/download";
  if (process.platform === "win32") {
    return `${base}/cloudflared-windows-amd64.exe`;
  }
  if (process.platform === "darwin") {
    return process.arch === "arm64"
      ? `${base}/cloudflared-darwin-arm64.tgz`
      : `${base}/cloudflared-darwin-amd64.tgz`;
  }
  return process.arch === "arm64"
    ? `${base}/cloudflared-linux-arm64`
    : `${base}/cloudflared-linux-amd64`;
}

function downloadFileWithRedirects(url, destPath, onProgress, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent": "StudioFlow-Desktop/1.0.11",
        },
      },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error("Too many redirects while downloading cloudflared."));
            return;
          }
          const nextUrl = new URL(res.headers.location, url).toString();
          downloadFileWithRedirects(nextUrl, destPath, onProgress, redirectsLeft - 1).then(
            resolve,
            reject
          );
          return;
        }

        if (res.statusCode !== 200) {
          res.resume();
          reject(
            new Error(`Failed to download cloudflared (HTTP ${res.statusCode || "unknown"}).`)
          );
          return;
        }

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        const tmpPath = `${destPath}.download`;
        const total = Number(res.headers["content-length"] || 0);
        let received = 0;
        const out = fs.createWriteStream(tmpPath);

        res.on("data", (chunk) => {
          received += chunk.length;
          if (typeof onProgress === "function" && total > 0) {
            onProgress(Math.min(99, Math.round((received / total) * 100)));
          }
        });

        out.on("finish", () => {
          out.close(() => {
            try {
              fs.renameSync(tmpPath, destPath);
              if (process.platform !== "win32") {
                fs.chmodSync(destPath, 0o755);
              }
              resolve(destPath);
            } catch (err) {
              reject(err);
            }
          });
        });

        out.on("error", (err) => {
          try {
            fs.unlinkSync(tmpPath);
          } catch {
            // ignore
          }
          reject(err);
        });

        res.on("error", (err) => {
          out.destroy();
          try {
            fs.unlinkSync(tmpPath);
          } catch {
            // ignore
          }
          reject(err);
        });

        res.pipe(out);
      }
    );

    req.setTimeout(60000, () => {
      req.destroy(new Error("Timed out downloading cloudflared."));
    });
    req.on("error", reject);
  });
}

class SyncManager {
  constructor({ getBackendBaseUrl, onStatusChange }) {
    this.getBackendBaseUrl = getBackendBaseUrl;
    this.onStatusChange = onStatusChange;
    this.proxyServer = null;
    this.syncPort = null;
    this.tunnelProc = null;
    this.state = {
      active: false,
      mode: "lan", // "lan" | "tunnel"
      status: "stopped", // "stopped" | "starting" | "downloading_cloudflared" | "connecting_tunnel" | "active" | "error"
      downloadProgress: 0,
      lanUrl: null,
      lanIp: null,
      lanCandidates: [],
      tunnelUrl: null,
      activeBaseUrl: null,
      syncPort: null,
      error: null,
    };
  }

  getStatus() {
    return { ...this.state };
  }

  _emit(patch) {
    this.state = { ...this.state, ...patch };
    if (typeof this.onStatusChange === "function") {
      try {
        this.onStatusChange(this.getStatus());
      } catch {
        // Non-blocking listener
      }
    }
    return this.getStatus();
  }

  async _ensureProxyStarted() {
    if (this.proxyServer && this.syncPort) {
      return this.syncPort;
    }

    const port = await findAvailablePort(8788);
    await new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const origin = req.headers.origin || "*";
        const corsHeaders = {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers":
            "Authorization, Range, Content-Type, X-StudioFlow-Device, If-None-Match",
          "Access-Control-Expose-Headers":
            "Content-Length, Content-Range, Accept-Ranges, ETag",
          "Access-Control-Max-Age": "86400",
        };

        try {
          const parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
          const pathname = parsedUrl.pathname || "/";

          // Allow CORS preflight cleanly for Capacitor / browser fetch
          if (req.method === "OPTIONS") {
            res.writeHead(204, corsHeaders);
            res.end();
            return;
          }

          if (!SYNC_ALLOWED_PATH_RE.test(pathname)) {
            res.writeHead(403, {
              ...corsHeaders,
              "Content-Type": "application/json",
            });
            res.end(
              JSON.stringify({
                detail: "Only StudioFlow mobile sync endpoints are exposed on this port.",
              })
            );
            return;
          }

          const backendBase = new URL(this.getBackendBaseUrl());
          const proxyHeaders = { ...req.headers };
          proxyHeaders.host = backendBase.host;
          proxyHeaders["x-studioflow-sync-proxy"] = "1";
          proxyHeaders["x-forwarded-for"] = req.socket?.remoteAddress || "";
          if (req.headers["x-forwarded-proto"]) {
            proxyHeaders["x-forwarded-proto"] = req.headers["x-forwarded-proto"];
          }

          const upstreamReq = http.request(
            {
              hostname: backendBase.hostname,
              port: backendBase.port || 80,
              path: `${pathname}${parsedUrl.search}`,
              method: req.method,
              headers: proxyHeaders,
            },
            (upstreamRes) => {
              const mergedHeaders = {
                ...upstreamRes.headers,
                "access-control-allow-origin": origin,
                "access-control-expose-headers":
                  "Content-Length, Content-Range, Accept-Ranges, ETag",
              };
              res.writeHead(upstreamRes.statusCode || 502, mergedHeaders);
              upstreamRes.pipe(res);
            }
          );

          req.on("aborted", () => {
            upstreamReq.destroy();
          });

          upstreamReq.on("error", () => {
            if (!res.headersSent) {
              res.writeHead(502, {
                ...corsHeaders,
                "Content-Type": "application/json",
              });
            }
            res.end(JSON.stringify({ detail: "StudioFlow local engine unavailable." }));
          });

          req.pipe(upstreamReq);
        } catch {
          if (!res.headersSent) {
            res.writeHead(500, {
              ...corsHeaders,
              "Content-Type": "application/json",
            });
          }
          res.end(JSON.stringify({ detail: "Sync proxy request error." }));
        }
      });

      server.on("error", reject);
      server.listen(port, "0.0.0.0", () => {
        this.proxyServer = server;
        this.syncPort = port;
        resolve();
      });
    });

    return this.syncPort;
  }

  async _stopTunnelProcess() {
    const proc = this.tunnelProc;
    this.tunnelProc = null;
    if (!proc || proc.killed) return;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const timer = setTimeout(() => {
        if (process.platform === "win32" && proc.pid) {
          execFile("taskkill", ["/PID", String(proc.pid), "/T", "/F"], () => done());
        } else {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
          done();
        }
      }, 2500);

      proc.once("exit", () => {
        clearTimeout(timer);
        done();
      });

      try {
        proc.kill("SIGTERM");
      } catch {
        clearTimeout(timer);
        done();
      }
    });
  }

  async _ensureCloudflaredBinary() {
    const binPath = getCloudflaredBinaryPath();
    if (fs.existsSync(binPath) && fs.statSync(binPath).size > 1024 * 1024) {
      return binPath;
    }

    this._emit({
      status: "downloading_cloudflared",
      downloadProgress: 2,
      error: null,
    });
    const url = getCloudflaredDownloadUrl();
    await downloadFileWithRedirects(url, binPath, (pct) => {
      this._emit({
        status: "downloading_cloudflared",
        downloadProgress: pct,
      });
    });
    this._emit({ downloadProgress: 100 });
    return binPath;
  }

  async _startCloudflaredTunnel(syncPort) {
    await this._stopTunnelProcess();
    const binPath = await this._ensureCloudflaredBinary();

    this._emit({
      status: "connecting_tunnel",
      tunnelUrl: null,
      error: null,
    });

    return new Promise((resolve, reject) => {
      const child = spawn(
        binPath,
        [
          "tunnel",
          "--url",
          `http://127.0.0.1:${syncPort}`,
          "--no-autoupdate",
        ],
        {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }
      );
      this.tunnelProc = child;

      let settled = false;
      let logTail = "";
      const timeoutId = setTimeout(() => {
        if (!settled) {
          settled = true;
          void this._stopTunnelProcess();
          reject(
            new Error(
              "Timed out waiting for Cloudflare Quick Tunnel URL. Check your internet connection or use Same Wi-Fi mode."
            )
          );
        }
      }, 25000);

      const inspectChunk = (chunk) => {
        const text = chunk.toString("utf8");
        logTail = (logTail + text).slice(-1200);
        const match = text.match(TRY_CLOUDFLARE_RE);
        if (match && !settled) {
          settled = true;
          clearTimeout(timeoutId);
          resolve(match[0]);
        }
      };

      child.stdout?.on("data", inspectChunk);
      child.stderr?.on("data", inspectChunk);

      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeoutId);
          reject(err);
        }
      });

      child.on("exit", (code) => {
        if (this.tunnelProc === child) {
          this.tunnelProc = null;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timeoutId);
          reject(
            new Error(
              `cloudflared exited unexpectedly (code ${code ?? "null"}). ${logTail.slice(-240)}`
            )
          );
        } else if (this.state.mode === "tunnel" && this.state.active) {
          this._emit({
            active: false,
            status: "stopped",
            tunnelUrl: null,
            activeBaseUrl: null,
          });
        }
      });
    });
  }

  async start({ mode = "lan", preferredLanIp = null } = {}) {
    const cleanMode = mode === "tunnel" ? "tunnel" : "lan";
    this._emit({
      mode: cleanMode,
      status: "starting",
      error: null,
    });

    try {
      const syncPort = await this._ensureProxyStarted();
      const lanCandidates = detectLanIpAddresses();
      const matchedPreferred =
        preferredLanIp &&
        lanCandidates.find((c) => c.address === String(preferredLanIp).trim());
      const bestCandidate = matchedPreferred || lanCandidates[0] || null;
      const bestIp = bestCandidate ? bestCandidate.address : "127.0.0.1";
      const lanUrl = `http://${bestIp}:${syncPort}`;
      const serializedCandidates = lanCandidates.map(
        ({ name, address, label, isWifi, isEthernet }) => ({
          name,
          address,
          label,
          isWifi,
          isEthernet,
        })
      );

      if (cleanMode === "lan") {
        await this._stopTunnelProcess();
        return this._emit({
          active: true,
          mode: "lan",
          status: "active",
          lanIp: bestIp,
          lanUrl,
          lanCandidates: serializedCandidates,
          tunnelUrl: null,
          activeBaseUrl: lanUrl,
          syncPort,
          error: null,
        });
      }

      // Remote tunnel mode
      const tunnelUrl = await this._startCloudflaredTunnel(syncPort);
      return this._emit({
        active: true,
        mode: "tunnel",
        status: "active",
        lanIp: bestIp,
        lanUrl,
        lanCandidates: serializedCandidates,
        tunnelUrl,
        activeBaseUrl: tunnelUrl,
        syncPort,
        error: null,
      });
    } catch (err) {
      const msg = err && err.message ? String(err.message) : String(err);
      return this._emit({
        active: false,
        status: "error",
        tunnelUrl: null,
        activeBaseUrl: null,
        error: msg,
      });
    }
  }

  async stop() {
    await this._stopTunnelProcess();
    if (this.proxyServer) {
      const srv = this.proxyServer;
      this.proxyServer = null;
      this.syncPort = null;
      await new Promise((resolve) => {
        try {
          srv.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
    return this._emit({
      active: false,
      status: "stopped",
      downloadProgress: 0,
      tunnelUrl: null,
      activeBaseUrl: null,
      syncPort: null,
      error: null,
    });
  }
}

module.exports = {
  SyncManager,
  detectLanIpAddresses,
};
