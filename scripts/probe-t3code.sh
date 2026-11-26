#!/bin/sh
# T3 Code(t3) CLI 출력을 docs/t3code-probe/에 남긴다. 없으면 공개 저장소(pingdotgg/t3code)의 문서와 CLI 소스를 받아 둔다.
set -u
out=docs/t3code-probe
mkdir -p "$out/repo"
T3=${MSHR_T3_BIN:-t3}
if command -v "$T3" >/dev/null 2>&1; then
  "$T3" --version > "$out/version.txt" 2>&1
  "$T3" --help > "$out/help.txt" 2>&1
  for c in serve thread "thread start" "thread send" "thread show" "thread list" "thread stop" project "project add"; do echo "=== t3 $c --help"; "$T3" $c --help 2>&1; done > "$out/subcommands.txt"
  for c in "thread start" "thread send" "thread show" "thread list" "thread stop" "thread archive" "thread interrupt" "project add" "project list" status serve; do echo "=== t3 $c --help"; "$T3" $c --help 2>&1; done > "$out/subcommands-detail.txt"
  "$T3" status --json > "$out/status.json" 2>&1; echo "exit=$?" >> "$out/status.json"
  "$T3" thread list --json > "$out/thread-list.json" 2>&1; echo "exit=$?" >> "$out/thread-list.json"
  "$T3" project list --json > "$out/project-list.json" 2>&1; echo "exit=$?" >> "$out/project-list.json"
  echo "installed: $("$T3" --version 2>&1)" > "$out/availability.txt"
else
  echo "t3 not installed (which t3: none, no T3 Code app)" > "$out/availability.txt"
fi
curl -fsSL https://raw.githubusercontent.com/pingdotgg/t3code/main/README.md -o "$out/repo/README.md" || echo "README fetch failed" >> "$out/availability.txt"
curl -fsSL "https://api.github.com/repos/pingdotgg/t3code/git/trees/main?recursive=1" -o "$out/repo/tree.json" || { echo "tree fetch failed" >> "$out/availability.txt"; exit 0; }
node -e '
const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).tree||[];
const files=t.filter(f=>f.type==="blob").map(f=>f.path);
require("fs").writeFileSync(process.argv[2],files.join("\n")+"\n");
const pick=files.filter(p=>!p.startsWith(".repos/")&&(/^apps\/server\/src\/cli\/[^/]+\.ts$/.test(p)||p==="apps/server/package.json"||/^docs\/.*\.mdx?$/i.test(p))&&!/\.test\.|\.spec\./.test(p)).slice(0,80);
console.log(pick.join("\n"));' "$out/repo/tree.json" "$out/repo/files.txt" > "$out/repo/picked.txt"
while read -r f; do
  d="$out/repo/src/$(dirname "$f")"; mkdir -p "$d"
  curl -fsSL "https://raw.githubusercontent.com/pingdotgg/t3code/main/$f" -o "$out/repo/src/$f" 2>/dev/null || echo "fetch failed: $f" >> "$out/repo/fetch-errors.txt"
done < "$out/repo/picked.txt"
cat "$out/availability.txt"; echo "picked $(wc -l < "$out/repo/picked.txt") files of $(wc -l < "$out/repo/files.txt")"
