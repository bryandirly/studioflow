"""
StudioFlow v1.0.6 — Mobile Sync & Smart QR Pairing Router.

- `/api/sync/local-config` & `/api/sync/regenerate-token`: strictly localhost-only desktop controls.
- `/api/sync/info`, `/api/sync/manifest`, `/api/sync/tracks/{id}/audio`, `/api/sync/tracks/{id}/cover`:
  protected by persistent 32-byte Bearer token (or `?token=` query param for media fetches).
  Audio endpoint serves the EXACT original file byte-for-byte (ZERO audio compression).
- `/connect`: zero-CDN mobile-responsive dark HTML landing page that auto-triggers
  `studioflow://pair?host=...&token=...` and offers 1-tap APK download & copy fallback.
"""

from __future__ import annotations

import html
import json
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, HTMLResponse

from app.config import resolve_storage_path
from app.database import db_session
from app.services.streaming import build_audio_stream_response
from app.services.sync_service import (
    APP_VERSION,
    build_sync_manifest,
    get_or_create_mobile_cover,
    get_or_create_sync_config,
    get_sync_library_summary,
    record_paired_device,
    regenerate_sync_token,
    verify_sync_token,
)

LATEST_APK_DOWNLOAD_URL = (
    "https://github.com/bryandirly/studioflow/releases/latest/download/StudioFlow-Mobile.apk"
)

router = APIRouter(prefix="/sync", tags=["Mobile Sync"])
connect_router = APIRouter(tags=["Mobile Pairing"])


def _require_localhost(request: Request) -> None:
    """Restrict desktop token management endpoints strictly to direct loopback callers."""
    # Refuse requests arriving via the external LAN/tunnel sync proxy
    if request.headers.get("x-studioflow-sync-proxy") or request.headers.get("cf-connecting-ip"):
        raise HTTPException(status_code=403, detail="Desktop sync settings are localhost-only.")
    host = (request.client.host if request.client else "") or ""
    if host not in ("127.0.0.1", "::1", "localhost", "testclient"):
        raise HTTPException(status_code=403, detail="Desktop sync settings are localhost-only.")


def _extract_token(request: Request, query_token: Optional[str]) -> Optional[str]:
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        tok = auth[7:].strip()
        if tok:
            return tok
    if query_token and query_token.strip():
        return query_token.strip()
    return None


def _require_sync_auth(request: Request, query_token: Optional[str] = None) -> None:
    tok = _extract_token(request, query_token)
    if not verify_sync_token(tok):
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired StudioFlow pairing token. Re-scan the QR code from your desktop.",
        )


@router.get("/local-config")
def get_local_sync_config(request: Request) -> dict:
    """Localhost-only endpoint used by Desktop `Connect Phone` modal to display QR & token."""
    _require_localhost(request)
    cfg = get_or_create_sync_config()
    summary = get_sync_library_summary()
    return {
        "sync_token": cfg["sync_token"],
        "server_name": summary["server_name"],
        "version": APP_VERSION,
        "track_count": summary["track_count"],
        "playlist_count": summary["playlist_count"],
        "total_audio_bytes": summary["total_audio_bytes"],
        "paired_devices": cfg.get("paired_devices", []),
        "apk_download_url": LATEST_APK_DOWNLOAD_URL,
    }


@router.post("/regenerate-token")
def post_regenerate_sync_token(request: Request) -> dict:
    """Localhost-only endpoint to revoke previously paired phones and issue a fresh 32-byte token."""
    _require_localhost(request)
    cfg = regenerate_sync_token()
    summary = get_sync_library_summary()
    return {
        "sync_token": cfg["sync_token"],
        "server_name": summary["server_name"],
        "version": APP_VERSION,
        "track_count": summary["track_count"],
        "playlist_count": summary["playlist_count"],
        "total_audio_bytes": summary["total_audio_bytes"],
        "paired_devices": cfg.get("paired_devices", []),
        "apk_download_url": LATEST_APK_DOWNLOAD_URL,
    }


@router.get("/ping")
def get_sync_ping() -> dict:
    """Fast lightweight LAN/tunnel reachability check (no library secrets exposed)."""
    cfg = get_or_create_sync_config()
    return {
        "ok": True,
        "app": "StudioFlow",
        "version": APP_VERSION,
        "server_name": str(cfg.get("server_name") or "StudioFlow Desktop"),
    }


@router.get("/info")
def get_sync_info(
    request: Request,
    token: Optional[str] = Query(default=None),
    device: Optional[str] = Query(default=None),
) -> dict:
    _require_sync_auth(request, token)
    client_ip = (
        request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        or (request.client.host if request.client else "")
    )
    record_paired_device(device or request.headers.get("x-studioflow-device"), client_ip)
    return get_sync_library_summary()


@router.get("/manifest")
def get_sync_manifest(
    request: Request,
    since: Optional[str] = Query(default=None, description="ISO-8601 timestamp for incremental delta sync"),
    token: Optional[str] = Query(default=None),
    device: Optional[str] = Query(default=None),
) -> dict:
    _require_sync_auth(request, token)
    client_ip = (
        request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        or (request.client.host if request.client else "")
    )
    record_paired_device(device or request.headers.get("x-studioflow-device"), client_ip)
    return build_sync_manifest(since=since)


@router.api_route("/tracks/{track_id}/audio", methods=["GET", "HEAD"])
def sync_track_audio_original(
    track_id: str,
    request: Request,
    token: Optional[str] = Query(default=None),
) -> Response:
    """
    Serve the EXACT original local audio file byte-for-byte (STRICTLY ZERO AUDIO COMPRESSION).
    Supports HTTP Range (`206 Partial Content`) and `Content-Length` for resumable offline downloads.
    """
    _require_sync_auth(request, token)
    with db_session() as conn:
        row = conn.execute(
            "SELECT file_path FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Track not found.")

    audio_path = resolve_storage_path(str(row["file_path"]))
    return build_audio_stream_response(audio_path, request)


@router.get("/tracks/{track_id}/cover")
def sync_track_cover_thumbnail(
    track_id: str,
    request: Request,
    token: Optional[str] = Query(default=None),
) -> Response:
    """Serve cached lightweight 320x320 JPEG thumbnail (~15–30 KB) for fast mobile cover sync."""
    _require_sync_auth(request, token)
    thumb_path = get_or_create_mobile_cover(track_id)
    if thumb_path is None or not thumb_path.exists():
        raise HTTPException(status_code=404, detail="Cover art not available.")

    stat = thumb_path.stat()
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    headers = {
        "ETag": etag,
        "Cache-Control": "public, max-age=604800",
    }
    if_none_match = request.headers.get("if-none-match")
    if if_none_match and etag in {tag.strip() for tag in if_none_match.split(",")}:
        return Response(status_code=304, headers=headers)

    media_type = "image/jpeg" if thumb_path.suffix.lower() in (".jpg", ".jpeg") else None
    return FileResponse(path=str(thumb_path), media_type=media_type, headers=headers)


@connect_router.get("/connect", response_class=HTMLResponse)
def mobile_connect_landing_page(
    request: Request,
    host: str = Query(default=""),
    token: str = Query(default=""),
) -> HTMLResponse:
    """
    Smart Mobile Pairing Landing Page (zero external CDNs, mobile-first dark UI).
    Auto-triggers `studioflow://pair?host=...&token=...` and offers 1-tap APK download
    plus Copy Pairing Link fallback for browsers that restrict custom URL schemes.
    """
    clean_host = (host or "").strip()
    if not clean_host:
        scheme = request.headers.get("x-forwarded-proto") or request.url.scheme or "http"
        netloc = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
        if netloc:
            clean_host = f"{scheme}://{netloc}"

    clean_token = (token or "").strip()
    deep_link = f"studioflow://pair?host={quote(clean_host, safe='')}&token={quote(clean_token, safe='')}"
    display_host = html.escape(clean_host or "Your StudioFlow Desktop")
    safe_deep_link_attr = html.escape(deep_link, quote=True)
    safe_apk_attr = html.escape(LATEST_APK_DOWNLOAD_URL, quote=True)
    # Safely serialize for inline JS (escape `</` to prevent script breakouts)
    deep_link_js = json.dumps(deep_link).replace("</", "<\\/")

    page_html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0B0B0D" />
  <title>Connect to StudioFlow Mobile</title>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      min-height: 100dvh;
      background: radial-gradient(circle at 50% 0%, #1d263b 0%, #0b0b0d 62%);
      color: #f4f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      padding-top: max(20px, env(safe-area-inset-top));
      padding-bottom: max(20px, env(safe-area-inset-bottom));
    }}
    .card {{
      width: 100%;
      max-width: 400px;
      background: rgba(20, 21, 26, 0.92);
      border: 1px solid rgba(255, 255, 255, 0.11);
      border-radius: 24px;
      padding: 28px 22px;
      text-align: center;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
    }}
    .logo {{
      width: 64px;
      height: 64px;
      margin: 0 auto 16px;
      border-radius: 18px;
      background: linear-gradient(135deg, #2563eb 0%, #0ea5e9 100%);
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 10px 30px rgba(37, 99, 235, 0.35);
    }}
    h1 {{ font-size: 22px; font-weight: 800; letter-spacing: -0.02em; margin-bottom: 8px; }}
    .sub {{ font-size: 13px; line-height: 1.5; color: #a1a1aa; margin-bottom: 18px; }}
    .host-pill {{
      display: inline-block;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: #cbd5e1;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 999px;
      padding: 6px 12px;
      margin-bottom: 20px;
    }}
    .btn {{
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      width: 100%;
      min-height: 48px;
      border-radius: 999px;
      font-size: 14px;
      font-weight: 700;
      text-decoration: none;
      cursor: pointer;
      border: none;
      transition: transform 0.12s ease, opacity 0.15s ease;
    }}
    .btn:active {{ transform: scale(0.98); }}
    .btn-primary {{
      background: #ffffff;
      color: #0b0b0d;
      margin-bottom: 12px;
    }}
    .btn-secondary {{
      background: rgba(255, 255, 255, 0.08);
      color: #f4f4f6;
      border: 1px solid rgba(255, 255, 255, 0.14);
      margin-bottom: 10px;
    }}
    .btn-ghost {{
      background: transparent;
      color: #93c5fd;
      font-size: 13px;
      min-height: 44px;
    }}
    .divider {{
      margin: 18px 0 14px;
      font-size: 11px;
      color: #71717a;
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }}
    .hint {{
      margin-top: 12px;
      font-size: 11px;
      line-height: 1.5;
      color: #71717a;
    }}
  </style>
</head>
<body>
  <main class="card">
    <div class="logo" aria-hidden="true">
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="9"></circle>
        <circle cx="12" cy="12" r="2.6"></circle>
        <path d="M12 3a9 9 0 0 1 6.36 2.64"></path>
      </svg>
    </div>
    <h1>Connect to StudioFlow</h1>
    <p class="sub">Sync your laptop library, original lossless/HQ audio, syllable lyrics, and chords for permanent offline playback.</p>
    <div class="host-pill" title="{display_host}">{display_host}</div>

    <a id="open-app-btn" class="btn btn-primary" href="{safe_deep_link_attr}">
      Open in StudioFlow Mobile
    </a>

    <button id="copy-btn" type="button" class="btn btn-secondary">
      Copy Pairing Link
    </button>

    <div class="divider">Don&apos;t have the Android app yet?</div>

    <a id="download-apk-btn" class="btn btn-ghost" href="{safe_apk_attr}">
      Download StudioFlow Mobile APK (v{APP_VERSION})
    </a>

    <p class="hint">
      Already installed? Tap <strong>Open in StudioFlow Mobile</strong> above, or copy the pairing link and paste it inside the app&apos;s <strong>Sync</strong> tab.
    </p>
  </main>

  <script>
    (function() {{
      var deepLink = {deep_link_js};
      var copyBtn = document.getElementById("copy-btn");
      if (copyBtn) {{
        copyBtn.addEventListener("click", function() {{
          if (navigator.clipboard && navigator.clipboard.writeText) {{
            navigator.clipboard.writeText(deepLink).then(function() {{
              copyBtn.textContent = "Copied! Paste in StudioFlow Mobile";
              setTimeout(function() {{ copyBtn.textContent = "Copy Pairing Link"; }}, 2600);
            }}).catch(function() {{
              window.prompt("Copy this pairing link:", deepLink);
            }});
          }} else {{
            window.prompt("Copy this pairing link:", deepLink);
          }}
        }});
      }}
      // Auto-attempt native app handoff shortly after paint
      setTimeout(function() {{
        try {{ window.location.href = deepLink; }} catch (e) {{}}
      }}, 160);
    }})();
  </script>
</body>
</html>
"""
    return HTMLResponse(content=page_html, status_code=200)
