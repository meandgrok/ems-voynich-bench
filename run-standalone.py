#!/usr/bin/env python3
"""EMS Voynich Bench - standalone browser launcher (Windows, macOS, Linux).

Starts the local server in prod/voynich_sys and opens the bench in your default
browser. No Deck Host needed beyond Python 3.9+.

  python run-standalone.py
  python run-standalone.py --no-browser     # just serve, don't open a browser
  python run-standalone.py --port 43165     # use a different port

The server listens on 127.0.0.1 only.
"""

from __future__ import annotations

import argparse
import os
import sys
import threading
import webbrowser
from pathlib import Path

sys.dont_write_bytecode = True

ROM = Path(__file__).resolve().parent
SYS = ROM / "prod" / "voynich_sys"
sys.path.insert(0, str(SYS))


def main() -> int:
    ap = argparse.ArgumentParser(description="Run EMS Voynich Bench in a browser.")
    ap.add_argument("--port", type=int, default=int(os.environ.get("EVB_PORT", "43164")))
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    if not (SYS / "index.html").is_file():
        print("EMS Voynich Bench: prod/voynich_sys/index.html is missing", file=sys.stderr)
        return 1

    os.environ["EVB_PORT"] = str(args.port)
    import server  # prod/voynich_sys/server.py
    from http.server import ThreadingHTTPServer

    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", args.port), server.Handler)
    except OSError as exc:
        print(f"EMS Voynich Bench: could not listen on port {args.port}: {exc}", file=sys.stderr)
        return 1

    url = f"http://127.0.0.1:{args.port}/"
    print(f"EMS Voynich Bench  {url}")
    print("Press Ctrl+C to stop.")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbench closed")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
