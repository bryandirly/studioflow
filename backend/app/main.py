import asyncio
from contextlib import asynccontextmanager, suppress
import logging
import traceback
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import configure_model_cache_env
from app.database import init_db
from app.routers import (
    analysis,
    artists,
    downloads,
    genres,
    health,
    jobs,
    library,
    lyrics,
    playlists,
    sheets,
    stems,
    storage,
    sync,
    tracks,
)
from app.services.cache_manager import (
    cleanup_orphaned_mixer_staging_dirs,
    clear_all_temp_cache,
    sweep_idle_transposed,
)
from app.services.job_queue import recover_interrupted_jobs, shutdown_executor

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("studioflow.api")


async def _periodic_cache_sweeper() -> None:
    """Sweep idle transposed `.wav` files (>15 min idle) every 5 minutes."""
    while True:
        await asyncio.sleep(5 * 60)
        try:
            await asyncio.to_thread(sweep_idle_transposed)
        except Exception as exc:
            logger.debug("Periodic cache sweep skipped: %s", exc)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    configure_model_cache_env()
    init_db()
    recover_interrupted_jobs()
    # Startup sweep: remove any orphaned temporary .wav files & interrupted mixer staging dirs
    clear_all_temp_cache(include_active=True)
    cleanup_orphaned_mixer_staging_dirs()
    sweeper_task = asyncio.create_task(_periodic_cache_sweeper())
    logger.info("StudioFlow backend initialized (ML models load lazily on demand).")
    try:
        yield
    finally:
        sweeper_task.cancel()
        with suppress(asyncio.CancelledError):
            await sweeper_task
        shutdown_executor()
        # Shutdown sweep: leave zero orphaned temporary .wav files behind
        clear_all_temp_cache(include_active=True)


app = FastAPI(
    title="StudioFlow API",
    description="Offline-first musician audio player, URL downloader, chords/lyrics, 6-stem mixer, sheet music, and adaptive AI library suite.",
    version="1.0.11",
    lifespan=lifespan,
)

# Allow Electron desktop loopback server (any port), Capacitor Android WebView, LAN Wi-Fi, and Cloudflare Quick Tunnels
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "https://localhost",
        "http://localhost",
        "capacitor://localhost",
        "ionic://localhost",
        "app://studioflow",
    ],
    allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|https?://(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?|https://[a-z0-9-]+\.trycloudflare\.com|capacitor://.*|app://.*)$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "Accept-Ranges",
        "Content-Range",
        "Content-Length",
        "Content-Type",
        "Content-Disposition",
        "ETag",
    ],
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.error("Unhandled error on %s %s:\n%s", request.method, request.url.path, traceback.format_exc())
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected internal server error occurred. Check the backend console for details."},
    )


app.include_router(health.router, prefix="/api")
app.include_router(tracks.router, prefix="/api")
app.include_router(analysis.router, prefix="/api")
app.include_router(artists.router, prefix="/api")
app.include_router(genres.router, prefix="/api")
app.include_router(lyrics.router, prefix="/api")
app.include_router(playlists.router, prefix="/api")
app.include_router(downloads.router, prefix="/api")
app.include_router(jobs.router, prefix="/api")
app.include_router(stems.router, prefix="/api")
app.include_router(sheets.router, prefix="/api")
app.include_router(storage.router, prefix="/api")
app.include_router(library.router, prefix="/api")
app.include_router(sync.router, prefix="/api")
app.include_router(sync.connect_router)
