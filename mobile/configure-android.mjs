#!/usr/bin/env node
/**
 * StudioFlow v1.0.6 — Cloud Android Project Configurator.
 * Executed automatically inside GitHub Actions after `npx cap add android`:
 *  - Sets versionName / versionCode from package.json
 *  - Installs StudioFlow app launcher icons from electron/assets/icon.png
 *  - Enables LAN cleartext sync, `studioflow://pair` deep-link intent-filter,
 *    and Android Foreground Media Playback Service permissions
 *  - Generates native `MediaPlaybackService.java` + `StudioFlowMediaPlugin.java`
 *    and registers the plugin inside `MainActivity.java` so offline music never
 *    pauses when the Android screen turns off or the app is backgrounded.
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
const javaPkgDir = path.join(appDir, "src", "main", "java", "com", "studioflow", "mobile");
const manifestPath = path.join(appDir, "src", "main", "AndroidManifest.xml");
const buildGradlePath = path.join(appDir, "build.gradle");
const iconSrc = path.join(repoRoot, "electron", "assets", "icon.png");

if (!fs.existsSync(manifestPath)) {
  console.error(`Android project not found at ${androidRoot}. Run 'npx cap add android' first.`);
  process.exit(1);
}

// 1. Sync versionName / versionCode from root package.json
const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const versionName = String(rootPkg.version || "1.0.6").replace(/^v/i, "");
const [maj = 1, min = 0, pat = 6] = versionName.split(".").map((n) => parseInt(n, 10) || 0);
const versionCode = maj * 10000 + min * 100 + pat;

if (fs.existsSync(buildGradlePath)) {
  let gradle = fs.readFileSync(buildGradlePath, "utf8");
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);
  fs.writeFileSync(buildGradlePath, gradle, "utf8");
  console.log(`[StudioFlow Android] Set versionName=${versionName}, versionCode=${versionCode}`);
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

// 3. Patch AndroidManifest.xml (permissions, cleartext LAN, deep-link, Foreground Media Service)
let manifest = fs.readFileSync(manifestPath, "utf8");

const requiredPermissions = [
  "android.permission.INTERNET",
  "android.permission.WAKE_LOCK",
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.CAMERA",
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
            android:foregroundServiceType="mediaPlayback" />`;

if (!manifest.includes("MediaPlaybackService")) {
  manifest = manifest.replace("</application>", `${mediaServiceEntry}\n    </application>`);
}

fs.writeFileSync(manifestPath, manifest, "utf8");
console.log("[StudioFlow Android] Patched AndroidManifest.xml with deep-link & media service.");

// 4. Write native MediaPlaybackService.java, StudioFlowMediaPlugin.java, and MainActivity.java
fs.mkdirSync(javaPkgDir, { recursive: true });

const mediaServiceJava = `package com.studioflow.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

public class MediaPlaybackService extends Service {
    public static final String CHANNEL_ID = "studioflow_media_playback";
    public static final int NOTIFICATION_ID = 4106;
    public static final String ACTION_UPDATE = "com.studioflow.mobile.ACTION_UPDATE";
    public static final String ACTION_PLAY = "com.studioflow.mobile.ACTION_PLAY";
    public static final String ACTION_PAUSE = "com.studioflow.mobile.ACTION_PAUSE";
    public static final String ACTION_NEXT = "com.studioflow.mobile.ACTION_NEXT";
    public static final String ACTION_PREV = "com.studioflow.mobile.ACTION_PREV";

    private PowerManager.WakeLock wakeLock;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StudioFlow::AudioPlayback");
            wakeLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (ACTION_PLAY.equals(action)) {
            StudioFlowMediaPlugin.emitAction("play");
            return START_STICKY;
        } else if (ACTION_PAUSE.equals(action)) {
            StudioFlowMediaPlugin.emitAction("pause");
            return START_STICKY;
        } else if (ACTION_NEXT.equals(action)) {
            StudioFlowMediaPlugin.emitAction("next");
            return START_STICKY;
        } else if (ACTION_PREV.equals(action)) {
            StudioFlowMediaPlugin.emitAction("prev");
            return START_STICKY;
        }

        String title = intent.getStringExtra("title");
        String artist = intent.getStringExtra("artist");
        boolean isPlaying = intent.getBooleanExtra("isPlaying", false);
        if (title == null || title.isEmpty()) title = "StudioFlow";
        if (artist == null) artist = "";

        if (isPlaying) {
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(4 * 60 * 60 * 1000L);
            }
        } else if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }

        Notification notification = buildNotification(title, artist, isPlaying);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        return START_STICKY;
    }

    private Notification buildNotification(String title, String artist, boolean isPlaying) {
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

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(artist)
            .setContentIntent(contentPi)
            .setOngoing(isPlaying)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(android.R.drawable.ic_media_previous, "Previous", prevPi)
            .addAction(
                isPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                isPlaying ? "Pause" : "Play",
                togglePi
            )
            .addAction(android.R.drawable.ic_media_next, "Next", nextPi)
            .build();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "StudioFlow Playback",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Offline music playback controls");
            channel.setShowBadge(false);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) {
            wakeLock.release();
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
`;

const mediaPluginJava = `package com.studioflow.mobile;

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

    @PluginMethod
    public void updateNowPlaying(PluginCall call) {
        String title = call.getString("title", "StudioFlow");
        String artist = call.getString("artist", "");
        boolean isPlaying = call.getBoolean("isPlaying", false);
        audioActivelyPlaying = isPlaying;

        Context ctx = getContext();
        Intent intent = new Intent(ctx, MediaPlaybackService.class);
        intent.setAction(MediaPlaybackService.ACTION_UPDATE);
        intent.putExtra("title", title);
        intent.putExtra("artist", artist);
        intent.putExtra("isPlaying", isPlaying);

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
    public void stopService(PluginCall call) {
        audioActivelyPlaying = false;
        try {
            getContext().stopService(new Intent(getContext(), MediaPlaybackService.class));
        } catch (Exception ignored) {
        }
        call.resolve();
    }
}
`;

const mainActivityJava = `package com.studioflow.mobile;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(StudioFlowMediaPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onPause() {
        super.onPause();
        // Keep WebView media timers & HTML5 audio alive when screen locks during music playback
        if (StudioFlowMediaPlugin.audioActivelyPlaying && bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().onResume();
            bridge.getWebView().resumeTimers();
        }
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, "MediaPlaybackService.java"), mediaServiceJava, "utf8");
fs.writeFileSync(path.join(javaPkgDir, "StudioFlowMediaPlugin.java"), mediaPluginJava, "utf8");
fs.writeFileSync(path.join(javaPkgDir, "MainActivity.java"), mainActivityJava, "utf8");
console.log("[StudioFlow Android] Wrote MediaPlaybackService, StudioFlowMediaPlugin & MainActivity.");
