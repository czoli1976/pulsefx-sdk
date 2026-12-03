#!/bin/sh
# Serve the sample/test page from this folder. Usage: ./run.sh [port]   (default 8735; pick another if 8735 is busy)
# samples/playground/serve.py serves /samples/playground/* from ./prototype and everything else (SDK modules, shaders) from FX_SDK_ROOT.
# It sends COOP/COEP/CORP on every response and refuses any path containing "mezon" or weights/local-only/.
cd "$(dirname "$0")"
FX_SDK_ROOT="$(pwd)/sdk"; export FX_SDK_ROOT
PORT="${1:-8735}"
echo "PulseFX Playground:  http://localhost:$PORT/samples/playground/   (FX_SDK_ROOT=$FX_SDK_ROOT)"
echo "PulseFX SDK docs draft: http://localhost:$PORT/site/"
exec python3 samples/playground/serve.py "$PORT"
