#!/bin/sh
# Unit tests plus a syntax check of the playground page modules.
# Tested with Node 22 and Node 24. No npm install. Tests that need weights, ffmpeg or research files skip themselves.
set -e
cd "$(dirname "$0")"
find samples/playground -type f \( -name '*.js' -o -name '*.mjs' \) ! -path '*/js/fx/*' -print0 |
  xargs -0 -n1 node --check
cd sdk && exec node --test */*.test.mjs
