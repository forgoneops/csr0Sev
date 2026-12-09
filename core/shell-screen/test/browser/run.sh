#!/bin/sh
# Real-browser checks (P3-25..P3-28): every scenario at each size on a fresh server. Output goes to a temp dir.
cd "$(dirname "$0")/../.." || exit 1
out=$(mktemp -d "${TMPDIR:-/tmp}/shell-screen-XXXXXX"); status=0
for sc in "$PWD"/test/browser/scenarios/*.ts; do for size in 1440 390; do
  n="$(basename "$sc" .ts)-$size"; mkdir -p "$out/$n"
  if SIZE=$size timeout 150 bun test/browser/cdp.ts "$PWD" "$out/$n" "$sc" >"$out/$n/log.txt" 2>&1; then echo "PASS $n"; else echo "FAIL $n"; grep -A12 '^error' "$out/$n/log.txt" | cut -c1-300 | head -8; status=1; fi
done; done
echo "output: $out"; exit $status
