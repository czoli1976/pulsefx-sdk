#!/bin/sh
# Unit tests. Page scripts are ES modules. --input-type applies to stdin (Node refuses it on a file path).
# Tested with Node 22 and Node 24. No npm install. Tests that need weights, ffmpeg or research files skip themselves.
root=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
set -e
for f in "$root"/samples/playground/js/*.js; do
  node --input-type=module --check < "$f"
done
cd "$root/sdk" && exec node --test */*.test.mjs
