#!/bin/sh
# Serve only this documentation draft (no sample page, no SDK modules).
# For the demo iframe and the real SDK, use the checkout's ./run.sh instead.
cd "$(dirname "$0")"
PORT="${1:-8790}"
echo "PulseFX SDK docs draft: http://127.0.0.1:$PORT/"
exec python3 - "$PORT" <<'PY'
import http.server, sys
port = int(sys.argv[1])
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
        '.mjs': 'text/javascript', '.js': 'text/javascript', '.svg': 'image/svg+xml',
        '.txt': 'text/plain; charset=utf-8'}
    def log_message(self, fmt, *a):
        sys.stderr.write('%s %s\n' % (self.log_date_time_string(), fmt % a))
http.server.ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()
PY
