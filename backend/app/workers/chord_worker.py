"""
Isolated subprocess entrypoint for beat-synced chord & modulation analysis.

Running Demucs harmonic/bass isolation, `beat_this`, BTC 170-class Transformer,
and CQT refinement in a dedicated child Python process:
- Keeps FastAPI's event loop, audio streaming, and job polling 100% responsive.
- Enables instant OS-level cancellation (`terminate` / process-group kill) and
  immediate GPU VRAM reclamation when the user clicks Cancel.
- Prevents any single edge-case track or CUDA OOM from hanging or locking up
  the FastAPI worker pool for subsequent jobs.

Usage:
    python -m app.workers.chord_worker --job <job_id> --track <track_id> --mode <normal|detailed>
"""

from __future__ import annotations

import argparse
import logging
import sys

from app.config import configure_model_cache_env, ensure_storage_dirs
from app.database import init_db
from app.services.analysis import run_chord_analysis_job
from app.services.job_queue import JobCanceledError, is_job_canceled, update_job


def main() -> int:
    parser = argparse.ArgumentParser(description="StudioFlow Chord Analysis Subprocess Worker")
    parser.add_argument("--job", required=True, help="SQLite job ID")
    parser.add_argument("--track", required=True, help="SQLite track ID")
    parser.add_argument("--mode", default="normal", choices=["normal", "detailed"])
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    configure_model_cache_env()
    ensure_storage_dirs()
    init_db()

    try:
        run_chord_analysis_job(args.job, args.track, mode=args.mode)
        return 0
    except JobCanceledError:
        logging.getLogger("studioflow.chord_worker").info(
            "Chord worker canceled cleanly for job=%s track=%s", args.job, args.track
        )
        return 0
    except BaseException as exc:
        if is_job_canceled(args.job):
            return 0
        logging.getLogger("studioflow.chord_worker").exception(
            "Chord worker subprocess failed for job=%s track=%s", args.job, args.track
        )
        msg = str(exc).strip() or "Chord analysis failed unexpectedly."
        if len(msg) > 400:
            msg = msg[:397] + "..."
        try:
            update_job(
                args.job,
                status="failed",
                message=msg,
                error_message=msg,
                track_id=args.track,
            )
        except Exception:
            pass
        return 1


if __name__ == "__main__":
    sys.exit(main())
