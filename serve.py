"""Local server for development: like `python -m http.server`, but tells the
browser not to cache, so edited JS modules are picked up on reload.

    python serve.py          # http://localhost:8123
"""
import functools
import http.server
import os
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
    root = os.path.dirname(os.path.abspath(__file__))
    handler = functools.partial(NoCacheHandler, directory=root)
    print(f"Serving on http://localhost:{port}")
    http.server.ThreadingHTTPServer.allow_reuse_address = False  # fail if the port is taken
    http.server.ThreadingHTTPServer(("", port), handler).serve_forever()
