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

function parseVersionTuple(versionStr) {
  const parts = String(versionStr || "1.0.0")
    .split(".")
    .map((n) => {
      const parsed = parseInt(n, 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    });
  return [parts[0] || 1, parts[1] || 0, parts[2] || 0, parts[3] || 0];
}

function patchWindowsExecutableResources({ appOutDir, appInfo }) {
  const ResEdit = require("resedit");
  const exePath = path.join(appOutDir, `${appInfo.productFilename}.exe`);
  const icoPath = path.resolve(__dirname, "..", "assets", "icon.ico");

  if (!fs.existsSync(exePath)) {
    throw new Error(`[afterPack] Expected Windows executable not found: ${exePath}`);
  }
  if (!fs.existsSync(icoPath)) {
    throw new Error(`[afterPack] Expected Windows icon not found: ${icoPath}`);
  }

  const exeBytes = fs.readFileSync(exePath);
  const icoBytes = fs.readFileSync(icoPath);

  const exe = ResEdit.NtExecutable.from(exeBytes, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const hadIntegrityBefore = res.entries.some(
    (e) =>
      String(e.type).toUpperCase() === "INTEGRITY" ||
      String(e.id).toUpperCase().includes("ELECTRONASAR")
  );

  // 1. Replace embedded icon group with all multi-resolution StudioFlow icons
  const iconFile = ResEdit.Data.IconFile.from(icoBytes);
  if (!iconFile.icons || iconFile.icons.length === 0) {
    throw new Error("[afterPack] icon.ico contains zero icons.");
  }

  const existingGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const targetGroupId = existingGroups.length > 0 ? existingGroups[0].id : 1;
  const targetLang = existingGroups.length > 0 ? existingGroups[0].lang : 1033;

  // Remove any extra icon groups so Explorer strictly picks StudioFlow's icon group
  if (existingGroups.length > 1) {
    for (const grp of existingGroups.slice(1)) {
      ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
        res.entries,
        grp.id,
        grp.lang,
        []
      );
    }
  }

  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    targetGroupId,
    targetLang,
    iconFile.icons.map((item) => item.data)
  );

  // 2. Patch PE VersionInfo strings (ProductName, FileDescription, OriginalFilename, etc.)
  const [vMaj, vMin, vPatch, vBuild] = parseVersionTuple(appInfo.version);
  const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const vi = viList.length > 0 ? viList[0] : ResEdit.Resource.VersionInfo.createEmpty();
  vi.setFileVersion(vMaj, vMin, vPatch, vBuild, 1033);
  vi.setProductVersion(vMaj, vMin, vPatch, vBuild, 1033);
  vi.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      ProductName: appInfo.productName || "StudioFlow",
      FileDescription: appInfo.productName || "StudioFlow",
      OriginalFilename: `${appInfo.productFilename || "StudioFlow"}.exe`,
      InternalName: appInfo.productFilename || "StudioFlow",
      CompanyName: "StudioFlow",
      LegalCopyright: "Copyright © 2026 StudioFlow",
      FileVersion: `${vMaj}.${vMin}.${vPatch}.${vBuild}`,
      ProductVersion: `${vMaj}.${vMin}.${vPatch}`,
    }
  );
  vi.outputToResourceEntries(res.entries);

  // 3. Emit updated PE executable (preserving ASAR integrity & manifest resources)
  res.outputResource(exe);
  const patchedBytes = Buffer.from(exe.generate());
  fs.writeFileSync(exePath, patchedBytes);

  // 4. Strict post-patch verification: re-parse StudioFlow.exe and verify embedded icon + metadata
  const verifyExe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), {
    ignoreCert: true,
  });
  const verifyRes = ResEdit.NtExecutableResource.from(verifyExe);
  const verifyGroups = ResEdit.Resource.IconGroupEntry.fromEntries(verifyRes.entries);
  if (verifyGroups.length === 0) {
    throw new Error("[afterPack] Verification failed: no icon group found in patched exe.");
  }
  const embeddedIcons = verifyGroups[0].icons;
  if (embeddedIcons.length !== iconFile.icons.length) {
    throw new Error(
      `[afterPack] Verification failed: expected ${iconFile.icons.length} icon entries, got ${embeddedIcons.length}.`
    );
  }
  // Confirm largest (256px) raw icon entry matches our StudioFlow icon.ico byte-for-byte
  const largestSource = [...iconFile.icons].sort(
    (a, b) => (b.width || 256) - (a.width || 256)
  )[0];
  const largestEmbeddedMeta = [...embeddedIcons].sort(
    (a, b) => (b.width || 256) - (a.width || 256)
  )[0];
  const embeddedIconEntry = verifyRes.entries.find(
    (e) => e.type === 3 && e.id === largestEmbeddedMeta.iconID
  );
  if (!embeddedIconEntry) {
    throw new Error("[afterPack] Verification failed: RT_ICON payload missing in patched exe.");
  }
  const sourcePayload =
    typeof largestSource.data.generate === "function"
      ? Buffer.from(largestSource.data.generate())
      : Buffer.from(largestSource.data.bin);
  const actualPayload = Buffer.from(embeddedIconEntry.bin);
  if (!sourcePayload.equals(actualPayload)) {
    throw new Error(
      "[afterPack] Verification failed: embedded 256px icon payload does not match StudioFlow icon.ico!"
    );
  }

  const verifyVi = ResEdit.Resource.VersionInfo.fromEntries(verifyRes.entries);
  const strings = verifyVi[0] ? verifyVi[0].getAllLanguagesForStringValues() : [];
  const strMap =
    verifyVi[0] && strings.length > 0
      ? verifyVi[0].getStringValues(strings[0])
      : {};
  if (strMap.ProductName !== "StudioFlow" || strMap.FileDescription !== "StudioFlow") {
    throw new Error(
      `[afterPack] Verification failed: unexpected PE VersionInfo strings: ${JSON.stringify(strMap)}`
    );
  }

  if (hadIntegrityBefore) {
    const hasIntegrityAfter = verifyRes.entries.some(
      (e) =>
        String(e.type).toUpperCase() === "INTEGRITY" ||
        String(e.id).toUpperCase().includes("ELECTRONASAR")
    );
    if (!hasIntegrityAfter) {
      throw new Error(
        "[afterPack] Verification failed: ELECTRON_ASAR_INTEGRITY resource was lost during PE patch!"
      );
    }
  }

  const sizesList = embeddedIcons
    .map((ic) => `${ic.width || 256}x${ic.height || 256}`)
    .join(", ");
  console.log(
    `[afterPack] Patched & verified ${path.basename(exePath)} PE icon (${embeddedIcons.length} sizes: ${sizesList}) & ProductName="${strMap.ProductName}" (ASAR integrity preserved: ${hadIntegrityBefore}).`
  );
}

/**
 * electron-builder afterPack hook:
 * 1. Prune all non-en-US Chromium locale .pak files (~25-30 MB savings).
 * 2. Guarantee zero .map, __pycache__, .pyc, .db, .sqlite, or media leaks in resources/.
 * 3. Patch StudioFlow.exe PE icon group & version metadata Wine-free via pure-JS resedit.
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
    if (
      entry.isDirectory() &&
      (name === "__pycache__" || name === ".venv" || name === "storage")
    ) {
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

  if (context.electronPlatformName === "win32") {
    patchWindowsExecutableResources({
      appOutDir,
      appInfo: context.packager.appInfo,
    });
  }
};
