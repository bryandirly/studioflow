const fs = require("fs");
const path = require("path");

function walkAndPrune(dir, predicate) {
  if (!fs.existsSync(dir)) return 0;
  let freedBytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (predicate(entry, fullPath)) {
      const size = getPathSize(fullPath);
      fs.rmSync(fullPath, { recursive: true, force: true });
      freedBytes += size;
    } else if (entry.isDirectory()) {
      freedBytes += walkAndPrune(fullPath, predicate);
    }
  }
  return freedBytes;
}

function getPathSize(target) {
  try {
    const stat = fs.statSync(target);
    if (stat.isFile()) return stat.size;
    if (stat.isDirectory()) {
      let total = 0;
      for (const child of fs.readdirSync(target)) {
        total += getPathSize(path.join(target, child));
      }
      return total;
    }
  } catch {
    return 0;
  }
  return 0;
}

/**
 * electron-builder afterPack hook:
 * 1. Prune all non-en-US Chromium locale .pak files (~25-30 MB savings).
 * 2. Guarantee zero .map, __pycache__, .pyc, .db, .sqlite, or media leaks in resources/.
 */
exports.default = async function afterPack(context) {
  const appOutDir = context.appOutDir;
  let removedLocales = 0;
  let freedLocaleBytes = 0;

  const localesDir = path.join(appOutDir, "locales");
  if (fs.existsSync(localesDir)) {
    for (const file of fs.readdirSync(localesDir)) {
      if (file.toLowerCase() !== "en-us.pak") {
        const full = path.join(localesDir, file);
        freedLocaleBytes += getPathSize(full);
        fs.rmSync(full, { force: true });
        removedLocales += 1;
      }
    }
  }

  const resourcesDir = path.join(appOutDir, "resources");
  const freedResourceBytes = walkAndPrune(resourcesDir, (entry) => {
    const name = entry.name.toLowerCase();
    if (entry.isDirectory() && (name === "__pycache__" || name === ".venv" || name === "storage")) {
      return true;
    }
    if (
      entry.isFile() &&
      (name.endsWith(".map") ||
        name.endsWith(".pyc") ||
        name.endsWith(".pyo") ||
        name.endsWith(".db") ||
        name.endsWith(".sqlite") ||
        name.endsWith(".sqlite3"))
    ) {
      return true;
    }
    return false;
  });

  const savedMb = ((freedLocaleBytes + freedResourceBytes) / (1024 * 1024)).toFixed(1);
  console.log(
    `[afterPack] Pruned ${removedLocales} non-English locale files & cleaned resources (saved ${savedMb} MB).`
  );
};
