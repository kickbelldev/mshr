#!/bin/sh
# herdr (hc) CLI 출력을 docs/herdr-probe/에 남긴다. 이 스크립트가 만든 터미널 하나만 건드린다.
set -u
out=docs/herdr-probe
mkdir -p "$out"
HC=${MSHR_HERDR_BIN:-hc}
"$HC" --version > "$out/version.txt" 2>&1 || { echo "hc not found"; exit 1; }
"$HC" --help > "$out/help.txt" 2>&1
for c in run send keys read kill rm get ls wait interrupt label; do echo "=== hc $c --help"; "$HC" $c --help 2>&1; done > "$out/subcommands.txt"
"$HC" schema > "$out/schema.json" 2>&1
"$HC" server status > "$out/server-status.json" 2>&1
# 실측: 이 프로브 전용 터미널 하나 (이름으로 구분), 다른 터미널은 건드리지 않는다
name="mshr-probe-$$"
"$HC" run --bg --json --no-parent --name "$name" --cwd /tmp -- sh -c 'cd /tmp && env MSHR_PROBE=1 bash' > "$out/run-bg.json" 2>&1
addr=$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(j.address??j.terminal?.address??"")' "$out/run-bg.json" 2>/dev/null)
echo "address=$addr name=$name" > "$out/address.txt"
t=${addr:-$name}
sleep 1
"$HC" send --json "$t" 'echo hello-$MSHR_PROBE-mshr' > "$out/send.json" 2>&1
sleep 1
"$HC" read "$t" --lines 20 > "$out/read.txt" 2>&1
"$HC" read --json "$t" --lines 20 > "$out/read.json" 2>&1
"$HC" get --json "$t" > "$out/get-live.json" 2>&1
"$HC" kill --json "$t" > "$out/kill.json" 2>&1
sleep 1
"$HC" get --json "$t" > "$out/get-after-kill.json" 2>&1; echo "exit=$?" >> "$out/get-after-kill.json"
"$HC" rm --json "$t" > "$out/rm.json" 2>&1
"$HC" get --json "$t" > "$out/get-after-rm.json" 2>&1; echo "exit=$?" >> "$out/get-after-rm.json"
grep -q 'hello-1-mshr' "$out/read.txt" && echo "probe ok: $t" || { echo "probe: hello-1-mshr not on screen"; exit 1; }
