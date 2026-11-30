#!/bin/sh
# Unit tests (tested with Node 24; no npm install needed). Tests needing research references or ffmpeg skip themselves.
cd "$(dirname "$0")/sdk" && exec node --test */*.test.mjs
