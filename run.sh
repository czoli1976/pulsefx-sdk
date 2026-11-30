#!/bin/sh
# Serve the sample/test page from this folder. Usage: ./run.sh [port]   (default 8735; pick another if 8735 is busy)
# prototype/serve.py serves /prototype/* from ./prototype and everything else (SDK modules, shaders) from FX_SDK_ROOT.
# It sends COOP/COEP/CORP on every response and refuses any path containing "mezon" or weights/local-only/.
cd "$(dirname "$0")"
FX_SDK_ROOT="$(pwd)/sdk"; export FX_SDK_ROOT
PORT="${1:-8735}"
echo "FX-SDK Playground:  http://localhost:$PORT/prototype/   (FX_SDK_ROOT=$FX_SDK_ROOT)"
echo "FX SDK docs draft: http://localhost:$PORT/site/"
exec python3 prototype/serve.py "$PORT"
