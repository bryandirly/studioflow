#!/usr/bin/env node
/**
 * StudioFlow v1.0.10 — Cloud Android Project Configurator.
 * Executed automatically inside GitHub Actions after `npx cap add android`:
 *  - Sets deterministic monotonic versionCode (`major*10000 + minor*100 + patch`) & versionName
 *  - Configures Gradle `signingConfigs.release` from environment variables (permanent release keystore)
 *  - Adds `androidx.media:media:1.7.0` for native MediaSessionCompat & MediaStyle notifications
 *  - Installs StudioFlow app launcher icons + 9 crisp monochrome notification/media vector drawables
 *  - Generates `res/xml/network_security_config.xml` & `res/xml/file_paths.xml` (for FileProvider APK install)
 *  - Patches `AndroidManifest.xml` (LAN cleartext, `REQUEST_INSTALL_PACKAGES`, `studioflow://pair` deep-link,
 *    and `MediaPlaybackService` with `android:stopWithTask="false"`)
 *  - Generates `MediaPlaybackService.java`, `StudioFlowMediaPlugin.java`, `MobileUpdaterPlugin.java`
 *    (Path A instant SHA-256 verified OTA Web Bundle update with crash-safe auto-rollback +
 *     Path B in-app APK download & native FileProvider installer), and `MainActivity.java`
 *    (split top/bottom SystemBarSplitDrawable + `AudioManager.STREAM_MUSIC` + OTA boot watchdog).
 */

import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const androidRoot = path.join(repoRoot, "frontend", "android");
const appDir = path.join(androidRoot, "app");
const resDir = path.join(appDir, "src", "main", "res");
const drawableResDir = path.join(resDir, "drawable");
const xmlResDir = path.join(resDir, "xml");
const javaPkgDir = path.join(appDir, "src", "main", "java", "com", "studioflow", "mobile");
const manifestPath = path.join(appDir, "src", "main", "AndroidManifest.xml");
const buildGradlePath = path.join(appDir, "build.gradle");
const iconSrc = path.join(repoRoot, "electron", "assets", "icon.png");

const MOBILE_NATIVE_VERSION = 2;

if (!fs.existsSync(manifestPath)) {
  console.error(`Android project not found at ${androidRoot}. Run 'npx cap add android' first.`);
  process.exit(1);
}

// 1. Sync deterministic monotonic versionCode / versionName, release signingConfig, & androidx.media dependency
const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const versionName = String(rootPkg.version || "1.0.10").replace(/^v/i, "");
const [maj = 1, min = 0, pat = 10] = versionName.split(".").map((n) => parseInt(n, 10) || 0);
const versionCode = maj * 10000 + min * 100 + pat;

if (fs.existsSync(buildGradlePath)) {
  let gradle = fs.readFileSync(buildGradlePath, "utf8");
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);

  if (!gradle.includes("signingConfigs")) {
    const signingBlock = `    signingConfigs {
        release {
            def ksPath = System.getenv("KEYSTORE_FILE")
            if (ksPath != null && !ksPath.trim().isEmpty()) {
                storeFile file(ksPath)
                storePassword System.getenv("KEYSTORE_PASSWORD") ?: ""
                keyAlias System.getenv("KEY_ALIAS") ?: "studioflow"
                keyPassword System.getenv("KEY_PASSWORD") ?: ""
            }
        }
    }
    buildTypes {`;
    gradle = gradle.replace(/buildTypes\s*\{/, signingBlock);
  }

  if (!gradle.includes("signingConfig signingConfigs.release")) {
    gradle = gradle.replace(
      /(buildTypes\s*\{\s*release\s*\{)/,
      `$1\n            if (System.getenv("KEYSTORE_FILE")) {\n                signingConfig signingConfigs.release\n            }`
    );
  }

  if (!gradle.includes("androidx.media:media:")) {
    gradle = gradle.replace(
      /dependencies\s*\{/,
      `dependencies {\n    implementation "androidx.media:media:1.7.0"`
    );
  }

  fs.writeFileSync(buildGradlePath, gradle, "utf8");
  console.log(
    `[StudioFlow Android] Set versionName=${versionName}, versionCode=${versionCode}, nativeVersion=${MOBILE_NATIVE_VERSION}, signingConfigs.release & androidx.media:media:1.7.0`
  );
}

// 2. Copy/resize StudioFlow launcher icons cleanly
if (fs.existsSync(iconSrc)) {
  const mipmapSizes = [
    ["mipmap-mdpi", 48],
    ["mipmap-hdpi", 72],
    ["mipmap-xhdpi", 96],
    ["mipmap-xxhdpi", 144],
    ["mipmap-xxxhdpi", 192],
  ];
  for (const [folder, size] of mipmapSizes) {
    const targetDir = path.join(resDir, folder);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const fname of ["ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"]) {
      const dest = path.join(targetDir, fname);
      try {
        execFileSync("convert", [iconSrc, "-resize", `${size}x${size}`, dest], {
          stdio: "ignore",
        });
      } catch {
        fs.copyFileSync(iconSrc, dest);
      }
    }
  }
  console.log("[StudioFlow Android] Installed StudioFlow launcher icons.");
}

// 2b. Generate crisp monochrome notification small icon & Spotify-style media action vectors
fs.mkdirSync(drawableResDir, { recursive: true });
const vectorDrawables = {
  "ic_stat_studioflow.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M11,5.2L19,3.5v11.1c0,1.95 -1.68,3.4 -3.65,3.4c-1.76,0 -3.15,-1.18 -3.15,-2.75c0,-1.55 1.38,-2.75 3.15,-2.75c0.63,0 1.21,0.16 1.65,0.44V7.85l-4,0.85v8.05c0,1.95 -1.68,3.4 -3.65,3.4c-1.76,0 -3.15,-1.18 -3.15,-2.75c0,-1.55 1.38,-2.75 3.15,-2.75c0.63,0 1.21,0.16 1.65,0.44V5.2z" />
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M4.2,9.2c0.66,0 1.2,0.54 1.2,1.2v3.6c0,0.66 -0.54,1.2 -1.2,1.2S3,14.66 3,14V10.4C3,9.74 3.54,9.2 4.2,9.2z" />
</vector>
`,
  "ic_notif_prev.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M6,6h2v12H6V6zM9.5,12l8.5,6V6l-8.5,6z" />
</vector>
`,
  "ic_notif_play.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M8,5v14l11,-7L8,5z" />
</vector>
`,
  "ic_notif_pause.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M6,19h4V5H6v14zM14,5v14h4V5h-4z" />
</vector>
`,
  "ic_notif_next.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M6,18l8.5,-6L6,6v12zM16,6v12h2V6h-2z" />
</vector>
`,
  "ic_notif_heart_outline.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M16.5,3c-1.74,0 -3.41,0.81 -4.5,2.09C10.91,3.81 9.24,3 7.5,3 4.42,3 2,5.42 2,8.5c0,3.78 3.4,6.86 8.55,11.54L12,21.35l1.45,-1.32C18.6,15.36 22,12.28 22,8.5 22,5.42 19.58,3 16.5,3zM12.1,18.55l-0.1,0.1 -0.1,-0.1C7.14,14.24 4,11.39 4,8.5 4,6.5 5.5,5 7.5,5c1.54,0 3.04,0.99 3.57,2.36h1.87C13.46,5.99 14.96,5 16.5,5c2,0 3.5,1.5 3.5,3.5 0,2.89 -3.14,5.74 -7.9,10.05z" />
</vector>
`,
  "ic_notif_heart_filled.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M12,21.35l-1.45,-1.32C5.4,15.36 2,12.28 2,8.5 2,5.42 4.42,3 7.5,3c1.74,0 3.41,0.81 4.5,2.09C13.09,3.81 14.76,3 16.5,3 19.58,3 22,5.42 22,8.5c0,3.78 -3.4,6.86 -8.55,11.54L12,21.35z" />
</vector>
`,
  "ic_notif_shuffle.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#B3FFFFFF"
        android:pathData="M10.59,9.17L5.41,4 4,5.41l5.17,5.17 1.42,-1.41zM14.5,4l2.04,2.04L4,18.59 5.41,20 17.96,7.46 20,9.5V4h-5.5zM14.83,13.41l-1.41,1.41 3.13,3.13L14.5,20H20v-5.5l-2.04,2.04 -3.13,-3.13z" />
</vector>
`,
  "ic_notif_shuffle_on.xml": `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M10.59,8.17L5.41,3 4,4.41l5.17,5.17 1.42,-1.41zM14.5,3l2.04,2.04L4,17.59 5.41,19 17.96,6.46 20,8.5V3h-5.5zM14.83,12.41l-1.41,1.41 3.13,3.13L14.5,19H20v-5.5l-2.04,2.04 -3.13,-3.13z" />
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M12,21.5m-1.5,0a1.5,1.5 0,1 1,3 0a1.5,1.5 0,1 1,-3 0" />
</vector>
`,
};

for (const [name, xml] of Object.entries(vectorDrawables)) {
  fs.writeFileSync(path.join(drawableResDir, name), xml, "utf8");
}
console.log(
  `[StudioFlow Android] Wrote ${Object.keys(vectorDrawables).length} monochrome notification & media vector drawables.`
);

// 3. Write res/xml/network_security_config.xml & res/xml/file_paths.xml (FileProvider for in-app APK install)
fs.mkdirSync(xmlResDir, { recursive: true });
const networkSecurityXml = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
</network-security-config>
`;
fs.writeFileSync(path.join(xmlResDir, "network_security_config.xml"), networkSecurityXml, "utf8");

const filePathsXml = `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-path name="my_images" path="." />
    <external-cache-path name="apk_updates" path="." />
    <cache-path name="internal_updates" path="." />
    <files-path name="files_root" path="." />
</paths>
`;
fs.writeFileSync(path.join(xmlResDir, "file_paths.xml"), filePathsXml, "utf8");
console.log("[StudioFlow Android] Wrote res/xml/network_security_config.xml and res/xml/file_paths.xml.");

// 4. Patch AndroidManifest.xml (permissions including REQUEST_INSTALL_PACKAGES, cleartext LAN, deep-link, MediaPlaybackService)
let manifest = fs.readFileSync(manifestPath, "utf8");

const requiredPermissions = [
  "android.permission.INTERNET",
  "android.permission.ACCESS_NETWORK_STATE",
  "android.permission.WAKE_LOCK",
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.CAMERA",
  "android.permission.REQUEST_INSTALL_PACKAGES",
];

for (const perm of requiredPermissions) {
  if (!manifest.includes(perm)) {
    manifest = manifest.replace(
      "<application",
      `    <uses-permission android:name="${perm}" />\n\n    <application`
    );
  }
}

if (!manifest.includes("android:usesCleartextTraffic")) {
  manifest = manifest.replace(
    "<application",
    `<application\n        android:usesCleartextTraffic="true"`
  );
}

if (!manifest.includes("android:networkSecurityConfig")) {
  manifest = manifest.replace(
    "<application",
    `<application\n        android:networkSecurityConfig="@xml/network_security_config"`
  );
}

const deepLinkFilter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="studioflow" android:host="pair" />
            </intent-filter>`;

if (!manifest.includes('android:scheme="studioflow"')) {
  manifest = manifest.replace("</activity>", `${deepLinkFilter}\n        </activity>`);
}

const mediaServiceEntry = `
        <service
            android:name=".MediaPlaybackService"
            android:enabled="true"
            android:exported="false"
            android:stopWithTask="false"
            android:foregroundServiceType="mediaPlayback" />`;

if (!manifest.includes("MediaPlaybackService")) {
  manifest = manifest.replace("</application>", `${mediaServiceEntry}\n    </application>`);
} else if (!manifest.includes('android:stopWithTask="false"')) {
  manifest = manifest.replace(
    'android:name=".MediaPlaybackService"',
    'android:name=".MediaPlaybackService"\n            android:stopWithTask="false"'
  );
}

fs.writeFileSync(manifestPath, manifest, "utf8");
console.log(
  "[StudioFlow Android] Patched AndroidManifest.xml with LAN security config, REQUEST_INSTALL_PACKAGES, deep-link & MediaPlaybackService."
);

// 5. Write native MediaPlaybackService.java, StudioFlowMediaPlugin.java, MobileUpdaterPlugin.java & MainActivity.java
fs.mkdirSync(javaPkgDir, { recursive: true });

const mediaServiceJava = `package com.studioflow.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Shader;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import android.util.Base64;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.io.File;
import java.net.URLDecoder;

public class MediaPlaybackService extends Service {
    public static final String CHANNEL_ID = "studioflow_media_playback";
    public static final int NOTIFICATION_ID = 4108;

    public static final String ACTION_UPDATE = "com.studioflow.mobile.ACTION_UPDATE";
    public static final String ACTION_PLAY = "com.studioflow.mobile.ACTION_PLAY";
    public static final String ACTION_PAUSE = "com.studioflow.mobile.ACTION_PAUSE";
    public static final String ACTION_NEXT = "com.studioflow.mobile.ACTION_NEXT";
    public static final String ACTION_PREV = "com.studioflow.mobile.ACTION_PREV";
    public static final String ACTION_STOP = "com.studioflow.mobile.ACTION_STOP";
    public static final String ACTION_TOGGLE_LIKE = "com.studioflow.mobile.ACTION_TOGGLE_LIKE";
    public static final String ACTION_TOGGLE_SHUFFLE = "com.studioflow.mobile.ACTION_TOGGLE_SHUFFLE";

    public static final String CUSTOM_ACTION_TOGGLE_LIKE = "com.studioflow.mobile.CUSTOM_TOGGLE_LIKE";
    public static final String CUSTOM_ACTION_TOGGLE_SHUFFLE = "com.studioflow.mobile.CUSTOM_TOGGLE_SHUFFLE";

    private PowerManager.WakeLock wakeLock;
    private MediaSessionCompat mediaSession;
    private String cachedCoverKey = null;
    private Bitmap cachedCoverBitmap = null;
    private Bitmap fallbackArtworkBitmap = null;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();

        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StudioFlow::AudioPlayback");
            wakeLock.setReferenceCounted(false);
        }

        initMediaSession();
    }

    private void initMediaSession() {
        if (mediaSession != null) return;
        mediaSession = new MediaSessionCompat(this, "StudioFlowMediaSession");
        mediaSession.setCallback(new MediaSessionCompat.Callback() {
            @Override
            public void onPlay() {
                StudioFlowMediaPlugin.emitAction("play");
            }

            @Override
            public void onPause() {
                StudioFlowMediaPlugin.emitAction("pause");
            }

            @Override
            public void onStop() {
                StudioFlowMediaPlugin.emitAction("pause");
                shutdownAndDismissNotification();
                stopSelf();
            }

            @Override
            public void onSkipToNext() {
                StudioFlowMediaPlugin.emitAction("next");
            }

            @Override
            public void onSkipToPrevious() {
                StudioFlowMediaPlugin.emitAction("prev");
            }

            @Override
            public void onSeekTo(long posMs) {
                StudioFlowMediaPlugin.emitSeekAction(Math.max(0L, posMs) / 1000.0);
            }

            @Override
            public void onCustomAction(String action, Bundle extras) {
                if (CUSTOM_ACTION_TOGGLE_LIKE.equals(action)) {
                    StudioFlowMediaPlugin.emitAction("toggleLike");
                } else if (CUSTOM_ACTION_TOGGLE_SHUFFLE.equals(action)) {
                    StudioFlowMediaPlugin.emitAction("toggleShuffle");
                }
            }
        });
        mediaSession.setActive(true);
    }

    private Bitmap getFallbackArtworkBitmap() {
        if (fallbackArtworkBitmap != null && !fallbackArtworkBitmap.isRecycled()) {
            return fallbackArtworkBitmap;
        }
        Bitmap bmp = Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        Paint bg = new Paint(Paint.ANTI_ALIAS_FLAG);
        bg.setShader(new LinearGradient(
            0f, 0f, 512f, 512f,
            Color.parseColor("#232328"),
            Color.parseColor("#111114"),
            Shader.TileMode.CLAMP
        ));
        canvas.drawRect(0f, 0f, 512f, 512f, bg);

        Paint glyph = new Paint(Paint.ANTI_ALIAS_FLAG);
        glyph.setColor(Color.parseColor("#9AFFFFFF"));
        glyph.setStyle(Paint.Style.FILL);
        canvas.drawCircle(206f, 326f, 34f, glyph);
        canvas.drawCircle(318f, 300f, 34f, glyph);
        canvas.drawRect(228f, 168f, 246f, 324f, glyph);
        canvas.drawRect(340f, 144f, 358f, 298f, glyph);
        canvas.drawRect(228f, 152f, 358f, 180f, glyph);

        fallbackArtworkBitmap = bmp;
        return bmp;
    }

    private Bitmap centerCropSquare512(Bitmap decoded) {
        if (decoded == null) return null;
        int w = decoded.getWidth();
        int h = decoded.getHeight();
        if (w <= 0 || h <= 0) return decoded;
        int side = Math.min(w, h);
        int x = Math.max(0, (w - side) / 2);
        int y = Math.max(0, (h - side) / 2);
        Bitmap cropped = (w == h) ? decoded : Bitmap.createBitmap(decoded, x, y, side, side);
        Bitmap scaled = (side == 512) ? cropped : Bitmap.createScaledBitmap(cropped, 512, 512, true);
        if (cropped != decoded && cropped != scaled) {
            cropped.recycle();
        }
        if (decoded != scaled) {
            decoded.recycle();
        }
        return scaled;
    }

    private File resolveCoverFile(String rawPath) {
        if (rawPath == null || rawPath.trim().isEmpty()) return null;
        String cleanPath = rawPath.trim();
        if (cleanPath.startsWith("file://")) {
            cleanPath = cleanPath.substring("file://".length());
        }
        File direct = new File(cleanPath);
        if (direct.exists() && direct.isFile()) return direct;

        try {
            String decoded = URLDecoder.decode(cleanPath, "UTF-8");
            File decodedFile = new File(decoded);
            if (decodedFile.exists() && decodedFile.isFile()) return decodedFile;
            File inFilesDir = new File(getFilesDir(), decoded.replaceFirst("^/+", ""));
            if (inFilesDir.exists() && inFilesDir.isFile()) return inFilesDir;
        } catch (Exception ignored) {
        }

        File relInFilesDir = new File(getFilesDir(), cleanPath.replaceFirst("^/+", ""));
        if (relInFilesDir.exists() && relInFilesDir.isFile()) return relInFilesDir;
        return null;
    }

    private Bitmap loadCoverBitmap(String rawPath, String coverBase64) {
        String key = (rawPath != null && !rawPath.trim().isEmpty())
            ? "p:" + rawPath.trim()
            : (coverBase64 != null && !coverBase64.isEmpty())
                ? "b64:" + coverBase64.hashCode()
                : "";

        if (key.isEmpty()) {
            cachedCoverKey = null;
            cachedCoverBitmap = null;
            return getFallbackArtworkBitmap();
        }
        if (key.equals(cachedCoverKey) && cachedCoverBitmap != null && !cachedCoverBitmap.isRecycled()) {
            return cachedCoverBitmap;
        }

        Bitmap result = null;
        try {
            File file = resolveCoverFile(rawPath);
            if (file != null) {
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);

                int sampleSize = 1;
                int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
                while (maxDim / sampleSize > 1024) {
                    sampleSize *= 2;
                }

                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inSampleSize = sampleSize;
                Bitmap decoded = BitmapFactory.decodeFile(file.getAbsolutePath(), opts);
                if (decoded != null) {
                    result = centerCropSquare512(decoded);
                }
            }
        } catch (Exception ignored) {
        }

        if (result == null && coverBase64 != null && !coverBase64.trim().isEmpty()) {
            try {
                String cleanB64 = coverBase64.trim();
                int commaIdx = cleanB64.indexOf(',');
                if (commaIdx >= 0) {
                    cleanB64 = cleanB64.substring(commaIdx + 1);
                }
                byte[] bytes = Base64.decode(cleanB64, Base64.DEFAULT);
                if (bytes != null && bytes.length > 0) {
                    Bitmap decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                    if (decoded != null) {
                        result = centerCropSquare512(decoded);
                    }
                }
            } catch (Exception ignored) {
            }
        }

        if (result != null) {
            cachedCoverKey = key;
            cachedCoverBitmap = result;
            return result;
        }
        return getFallbackArtworkBitmap();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            shutdownAndDismissNotification();
            stopSelf();
            return START_NOT_STICKY;
        } else if (ACTION_PLAY.equals(action)) {
            StudioFlowMediaPlugin.emitAction("play");
            return START_NOT_STICKY;
        } else if (ACTION_PAUSE.equals(action)) {
            StudioFlowMediaPlugin.emitAction("pause");
            return START_NOT_STICKY;
        } else if (ACTION_NEXT.equals(action)) {
            StudioFlowMediaPlugin.emitAction("next");
            return START_NOT_STICKY;
        } else if (ACTION_PREV.equals(action)) {
            StudioFlowMediaPlugin.emitAction("prev");
            return START_NOT_STICKY;
        } else if (ACTION_TOGGLE_LIKE.equals(action)) {
            StudioFlowMediaPlugin.emitAction("toggleLike");
            return START_NOT_STICKY;
        } else if (ACTION_TOGGLE_SHUFFLE.equals(action)) {
            StudioFlowMediaPlugin.emitAction("toggleShuffle");
            return START_NOT_STICKY;
        }

        initMediaSession();

        String title = intent.getStringExtra("title");
        String artist = intent.getStringExtra("artist");
        String album = intent.getStringExtra("album");
        String coverPath = intent.getStringExtra("coverPath");
        String coverBase64 = intent.getStringExtra("coverBase64");
        long durationMs = intent.getLongExtra("durationMs", 0L);
        long positionMs = intent.getLongExtra("positionMs", 0L);
        boolean isPlaying = intent.getBooleanExtra("isPlaying", false);
        boolean isLiked = intent.getBooleanExtra("isLiked", false);
        boolean shuffle = intent.getBooleanExtra("shuffle", false);

        if (title == null || title.isEmpty()) title = "StudioFlow";
        if (artist == null) artist = "";
        if (album == null || album.isEmpty()) album = "StudioFlow";

        if (isPlaying) {
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(4 * 60 * 60 * 1000L);
            }
        } else if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }

        Bitmap coverBmp = loadCoverBitmap(coverPath, coverBase64);

        if (mediaSession != null) {
            MediaMetadataCompat.Builder metaBuilder = new MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
                .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, album);
            if (durationMs > 0) {
                metaBuilder.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, durationMs);
            }
            if (coverBmp != null) {
                metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, coverBmp);
                metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, coverBmp);
                metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_DISPLAY_ICON, coverBmp);
            }
            mediaSession.setMetadata(metaBuilder.build());

            long supportedActions =
                PlaybackStateCompat.ACTION_PLAY |
                PlaybackStateCompat.ACTION_PAUSE |
                PlaybackStateCompat.ACTION_PLAY_PAUSE |
                PlaybackStateCompat.ACTION_SKIP_TO_NEXT |
                PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS |
                PlaybackStateCompat.ACTION_SEEK_TO |
                PlaybackStateCompat.ACTION_STOP;

            PlaybackStateCompat.CustomAction likeAction = new PlaybackStateCompat.CustomAction.Builder(
                CUSTOM_ACTION_TOGGLE_LIKE,
                isLiked ? "Unlike" : "Like",
                isLiked ? R.drawable.ic_notif_heart_filled : R.drawable.ic_notif_heart_outline
            ).build();

            PlaybackStateCompat.CustomAction shuffleAction = new PlaybackStateCompat.CustomAction.Builder(
                CUSTOM_ACTION_TOGGLE_SHUFFLE,
                shuffle ? "Shuffle On" : "Shuffle Off",
                shuffle ? R.drawable.ic_notif_shuffle_on : R.drawable.ic_notif_shuffle
            ).build();

            PlaybackStateCompat playbackState = new PlaybackStateCompat.Builder()
                .setActions(supportedActions)
                .setState(
                    isPlaying ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                    Math.max(0L, positionMs),
                    isPlaying ? 1.0f : 0.0f,
                    SystemClock.elapsedRealtime()
                )
                .addCustomAction(likeAction)
                .addCustomAction(shuffleAction)
                .build();
            mediaSession.setPlaybackState(playbackState);
            mediaSession.setActive(true);
        }

        Notification notification = buildNotification(title, artist, album, coverBmp, isPlaying, isLiked, shuffle);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        return START_NOT_STICKY;
    }

    private Notification buildNotification(
        String title,
        String artist,
        String album,
        Bitmap coverBmp,
        boolean isPlaying,
        boolean isLiked,
        boolean shuffle
    ) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentPi = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        PendingIntent prevPi = PendingIntent.getService(
            this, 1, new Intent(this, MediaPlaybackService.class).setAction(ACTION_PREV), piFlags
        );
        PendingIntent togglePi = PendingIntent.getService(
            this,
            2,
            new Intent(this, MediaPlaybackService.class).setAction(isPlaying ? ACTION_PAUSE : ACTION_PLAY),
            piFlags
        );
        PendingIntent nextPi = PendingIntent.getService(
            this, 3, new Intent(this, MediaPlaybackService.class).setAction(ACTION_NEXT), piFlags
        );
        PendingIntent likePi = PendingIntent.getService(
            this, 4, new Intent(this, MediaPlaybackService.class).setAction(ACTION_TOGGLE_LIKE), piFlags
        );
        PendingIntent shufflePi = PendingIntent.getService(
            this, 5, new Intent(this, MediaPlaybackService.class).setAction(ACTION_TOGGLE_SHUFFLE), piFlags
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_studioflow)
            .setContentTitle(title)
            .setContentText(artist)
            .setSubText(album)
            .setContentIntent(contentPi)
            .setOngoing(isPlaying)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(R.drawable.ic_notif_prev, "Previous", prevPi)
            .addAction(
                isPlaying ? R.drawable.ic_notif_pause : R.drawable.ic_notif_play,
                isPlaying ? "Pause" : "Play",
                togglePi
            )
            .addAction(R.drawable.ic_notif_next, "Next", nextPi)
            .addAction(
                isLiked ? R.drawable.ic_notif_heart_filled : R.drawable.ic_notif_heart_outline,
                isLiked ? "Unlike" : "Like",
                likePi
            )
            .addAction(
                shuffle ? R.drawable.ic_notif_shuffle_on : R.drawable.ic_notif_shuffle,
                shuffle ? "Shuffle On" : "Shuffle Off",
                shufflePi
            );

        if (coverBmp != null) {
            builder.setLargeIcon(coverBmp);
        }

        if (mediaSession != null) {
            builder.setStyle(
                new androidx.media.app.NotificationCompat.MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2)
            );
        }

        return builder.build();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "StudioFlow Playback",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Offline music playback & lockscreen controls");
            channel.setShowBadge(false);
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    @SuppressWarnings("deprecation")
    private void shutdownAndDismissNotification() {
        StudioFlowMediaPlugin.audioActivelyPlaying = false;
        if (mediaSession != null) {
            try {
                PlaybackStateCompat stoppedState = new PlaybackStateCompat.Builder()
                    .setActions(0L)
                    .setState(
                        PlaybackStateCompat.STATE_STOPPED,
                        0L,
                        0.0f,
                        SystemClock.elapsedRealtime()
                    )
                    .build();
                mediaSession.setPlaybackState(stoppedState);
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Exception ignored) {
            }
            mediaSession = null;
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(Service.STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {
        }

        try {
            NotificationManagerCompat.from(this).cancel(NOTIFICATION_ID);
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(NOTIFICATION_ID);
            }
        } catch (Exception ignored) {
        }

        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        shutdownAndDismissNotification();
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        shutdownAndDismissNotification();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
`;

const mediaPluginJava = `package com.studioflow.mobile;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "StudioFlowMedia")
public class StudioFlowMediaPlugin extends Plugin {
    private static StudioFlowMediaPlugin activeInstance;
    public static volatile boolean audioActivelyPlaying = false;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    public static void emitAction(String action) {
        if (activeInstance != null) {
            JSObject data = new JSObject();
            data.put("action", action);
            activeInstance.notifyListeners("mediaAction", data);
        }
    }

    public static void emitSeekAction(double positionSec) {
        if (activeInstance != null) {
            JSObject data = new JSObject();
            data.put("action", "seekTo");
            data.put("positionSec", positionSec);
            activeInstance.notifyListeners("mediaAction", data);
        }
    }

    private void dispatchUpdateMetadata(PluginCall call) {
        String title = call.getString("title", "StudioFlow");
        String artist = call.getString("artist", "");
        String album = call.getString("album", "StudioFlow");
        String coverPath = call.getString("coverPath", "");
        String coverBase64 = call.getString("coverBase64", "");
        Double durationVal = call.getDouble("durationMs", 0.0);
        Double positionVal = call.getDouble("positionMs", 0.0);
        long durationMs = durationVal != null ? Math.max(0L, durationVal.longValue()) : 0L;
        long positionMs = positionVal != null ? Math.max(0L, positionVal.longValue()) : 0L;
        boolean isPlaying = Boolean.TRUE.equals(call.getBoolean("isPlaying", false));
        boolean isLiked = Boolean.TRUE.equals(call.getBoolean("isLiked", false));
        boolean shuffle = Boolean.TRUE.equals(call.getBoolean("shuffle", false));
        audioActivelyPlaying = isPlaying;

        Context ctx = getContext();
        Intent intent = new Intent(ctx, MediaPlaybackService.class);
        intent.setAction(MediaPlaybackService.ACTION_UPDATE);
        intent.putExtra("title", title);
        intent.putExtra("artist", artist);
        intent.putExtra("album", album);
        intent.putExtra("coverPath", coverPath);
        if (coverBase64 != null && !coverBase64.isEmpty() && coverBase64.length() < 350000) {
            intent.putExtra("coverBase64", coverBase64);
        }
        intent.putExtra("durationMs", durationMs);
        intent.putExtra("positionMs", positionMs);
        intent.putExtra("isPlaying", isPlaying);
        intent.putExtra("isLiked", isLiked);
        intent.putExtra("shuffle", shuffle);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent);
            } else {
                ctx.startService(intent);
            }
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void startOrUpdateMetadata(PluginCall call) {
        dispatchUpdateMetadata(call);
    }

    @PluginMethod
    public void updateNowPlaying(PluginCall call) {
        dispatchUpdateMetadata(call);
    }

    @PluginMethod
    public void clearNotification(PluginCall call) {
        audioActivelyPlaying = false;
        try {
            Context ctx = getContext();
            ctx.stopService(new Intent(ctx, MediaPlaybackService.class));
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void stopService(PluginCall call) {
        clearNotification(call);
    }

    @PluginMethod
    public void setSystemBarAppearance(PluginCall call) {
        final String fallbackBg = call.getString("backgroundColor", "#121212");
        final boolean fallbackLight = Boolean.TRUE.equals(call.getBoolean("isLight", false));
        final String statusBarColor = call.getString("statusBarColor", fallbackBg);
        final boolean isLightStatus = Boolean.TRUE.equals(call.getBoolean("isLightStatus", fallbackLight));
        final String navBarColor = call.getString("navBarColor", fallbackLight ? "#EFECE6" : "#121212");
        final boolean isLightNav = Boolean.TRUE.equals(call.getBoolean("isLightNav", fallbackLight));

        final Activity act = getActivity();
        if (act instanceof MainActivity) {
            act.runOnUiThread(() -> {
                ((MainActivity) act).applySystemBarAppearance(
                    statusBarColor,
                    isLightStatus,
                    navBarColor,
                    isLightNav
                );
                call.resolve();
            });
            return;
        }
        call.resolve();
    }
}
`;

const mobileUpdaterPluginJava = `package com.studioflow.mobile;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

@CapacitorPlugin(name = "MobileUpdater")
public class MobileUpdaterPlugin extends Plugin {
    public static final String PREFS_NAME = "studioflow_ota_prefs";
    public static final String KEY_ACTIVE_PATH = "active_ota_path";
    public static final String KEY_ACTIVE_VERSION = "active_ota_version";
    public static final String KEY_ACTIVE_APK_CODE = "active_ota_apk_code";
    public static final String KEY_PENDING_PATH = "pending_ota_path";
    public static final String KEY_PENDING_VERSION = "pending_ota_version";
    public static final String KEY_PENDING_ATTEMPTS = "pending_ota_attempts";
    public static final int NATIVE_VERSION = ${MOBILE_NATIVE_VERSION};

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile String lastDownloadedApkPath = null;

    private void emitProgress(String stage, int progress, String message) {
        JSObject payload = new JSObject();
        payload.put("stage", stage);
        payload.put("progress", Math.max(0, Math.min(100, progress)));
        payload.put("message", message);
        notifyListeners("updateProgress", payload);
    }

    @SuppressWarnings("deprecation")
    public static long getInstalledVersionCode(Context ctx) {
        try {
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return info.getLongVersionCode();
            }
            return info.versionCode;
        } catch (Exception ignored) {
            return ${versionCode}L;
        }
    }

    private HttpURLConnection openWithRedirects(String rawUrl, int maxRedirects) throws IOException {
        String currentUrl = rawUrl;
        for (int i = 0; i <= maxRedirects; i++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "StudioFlow-Mobile/${versionName}");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.trim().isEmpty()) {
                    throw new IOException("Redirect without Location header.");
                }
                currentUrl = new URL(new URL(currentUrl), loc).toString();
                continue;
            }
            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new IOException("HTTP " + code + " while downloading update.");
            }
            return conn;
        }
        throw new IOException("Too many HTTP redirects.");
    }

    private String downloadFileWithSha256(String urlStr, File destFile, String stageLabel) throws Exception {
        HttpURLConnection conn = openWithRedirects(urlStr, 6);
        long totalBytes = conn.getContentLengthLong();
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        long downloaded = 0L;
        int lastPct = -1;

        File parent = destFile.getParentFile();
        if (parent != null && !parent.exists()) {
            parent.mkdirs();
        }

        try (
            InputStream in = new BufferedInputStream(conn.getInputStream());
            FileOutputStream out = new FileOutputStream(destFile)
        ) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                sha.update(buf, 0, n);
                downloaded += n;
                if (totalBytes > 0) {
                    int pct = (int) Math.min(100L, (downloaded * 100L) / totalBytes);
                    if (pct != lastPct && (pct == 100 || pct - lastPct >= 2)) {
                        lastPct = pct;
                        emitProgress("downloading", pct, stageLabel + " " + pct + "%");
                    }
                }
            }
            out.flush();
        } finally {
            conn.disconnect();
        }

        byte[] digest = sha.digest();
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    public static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        target.delete();
    }

    private void unzipSafely(File zipFile, File destDir) throws IOException {
        if (destDir.exists()) {
            deleteRecursive(destDir);
        }
        destDir.mkdirs();
        String destCanonical = destDir.getCanonicalPath();

        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
            byte[] buf = new byte[16384];
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (name == null || name.isEmpty()) continue;
                File outFile = new File(destDir, name);
                String outCanonical = outFile.getCanonicalPath();
                if (!outCanonical.equals(destCanonical) && !outCanonical.startsWith(destCanonical + File.separator)) {
                    throw new IOException("Blocked unsafe zip entry path: " + name);
                }
                if (entry.isDirectory()) {
                    outFile.mkdirs();
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists()) {
                        parent.mkdirs();
                    }
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        int n;
                        while ((n = zis.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                        }
                    }
                }
                zis.closeEntry();
            }
        }
    }

    @PluginMethod
    public void getNativeInfo(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String activePath = prefs.getString(KEY_ACTIVE_PATH, null);
        String activeVer = prefs.getString(KEY_ACTIVE_VERSION, null);
        JSObject res = new JSObject();
        res.put("nativeVersion", NATIVE_VERSION);
        res.put("versionCode", getInstalledVersionCode(ctx));
        res.put("activeOtaVersion", activeVer != null ? activeVer : "");
        res.put("isUsingOta", activePath != null && new File(activePath, "index.html").exists());
        call.resolve(res);
    }

    @PluginMethod
    public void confirmBoot(PluginCall call) {
        Context ctx = getContext();
        Activity act = getActivity();
        if (act instanceof MainActivity) {
            ((MainActivity) act).cancelOtaRollbackWatchdog();
        }
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String pendingPath = prefs.getString(KEY_PENDING_PATH, null);
        String pendingVer = prefs.getString(KEY_PENDING_VERSION, null);

        if (pendingPath != null && new File(pendingPath, "index.html").exists()) {
            long apkCode = getInstalledVersionCode(ctx);
            prefs.edit()
                .putString(KEY_ACTIVE_PATH, pendingPath)
                .putString(KEY_ACTIVE_VERSION, pendingVer != null ? pendingVer : "")
                .putLong(KEY_ACTIVE_APK_CODE, apkCode)
                .remove(KEY_PENDING_PATH)
                .remove(KEY_PENDING_VERSION)
                .putInt(KEY_PENDING_ATTEMPTS, 0)
                .apply();

            // Prune older OTA folders safely on background thread
            final String keepPath = pendingPath;
            executor.execute(() -> {
                File otaRoot = new File(ctx.getFilesDir(), "ota");
                File[] dirs = otaRoot.listFiles();
                if (dirs != null) {
                    for (File d : dirs) {
                        if (!d.getAbsolutePath().equals(keepPath)) {
                            deleteRecursive(d);
                        }
                    }
                }
            });
        }
        JSObject res = new JSObject();
        res.put("confirmed", true);
        call.resolve(res);
    }

    @PluginMethod
    public void downloadAndApplyWebUpdate(PluginCall call) {
        final String url = call.getString("url", "");
        final String version = call.getString("version", "").replaceAll("[^a-zA-Z0-9._-]", "");
        final String expectedSha256 = call.getString("sha256", "").trim().toLowerCase(Locale.US);

        if (url == null || url.trim().isEmpty() || version.isEmpty()) {
            call.reject("Missing OTA update URL or version.");
            return;
        }

        executor.execute(() -> {
            Context ctx = getContext();
            File zipFile = new File(ctx.getCacheDir(), "ota-" + version + ".zip");
            File otaRoot = new File(ctx.getFilesDir(), "ota");
            File tmpDir = new File(otaRoot, version + ".tmp");
            File finalDir = new File(otaRoot, version);

            try {
                emitProgress("downloading", 0, "Downloading update...");
                String actualSha256 = downloadFileWithSha256(url, zipFile, "Downloading");

                emitProgress("verifying", 100, "Verifying SHA-256 checksum...");
                if (!expectedSha256.isEmpty() && !expectedSha256.equals(actualSha256)) {
                    throw new IOException("SHA-256 checksum mismatch for OTA bundle.");
                }

                emitProgress("extracting", 100, "Extracting update...");
                unzipSafely(zipFile, tmpDir);

                File indexFile = new File(tmpDir, "index.html");
                if (!indexFile.exists() || !indexFile.isFile()) {
                    throw new IOException("Invalid OTA bundle: missing index.html.");
                }

                if (finalDir.exists()) {
                    deleteRecursive(finalDir);
                }
                if (!tmpDir.renameTo(finalDir)) {
                    throw new IOException("Failed to finalize extracted OTA bundle.");
                }

                SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit()
                    .putString(KEY_PENDING_PATH, finalDir.getAbsolutePath())
                    .putString(KEY_PENDING_VERSION, version)
                    .putInt(KEY_PENDING_ATTEMPTS, 0)
                    .apply();

                emitProgress("applying", 100, "Restarting into v" + version + "...");

                JSObject res = new JSObject();
                res.put("applied", true);
                res.put("version", version);
                call.resolve(res);

                Activity act = getActivity();
                if (act instanceof MainActivity) {
                    act.runOnUiThread(() -> ((MainActivity) act).applyPendingOtaAndReload(finalDir.getAbsolutePath()));
                }
            } catch (Exception err) {
                deleteRecursive(tmpDir);
                call.reject(err.getMessage() != null ? err.getMessage() : "OTA update failed.");
            } finally {
                if (zipFile.exists()) {
                    zipFile.delete();
                }
            }
        });
    }

    private void launchApkInstaller(Context ctx, File apkFile, PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            Intent permIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + ctx.getPackageName())
            );
            permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(permIntent);
            JSObject res = new JSObject();
            res.put("launched", false);
            res.put("needsPermission", true);
            res.put("apkPath", apkFile.getAbsolutePath());
            call.resolve(res);
            return;
        }

        Uri apkUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(installIntent);

        JSObject res = new JSObject();
        res.put("launched", true);
        res.put("needsPermission", false);
        res.put("apkPath", apkFile.getAbsolutePath());
        call.resolve(res);
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        final String url = call.getString("url", "");
        final String version = call.getString("version", "latest").replaceAll("[^a-zA-Z0-9._-]", "");
        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing APK download URL.");
            return;
        }

        executor.execute(() -> {
            Context ctx = getContext();
            File baseDir = ctx.getExternalCacheDir() != null ? ctx.getExternalCacheDir() : ctx.getCacheDir();
            File apkFile = new File(baseDir, "StudioFlow-Mobile-" + version + ".apk");

            try {
                // If user just granted unknown-sources permission for this exact APK, launch immediately!
                if (
                    lastDownloadedApkPath != null &&
                    lastDownloadedApkPath.equals(apkFile.getAbsolutePath()) &&
                    apkFile.exists() &&
                    apkFile.length() > 500000
                ) {
                    emitProgress("installing", 100, "Opening Android installer...");
                    launchApkInstaller(ctx, apkFile, call);
                    return;
                }

                emitProgress("downloading", 0, "Downloading APK...");
                downloadFileWithSha256(url, apkFile, "Downloading APK");
                lastDownloadedApkPath = apkFile.getAbsolutePath();
                emitProgress("installing", 100, "Opening Android installer...");
                launchApkInstaller(ctx, apkFile, call);
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "APK download failed.");
            }
        });
    }
}
`;

const mainActivityJava = `package com.studioflow.mobile;

import android.Manifest;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.Drawable;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {
    private static final int REQ_POST_NOTIFICATIONS = 4108;
    private static final long OTA_BOOT_TIMEOUT_MS = 6000L;

    private SystemBarSplitDrawable systemBarSplitDrawable;
    private final Handler otaWatchdogHandler = new Handler(Looper.getMainLooper());
    private Runnable otaRollbackRunnable = null;

    private static final class SystemBarSplitDrawable extends Drawable {
        private final Paint statusPaint = new Paint();
        private final Paint navPaint = new Paint();
        private int statusBarHeightPx = 0;

        SystemBarSplitDrawable(int statusColor, int navColor) {
            statusPaint.setColor(statusColor);
            navPaint.setColor(navColor);
        }

        void updateColors(int statusColor, int navColor) {
            statusPaint.setColor(statusColor);
            navPaint.setColor(navColor);
            invalidateSelf();
        }

        void setStatusBarHeightPx(int heightPx) {
            int clamped = Math.max(0, heightPx);
            if (this.statusBarHeightPx != clamped) {
                this.statusBarHeightPx = clamped;
                invalidateSelf();
            }
        }

        @Override
        public void draw(Canvas canvas) {
            Rect bounds = getBounds();
            if (bounds.isEmpty()) return;
            canvas.drawRect(bounds, navPaint);
            if (statusBarHeightPx > 0) {
                int topEnd = Math.min(bounds.bottom, bounds.top + statusBarHeightPx);
                canvas.drawRect(bounds.left, bounds.top, bounds.right, topEnd, statusPaint);
            }
        }

        @Override
        public void setAlpha(int alpha) {
            statusPaint.setAlpha(alpha);
            navPaint.setAlpha(alpha);
            invalidateSelf();
        }

        @Override
        public void setColorFilter(ColorFilter colorFilter) {
            statusPaint.setColorFilter(colorFilter);
            navPaint.setColorFilter(colorFilter);
            invalidateSelf();
        }

        @Override
        @SuppressWarnings("deprecation")
        public int getOpacity() {
            return PixelFormat.OPAQUE;
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(StudioFlowMediaPlugin.class);
        registerPlugin(MobileUpdaterPlugin.class);
        super.onCreate(savedInstanceState);
        // Bind hardware volume keys cleanly to Android Media Music stream
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        setupSafeSystemBarInsets();
        applySystemBarAppearance("#121212", false, "#121212", false);
        restoreOtaBundleIfAvailable();
        requestNotificationPermissionIfNeeded();
    }

    private void restoreOtaBundleIfAvailable() {
        if (bridge == null) return;
        SharedPreferences prefs = getSharedPreferences(MobileUpdaterPlugin.PREFS_NAME, MODE_PRIVATE);
        long currentApkCode = MobileUpdaterPlugin.getInstalledVersionCode(this);
        long savedApkCode = prefs.getLong(MobileUpdaterPlugin.KEY_ACTIVE_APK_CODE, -1L);

        // If user installed a newer native APK, discard any older OTA bundle cleanly
        if (savedApkCode > 0 && savedApkCode < currentApkCode) {
            prefs.edit()
                .remove(MobileUpdaterPlugin.KEY_ACTIVE_PATH)
                .remove(MobileUpdaterPlugin.KEY_ACTIVE_VERSION)
                .remove(MobileUpdaterPlugin.KEY_PENDING_PATH)
                .remove(MobileUpdaterPlugin.KEY_PENDING_VERSION)
                .putInt(MobileUpdaterPlugin.KEY_PENDING_ATTEMPTS, 0)
                .apply();
            return;
        }

        String pendingPath = prefs.getString(MobileUpdaterPlugin.KEY_PENDING_PATH, null);
        int attempts = prefs.getInt(MobileUpdaterPlugin.KEY_PENDING_ATTEMPTS, 0);

        if (pendingPath != null) {
            File pendingDir = new File(pendingPath);
            if (attempts >= 1 || !new File(pendingDir, "index.html").exists()) {
                // Previous boot failed to confirm -> crash-safe rollback to last known good bundle!
                prefs.edit()
                    .remove(MobileUpdaterPlugin.KEY_PENDING_PATH)
                    .remove(MobileUpdaterPlugin.KEY_PENDING_VERSION)
                    .putInt(MobileUpdaterPlugin.KEY_PENDING_ATTEMPTS, 0)
                    .apply();
                MobileUpdaterPlugin.deleteRecursive(pendingDir);
            } else {
                prefs.edit().putInt(MobileUpdaterPlugin.KEY_PENDING_ATTEMPTS, attempts + 1).apply();
                bridge.setServerBasePath(pendingPath);
                startOtaRollbackWatchdog(pendingPath);
                return;
            }
        }

        String activePath = prefs.getString(MobileUpdaterPlugin.KEY_ACTIVE_PATH, null);
        if (activePath != null && new File(activePath, "index.html").exists()) {
            bridge.setServerBasePath(activePath);
        }
    }

    public void applyPendingOtaAndReload(String pendingPath) {
        if (bridge == null || pendingPath == null) return;
        SharedPreferences prefs = getSharedPreferences(MobileUpdaterPlugin.PREFS_NAME, MODE_PRIVATE);
        prefs.edit().putInt(MobileUpdaterPlugin.KEY_PENDING_ATTEMPTS, 1).apply();
        bridge.setServerBasePath(pendingPath);
        startOtaRollbackWatchdog(pendingPath);
    }

    private void startOtaRollbackWatchdog(final String pendingPath) {
        cancelOtaRollbackWatchdog();
        otaRollbackRunnable = () -> {
            SharedPreferences prefs = getSharedPreferences(MobileUpdaterPlugin.PREFS_NAME, MODE_PRIVATE);
            String stillPending = prefs.getString(MobileUpdaterPlugin.KEY_PENDING_PATH, null);
            if (stillPending != null && stillPending.equals(pendingPath)) {
                prefs.edit()
                    .remove(MobileUpdaterPlugin.KEY_PENDING_PATH)
                    .remove(MobileUpdaterPlugin.KEY_PENDING_VERSION)
                    .putInt(MobileUpdaterPlugin.KEY_PENDING_ATTEMPTS, 0)
                    .apply();
                MobileUpdaterPlugin.deleteRecursive(new File(pendingPath));
                String fallback = prefs.getString(MobileUpdaterPlugin.KEY_ACTIVE_PATH, null);
                if (bridge != null) {
                    if (fallback != null && new File(fallback, "index.html").exists()) {
                        bridge.setServerBasePath(fallback);
                    } else {
                        bridge.setServerAssetPath("public");
                    }
                }
            }
        };
        otaWatchdogHandler.postDelayed(otaRollbackRunnable, OTA_BOOT_TIMEOUT_MS);
    }

    public void cancelOtaRollbackWatchdog() {
        if (otaRollbackRunnable != null) {
            otaWatchdogHandler.removeCallbacks(otaRollbackRunnable);
            otaRollbackRunnable = null;
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (
                ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
            ) {
                try {
                    ActivityCompat.requestPermissions(
                        this,
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        REQ_POST_NOTIFICATIONS
                    );
                } catch (Exception ignored) {
                }
            }
        }
    }

    private void setupSafeSystemBarInsets() {
        Window window = getWindow();
        if (window == null) return;
        View decorView = window.getDecorView();

        if (systemBarSplitDrawable == null) {
            int defaultBg = Color.parseColor("#121212");
            systemBarSplitDrawable = new SystemBarSplitDrawable(defaultBg, defaultBg);
            decorView.setBackground(systemBarSplitDrawable);
        }

        ViewCompat.setOnApplyWindowInsetsListener(decorView, (v, insets) -> {
            Insets systemBars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            boolean imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime());

            if (systemBarSplitDrawable != null) {
                systemBarSplitDrawable.setStatusBarHeightPx(systemBars.top);
            }

            v.setPadding(
                systemBars.left,
                systemBars.top,
                systemBars.right,
                imeVisible ? Math.max(systemBars.bottom, ime.bottom) : systemBars.bottom
            );

            return new WindowInsetsCompat.Builder(insets)
                .setInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(),
                    Insets.of(0, 0, 0, 0)
                )
                .build();
        });
        ViewCompat.requestApplyInsets(decorView);
    }

    private int parseHexSafe(String hexColor, boolean isLightFallback) {
        try {
            if (hexColor != null && !hexColor.trim().isEmpty()) {
                return Color.parseColor(hexColor.trim());
            }
        } catch (Exception ignored) {
        }
        return isLightFallback ? Color.parseColor("#EFECE6") : Color.parseColor("#121212");
    }

    @SuppressWarnings("deprecation")
    public void applySystemBarAppearance(
        String statusBarHex,
        boolean isLightStatus,
        String navBarHex,
        boolean isLightNav
    ) {
        Window window = getWindow();
        if (window == null) return;

        int parsedStatus = parseHexSafe(statusBarHex, isLightStatus);
        int parsedNav = parseHexSafe(navBarHex, isLightNav);

        View decorView = window.getDecorView();
        if (systemBarSplitDrawable == null) {
            systemBarSplitDrawable = new SystemBarSplitDrawable(parsedStatus, parsedNav);
            decorView.setBackground(systemBarSplitDrawable);
        } else {
            systemBarSplitDrawable.updateColors(parsedStatus, parsedNav);
            if (decorView.getBackground() != systemBarSplitDrawable) {
                decorView.setBackground(systemBarSplitDrawable);
            }
        }

        View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(parsedNav);
        }

        try {
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.setStatusBarColor(parsedStatus);
            window.setNavigationBarColor(parsedNav);
        } catch (Exception ignored) {
        }

        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decorView);
        if (controller != null) {
            controller.setAppearanceLightStatusBars(isLightStatus);
            controller.setAppearanceLightNavigationBars(isLightNav);
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        if (StudioFlowMediaPlugin.audioActivelyPlaying && bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().onResume();
            bridge.getWebView().resumeTimers();
        }
    }

    @Override
    public void onDestroy() {
        cancelOtaRollbackWatchdog();
        super.onDestroy();
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, "MediaPlaybackService.java"), mediaServiceJava, "utf8");
fs.writeFileSync(path.join(javaPkgDir, "StudioFlowMediaPlugin.java"), mediaPluginJava, "utf8");
fs.writeFileSync(path.join(javaPkgDir, "MobileUpdaterPlugin.java"), mobileUpdaterPluginJava, "utf8");
fs.writeFileSync(path.join(javaPkgDir, "MainActivity.java"), mainActivityJava, "utf8");
console.log(
  "[StudioFlow Android] Wrote MediaPlaybackService, StudioFlowMediaPlugin, MobileUpdaterPlugin (OTA + In-App APK) & MainActivity."
);
