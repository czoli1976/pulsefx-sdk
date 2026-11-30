#!/usr/bin/env python3
"""Tiny static server for the FX SDK prototype.
- /prototype/...  -> this folder (the page, backgrounds incl. video, segmentation weights)
- /site/...       -> <checkout>/site (local docs/demo draft; not published)
- everything else -> the fx-sdk main checkout (/workspace/fx-sdk-main), so SDK modules and the
  shaders they fetch with absolute paths (/fx-compositor/...) resolve exactly as on main.
Sends COOP/COEP (cross-origin isolation, enables SharedArrayBuffer) on every response.
Never serves weights/local-only/ or any mezon* file (unlicensed Mezon-NS weights stay local).
Usage: python3 serve.py [port]   (default 8735, binds 127.0.0.1)"""
import http.server, os, sys, posixpath, urllib.parse
HERE = os.path.dirname(os.path.abspath(__file__))
SDK = os.environ.get('FX_SDK_ROOT', '/workspace/fx-sdk-main')
ROOT = os.path.dirname(HERE)  # checkout root (…/fx-sdk-handoff or …/fx-demo3)
SITE = os.path.join(ROOT, 'site')  # local docs/demo draft; not published
DENY = ('/prototype/weights/local-only', '/prototype/rust', '/prototype/test/node_modules')
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
        '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm',
        '.wgsl': 'text/plain', '.glsl': 'text/plain', '.onnx': 'application/octet-stream'}
    def translate_path(self, path):
        p = posixpath.normpath(urllib.parse.unquote(urllib.parse.urlsplit(path).path))
        if p.startswith('/fx-video/models/'):   # local manifest entries (models.json url ../fx-video/models/...)
            return os.path.join(HERE, 'weights', p[len('/fx-video/models/'):])
        if p.startswith('/prototype'):
            return os.path.join(HERE, p[len('/prototype'):].lstrip('/'))
        if p == '/site' or p.startswith('/site/'):
            return os.path.join(SITE, p[len('/site'):].lstrip('/'))
        return os.path.join(SDK, p.lstrip('/'))
    def do_GET(self):
        p = posixpath.normpath(urllib.parse.unquote(urllib.parse.urlsplit(self.path).path))
        if p in ('/', '/.'):
            self.send_response(302); self.send_header('Location', '/prototype/'); self.end_headers(); return
        # /site and /site/ are a directory; SimpleHTTPRequestHandler adds the trailing slash
        # and serves index.html. Do not redirect on normpath(p)=='/site' — that would loop,
        # because normpath('/site/') is '/site'.
        if p.startswith(DENY) or 'mezon' in p.lower():
            self.send_error(404); return
        rng = self.headers.get('Range')
        path = self.translate_path(self.path)
        if rng and rng.startswith('bytes=') and os.path.isfile(path):   # single byte range, for <video> backgrounds
            size = os.path.getsize(path)
            a, _, b = rng[6:].split(',')[0].partition('-')
            start = int(a) if a else max(0, size - int(b)); end = int(b) if a and b else size - 1
            end = min(end, size - 1)
            if start > end: self.send_error(416); return
            self.send_response(206)
            self.send_header('Content-Type', self.guess_type(path)); self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}'); self.send_header('Content-Length', str(end - start + 1))
            self.end_headers()
            with open(path, 'rb') as f:
                f.seek(start); left = end - start + 1
                while left > 0:
                    chunk = f.read(min(1 << 20, left))
                    if not chunk: break
                    try: self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError): return
                    left -= len(chunk)
            return
        return super().do_GET()
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def log_message(self, fmt, *a):
        sys.stderr.write('%s %s\n' % (self.log_date_time_string(), fmt % a))
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8735
http.server.ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()
