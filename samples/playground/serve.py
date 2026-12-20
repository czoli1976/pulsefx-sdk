#!/usr/bin/env python3
"""Tiny static server for the PulseFX SDK prototype.
- /samples/playground/...  -> this folder (the page, backgrounds incl. video, segmentation weights)
- /samples/models/...      -> <checkout>/samples/models (standalone models page)
- /samples/audio/...       -> <checkout>/samples/audio (audio-only denoise sample)
- /FETCH.json           -> <checkout>/FETCH.json (asset pins; the models page reads this one file)
- /site/...       -> <checkout>/site (local docs draft only; jailed to that folder)
- /pulsefx-video, /pulsefx-core, /pulsefx-audio, /pulsefx-compositor, /fx-inference, /public
                 -> the SDK checkout (FX_SDK_ROOT), and only those prefixes.
  Every mapped path is resolved and must stay inside its root. Requests for the rest of the
  repo (docs, scripts, tests) are refused.
Sends COOP/COEP (cross-origin isolation, enables SharedArrayBuffer) on every response.
Never serves weights/local-only/ or any mezon* file (unlicensed Mezon-NS weights stay local).
Usage: python3 serve.py [port]   (default 8735, binds 127.0.0.1)"""
import http.server, os, sys, posixpath, urllib.parse
HERE = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
SDK = os.path.realpath(os.environ.get('FX_SDK_ROOT', os.path.join(os.path.dirname(os.path.dirname(HERE)), 'sdk')))
ROOT = os.path.dirname(os.path.dirname(HERE))  # repo root (samples/playground -> samples -> root)
SITE = os.path.realpath(os.path.join(ROOT, 'site'))  # local docs/demo draft; not published
MODELS_PAGE = os.path.realpath(os.path.join(ROOT, 'samples', 'models'))
AUDIO_PAGE = os.path.realpath(os.path.join(ROOT, 'samples', 'audio'))
DENY = ('/samples/playground/weights/local-only', '/samples/playground/rust', '/samples/playground/test/node_modules')
# URL prefixes this server will map. Anything else (repo docs, scripts, tests) is refused.
ALLOWED = ('/samples', '/pulsefx', '/pulsefx-video', '/pulsefx-core', '/pulsefx-audio', '/pulsefx-compositor', '/fx-inference', '/public', '/site')
def _under(root, path):
    root = os.path.realpath(root)
    path = os.path.realpath(path)
    return path == root or path.startswith(root + os.sep)
def _jail(root, rel):
    """Join rel under root, or None if it escapes, contains .., or is a private path."""
    rel = rel.replace('\\', '/').replace('\x00', '')
    parts = []
    for part in rel.split('/'):
        if part in ('', '.'):
            continue
        if part == '..':
            return None
        parts.append(part)
    candidate = os.path.realpath(os.path.join(os.path.realpath(root), *parts)) if parts else os.path.realpath(root)
    if not _under(root, candidate):
        return None
    rel_posix = '/'.join(parts)
    base = os.path.basename(rel_posix)
    if base.endswith('.test.mjs') or base.endswith('.md') or base.endswith('.py') or base.endswith('.sh'):
        return None
    if any(part in ('test', 'tests', 'scripts') for part in parts):
        return None
    return candidate
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
        '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm',
        '.wgsl': 'text/plain', '.glsl': 'text/plain', '.onnx': 'application/octet-stream'}
    def translate_path(self, path):
        p = posixpath.normpath(urllib.parse.unquote(urllib.parse.urlsplit(path).path))
        if p == '/FETCH.json':
            return _jail(ROOT, 'FETCH.json')
        if p.startswith('/pulsefx-video/models/'):   # local manifest entries (models.json url ../pulsefx-video/models/...)
            return _jail(HERE, os.path.join('weights', p[len('/pulsefx-video/models/'):]))
        if p == '/samples/models' or p.startswith('/samples/models/'):
            return _jail(MODELS_PAGE, p[len('/samples/models'):].lstrip('/'))
        if p == '/samples/audio' or p.startswith('/samples/audio/'):
            return _jail(AUDIO_PAGE, p[len('/samples/audio'):].lstrip('/'))
        if p == '/samples/playground' or p.startswith('/samples/playground/'):
            return _jail(HERE, p[len('/samples/playground'):].lstrip('/'))
        if p == '/site' or p.startswith('/site/'):
            return _jail(SITE, p[len('/site'):].lstrip('/'))
        if p == '/public' or p.startswith('/public/'):
            return _jail(os.path.join(SDK, 'public'), p[len('/public'):].lstrip('/'))
        for prefix in ('/pulsefx', '/pulsefx-video', '/pulsefx-core', '/pulsefx-audio', '/pulsefx-compositor', '/fx-inference'):
            if p == prefix or p.startswith(prefix + '/'):
                return _jail(SDK, p.lstrip('/'))
        return None
    def _request_path(self):
        return posixpath.normpath(urllib.parse.unquote(urllib.parse.urlsplit(self.path).path))
    def _refused(self):
        p = self._request_path()
        if p in ('/', '/.'):
            return False
        if p == '/FETCH.json':
            return self.translate_path(self.path) is None
        if not p.startswith(ALLOWED) or p.startswith(DENY) or 'mezon' in p.lower():
            return True
        return self.translate_path(self.path) is None
    def do_HEAD(self):
        if self._request_path() in ('/', '/.'):
            self.send_response(302); self.send_header('Location', '/samples/playground/'); self.end_headers(); return
        if self._refused():
            self.send_error(404); return
        return super().do_HEAD()
    def do_GET(self):
        p = self._request_path()
        if p in ('/', '/.'):
            self.send_response(302); self.send_header('Location', '/samples/playground/'); self.end_headers(); return
        # /site and /site/ are a directory; SimpleHTTPRequestHandler adds the trailing slash
        # and serves index.html. Do not redirect on normpath(p)=='/site' — that would loop,
        # because normpath('/site/') is '/site'.
        if self._refused():
            self.send_error(404); return
        rng = self.headers.get('Range')
        path = self.translate_path(self.path)
        if path is None:
            self.send_error(404); return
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
    def list_directory(self, path):
        self.send_error(404)
        return None
    def log_message(self, fmt, *a):
        sys.stderr.write('%s %s\n' % (self.log_date_time_string(), fmt % a))
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8735
http.server.ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()
