#!/usr/bin/env python3
"""EMS Voynich Bench -> The Deck Host."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

PROD = Path(__file__).resolve().parent
SYS = PROD / "voynich_sys"
DECK_HOST_PY = PROD.parents[2] / "Maker_CC" / "ROM_DECK" / "shell" / "deck_host.py"
PORT = os.environ.get("EVB_PORT", "43164")


def main() -> int:
    if not (SYS / "server.py").is_file():
        print("server missing", file=sys.stderr)
        return 1
    if not DECK_HOST_PY.is_file():
        print(f"Deck Host missing: {DECK_HOST_PY}", file=sys.stderr)
        return 1
    cmd = [
        sys.executable,
        str(DECK_HOST_PY),
        "--title",
        "EMS-VOYNICH-BENCH",
        "--profile",
        os.environ.get("DECK_HOST_PROFILE", "desk").strip() or "desk",
        "--width",
        os.environ.get("EVB_WIDTH", "1280"),
        "--height",
        os.environ.get("EVB_HEIGHT", "800"),
        "--url",
        f"http://127.0.0.1:{PORT}/",
        "--health",
        f"http://127.0.0.1:{PORT}/api/health",
        "--health-timeout",
        "20",
        "--spawn",
        f"{sys.executable} server.py",
        "--spawn-cwd",
        str(SYS),
    ]
    print("EMS Voynich Bench - Deck Host")
    return subprocess.call(cmd)


if __name__ == "__main__":
    raise SystemExit(main())
