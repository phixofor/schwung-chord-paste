#!/bin/sh
# Pasting is the same code in schwung-chord-paste and schwung-hum-paste. This fails if a
# change was made in only one of them: ./tests/same.sh path/to/the/other/repo
set -e
other=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."
mkdir -p build
for f in src/paste.h tests/sim.c tests/same.sh; do cmp "$f" "$other/$f"; done
shared() { sed -n '/^\/\* -* pasting: /,/^\/\* -* the screen/p' "$1"/*-paste/ui.js; }
shared . > build/shared.js
shared "$other" > build/shared-other.js
[ -s build/shared.js ]
cmp build/shared.js build/shared-other.js
echo "same paste code"
