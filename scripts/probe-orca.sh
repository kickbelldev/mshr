#!/bin/sh
# Orca CLI 출력을 docs/orca-probe/에 남긴다. orca가 없으면 공개 문서만 받아 둔다.
set -u
out=docs/orca-probe
mkdir -p "$out"
ORCA=${MSHR_ORCA_BIN:-orca}
if command -v "$ORCA" >/dev/null 2>&1; then
  "$ORCA" --help > "$out/help.txt" 2>&1
  for c in "terminal create" "terminal send" "terminal read" "terminal show" "terminal close" status; do echo "=== orca $c --help"; "$ORCA" $c --help 2>&1; done > "$out/subcommands.txt"
  echo "installed" > "$out/availability.txt"
else
  echo "orca not installed (which orca: none, no /Applications/Orca.app)" > "$out/availability.txt"
fi
curl -fsSL https://orca.dev/docs/cli/reference -o "$out/cli-reference.html" 2>"$out/curl.err" || echo "docs fetch failed" >> "$out/availability.txt"
cat "$out/availability.txt"
