#!/bin/sh
# Builds dsp.so for Move (aarch64 Linux), tests everything, and packs chord-paste-module.tar.gz.
# Needs node, curl, `pip install ziglang`, and Schwung's sources: ./build.sh path/to/schwung/src/
# The tests use the newest chords from the original repository, so a release there that the
# module can't read shows up here.
set -e
cd "$(dirname "$0")"
mkdir -p build
[ -s build/pack.zip ] || curl -fsSL -o build/pack.zip "$(curl -fsSL https://api.github.com/repos/ldrolez/free-midi-chords/releases/latest |
  sed -n 's/.*"browser_download_url": *"\([^"]*free-midi-progressions[^"]*\.zip\)".*/\1/p')"
ZIG="${PYTHON:-python3} -m ziglang cc -Wall -Wextra -Isrc"
$ZIG -target wasm32-wasi -mexec-model=reactor -O2 -fvisibility=hidden -Wl,--export-dynamic '-DMODULE="../src/chord_paste.c"' tests/sim.c -o build/sim.wasm
node tests/test.mjs build/sim.wasm "$1" build/pack.zip
$ZIG -target aarch64-linux-gnu.2.17 -O2 -s -shared -fPIC -fvisibility=hidden src/chord_paste.c -o chord-paste/dsp.so
tar --owner=0 --group=0 -czf chord-paste-module.tar.gz chord-paste
