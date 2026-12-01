const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function windowsToWslPath(winPath) {
  if (!winPath) return "";
  const normalized = String(winPath).replace(/\\/g, "/");
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  if (match) {
    return `/mnt/${match[1].toLowerCase()}/${match[2]}`;
  }
  return normalized;
}

function findFreePort(preferredPort = 8000) {
  const tryPort = (port) =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.unref();
      server.on("error", () => resolve(null));
      server.listen(port, "127.0.0.1", () => {
        const addr = server.address();
        const boundPort = typeof addr === "object" && addr ? addr.port : port;
        server.close(() => resolve(boundPort));
      });
    });

  return tryPort(preferredPort).then((bound) => (bound ? bound : tryPort(0)));
}

function detectWslDistro() {
  if (process.platform !== "win32") return null;
  try {
    const raw = execFileSync("wsl.exe", ["-l", "-q"], {
      windowsHide: true,
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const text = raw.toString("utf16le").replace(/\u0000/g, "");
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^docker-desktop/i.test(l));
    if (lines.length === 0) return null;
    const ubuntu = lines.find((l) => /^ubuntu/i.test(l));
    return ubuntu || lines[0];
  } catch {
    return null;
  }
}

function probeWslStandaloneVenv(distro) {
  if (process.platform !== "win32") return null;
  try {
    const args = [];
    if (distro) args.push("-d", distro);
    args.push(
      "--",
      "bash",
      "-lc",
      'test -x "$HOME/.local/share/studioflow/venv/bin/python" && printf "%s" "$HOME/.local/share/studioflow/venv/bin/python"'
    );
    const out = execFileSync("wsl.exe", args, {
      windowsHide: true,
      timeout: 8000,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
    if (out) {
      return {
        mode: "wsl",
        distro,
        pythonPath: out,
        label: `WSL2 (${distro || "default"})`,
      };
    }
  } catch {
    // WSL not installed or standalone venv not provisioned yet
  }
  return null;
}

function detectPythonRuntime({ isPackaged, repoRoot }) {
  // 1. Explicit override via environment variable
  const envPy = (process.env.STUDIOFLOW_PYTHON || "").trim();
  if (envPy && fs.existsSync(envPy)) {
    return {
      mode: "native",
      pythonPath: envPy,
      label: "Custom Python",
    };
  }

  // 2. Native Windows standalone runtime (%LOCALAPPDATA%\StudioFlow\runtime\venv)
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || "";
    if (localAppData) {
      const winVenvPython = path.join(
        localAppData,
        "StudioFlow",
        "runtime",
        "venv",
        "Scripts",
        "python.exe"
      );
      if (fs.existsSync(winVenvPython)) {
        return {
          mode: "native",
          pythonPath: winVenvPython,
          label: "Windows Python Runtime",
        };
      }
    }

    // 3. Standalone WSL2 CUDA runtime (~/.local/share/studioflow/venv)
    const distro = detectWslDistro();
    const wslRuntime = probeWslStandaloneVenv(distro);
    if (wslRuntime) {
      return wslRuntime;
    }
  } else {
    // Linux / macOS standalone external runtime (~/.local/share/studioflow/venv)
    const home = process.env.HOME || "";
    if (home) {
      const unixVenvPython = path.join(
        home,
        ".local",
        "share",
        "studioflow",
        "venv",
        "bin",
        "python"
      );
      if (fs.existsSync(unixVenvPython)) {
        return {
          mode: "native",
          pythonPath: unixVenvPython,
          label: "Standalone Python Runtime",
        };
      }
    }
  }

  // 4. Unpackaged dev-only fallback (NEVER used in packaged installers)
  if (!isPackaged && repoRoot) {
    const devCandidates = [
      path.join(repoRoot, "backend", ".venv", "Scripts", "python.exe"),
      path.join(repoRoot, "backend", ".venv", "bin", "python"),
    ];
    for (const candidate of devCandidates) {
      if (fs.existsSync(candidate)) {
        return {
          mode: "native",
          pythonPath: candidate,
          label: "Development venv",
        };
      }
    }
  }

  return null;
}

function checkHealthOnce(port) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/health",
        timeout: 1500,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

class BackendManager {
  constructor({ isPackaged, backendDir, repoRoot, onLog }) {
    this.isPackaged = isPackaged;
    this.backendDir = backendDir;
    this.repoRoot = repoRoot;
    this.onLog = typeof onLog === "function" ? onLog : () => {};
    this.proc = null;
    this.port = 8000;
    this.runtime = null;
    this.dataDir = null;
    this.recentLogs = [];
  }

  _recordLog(line) {
    const text = String(line || "").trim();
    if (!text) return;
    this.recentLogs.push(text);
    if (this.recentLogs.length > 60) {
      this.recentLogs.shift();
    }
    this.onLog(text);
  }

  async start({ dataDir, preferredPort = 8000 }) {
    await this.stop();

    fs.mkdirSync(dataDir, { recursive: true });
    this.dataDir = dataDir;

    const runtime = detectPythonRuntime({
      isPackaged: this.isPackaged,
      repoRoot: this.repoRoot,
    });
    if (!runtime) {
      const err = new Error(
        "Local Python audio engine is not installed yet. Click 'Install Local Audio Engine' to set up StudioFlow's standalone runtime."
      );
      err.code = "RUNTIME_MISSING";
      throw err;
    }

    this.runtime = runtime;
    this.port = await findFreePort(preferredPort);
    this.recentLogs = [];

    if (runtime.mode === "wsl") {
      const wslBackendDir = windowsToWslPath(this.backendDir);
      const wslDataDir = windowsToWslPath(dataDir);
      const bashCmd = [
        'export PATH="$HOME/.local/bin:$HOME/.local/share/studioflow/venv/bin:$PATH"',
        `export STUDIOFLOW_DATA_DIR=${shellQuote(wslDataDir)}`,
        `export STUDIOFLOW_HOST='127.0.0.1'`,
        `export STUDIOFLOW_PORT='${this.port}'`,
        `cd ${shellQuote(wslBackendDir)}`,
        `exec ${shellQuote(runtime.pythonPath)} -m uvicorn app.main:app --host 127.0.0.1 --port ${this.port}`,
      ].join(" && ");

      const wslArgs = [];
      if (runtime.distro) wslArgs.push("-d", runtime.distro);
      wslArgs.push("--", "bash", "-lc", bashCmd);

      // Forward STUDIOFLOW_DATA_DIR via BOTH WSLENV (/up = Windows->WSL path translation)
      // AND explicit bash export above so FastAPI never falls back to a blank default DB.
      const existingWslEnv = (process.env.WSLENV || "").trim();
      const wslEnvEntries = existingWslEnv
        ? existingWslEnv.split(":").filter((e) => e && !/^STUDIOFLOW_DATA_DIR(\/|$)/i.test(e))
        : [];
      wslEnvEntries.push("STUDIOFLOW_DATA_DIR/up");

      this.proc = spawn("wsl.exe", wslArgs, {
        env: {
          ...process.env,
          STUDIOFLOW_DATA_DIR: dataDir,
          WSLENV: wslEnvEntries.join(":"),
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } else {
      const env = {
        ...process.env,
        STUDIOFLOW_DATA_DIR: dataDir,
        STUDIOFLOW_HOST: "127.0.0.1",
        STUDIOFLOW_PORT: String(this.port),
      };
      if (process.platform !== "win32" && process.env.HOME) {
        const localBin = path.join(process.env.HOME, ".local", "bin");
        env.PATH = `${localBin}:${path.dirname(runtime.pythonPath)}:${env.PATH || ""}`;
      }
      this.proc = spawn(
        runtime.pythonPath,
        [
          "-m",
          "uvicorn",
          "app.main:app",
          "--host",
          "127.0.0.1",
          "--port",
          String(this.port),
        ],
        {
          cwd: this.backendDir,
          env,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        }
      );
    }

    let exitedEarly = false;
    let exitCode = null;
    this.proc.stdout.on("data", (chunk) => this._recordLog(chunk.toString("utf8")));
    this.proc.stderr.on("data", (chunk) => this._recordLog(chunk.toString("utf8")));
    this.proc.on("exit", (code) => {
      exitedEarly = true;
      exitCode = code;
    });

    // Poll /api/health until backend responds 200 OK (up to 45s)
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      if (exitedEarly) {
        const tail = this.recentLogs.slice(-8).join("\n");
        throw new Error(
          `Audio engine exited unexpectedly (code ${exitCode}).\n${tail}`
        );
      }
      const ok = await checkHealthOnce(this.port);
      if (ok) {
        return {
          port: this.port,
          apiBaseUrl: `http://127.0.0.1:${this.port}`,
          runtimeMode: runtime.label,
        };
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    await this.stop();
    const tail = this.recentLogs.slice(-8).join("\n");
    throw new Error(`Timed out waiting for StudioFlow audio engine on port ${this.port}.\n${tail}`);
  }

  async stop() {
    const proc = this.proc;
    const runtime = this.runtime;
    const port = this.port;
    this.proc = null;

    if (proc && proc.pid) {
      if (process.platform === "win32") {
        try {
          execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
            windowsHide: true,
            timeout: 5000,
            stdio: "ignore",
          });
        } catch {
          try {
            proc.kill("SIGKILL");
          } catch {
            // Already exited
          }
        }
      } else {
        try {
          proc.kill("SIGTERM");
        } catch {
          // Already exited
        }
      }
    }

    // Ensure WSL child uvicorn process exits cleanly too (zero zombie processes)
    if (process.platform === "win32" && runtime && runtime.mode === "wsl" && port) {
      try {
        const args = [];
        if (runtime.distro) args.push("-d", runtime.distro);
        args.push(
          "--",
          "bash",
          "-lc",
          `pkill -TERM -f 'uvicorn app.main:app --host 127.0.0.1 --port ${port}' >/dev/null 2>&1 || true`
        );
        execFileSync("wsl.exe", args, {
          windowsHide: true,
          timeout: 4000,
          stdio: "ignore",
        });
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

module.exports = {
  BackendManager,
  detectPythonRuntime,
  findFreePort,
  windowsToWslPath,
};
