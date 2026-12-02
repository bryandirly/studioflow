"""
Isolated subprocess entrypoint for 6-stem separation.

Running heavy PyTorch / BS-RoFormer / Demucs inference in a dedicated child Python
process keeps FastAPI's event loop, Python GIL, audio streaming (`Range` requests),
and `/api/jobs` polling 100% responsive even during GPU-intensive 3-stage separation.

Usage:
    python -m app.workers.stem_worker --job <job_id> --track <track_id> --quality <clean|fast>
"""

from __future__ import annotations

import argparse
import logging
import sys

from app.config import configure_model_cache_env, ensure_storage_dirs
from app.database import init_db
from app.services.job_queue import JobCanceledError, is_job_canceled, update_job
from app.services.stems import run_stem_separation_job


def main() -> int:
    parser = argparse.ArgumentParser(description="StudioFlow Stem Separation Subprocess Worker")
    parser.add_argument("--job", required=True, help="SQLite job ID")
    parser.add_argument("--track", required=True, help="SQLite track ID")
    parser.add_argument("--quality", default="clean", choices=["clean", "fast"])
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    configure_model_cache_env()
    ensure_storage_dirs()
    init_db()

    try:
        run_stem_separation_job(args.job, args.track, quality=args.quality)
        return 0
    except JobCanceledError:
        logging.getLogger("studioflow.stem_worker").info(
            "Stem worker canceled cleanly for job=%s track=%s", args.job, args.track
        )
        return 0
    except BaseException as exc:
        if is_job_canceled(args.job):
            return 0
        logging.getLogger("studioflow.stem_worker").exception(
            "Stem worker subprocess failed for job=%s track=%s", args.job, args.track
        )
        msg = str(exc).strip() or "Stem separation failed unexpectedly."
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
