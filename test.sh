#!/bin/sh
# Unit tests (tested with Node 24; no npm install needed). Tests needing research references or ffmpeg skip themselves.
# Page scripts are ES modules. --input-type applies to stdin (Node refuses it on a file path), so each file is checked that way.
# A stray backtick is a SyntaxError and the page does not load.
root=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
set -e
for f in "$root"/prototype/js/*.js; do
  node --input-type=module --check < "$f"
done
cd "$root/sdk" && exec node --test */*.test.mjs
