"""Dev server for QuickRead: serves this folder on the LAN with caching turned off,
so phones always load the latest code after a change.  Usage: python3 serve.py [port]"""
import functools
import http.server
import os
import socket
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 5173
here = os.path.dirname(os.path.abspath(__file__))
try:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.connect(("10.255.255.255", 1))
    ip = s.getsockname()[0]
except OSError:
    ip = "localhost"
print(f"QuickRead on http://localhost:{port}  and  http://{ip}:{port}", flush=True)
handler = functools.partial(NoCache, directory=here)
http.server.ThreadingHTTPServer(("0.0.0.0", port), handler).serve_forever()
