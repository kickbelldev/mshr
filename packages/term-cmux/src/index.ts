import { commandLine, findField, parseJson, runTool, type TerminalAdapter } from "@mshr/core";

// cmux (macOS): https://cmux.com/docs/api.txt
// 실험적: 새 패널의 id 출력, 패널 하나 닫기, 다른 패널 화면 읽기는 문서에 분명하지 않다.
// 패널 목록을 만들기 전후로 비교해 새 패널을 찾고, 닫을 때는 Ctrl-C (\u0003) 후 exit를 보낸다.
// 외부에서 제어하려면 cmux 소켓 접근 모드가 허용되어 있어야 한다. 바이너리 경로는 MSHR_CMUX_BIN.

const bin = () => process.env.MSHR_CMUX_BIN ?? "cmux";
const cmux = (args: string[]) => runTool(bin(), args);

function surfaceIds(): string[] {
  const out = parseJson(cmux(["list-panels", "--json", "--id-format", "uuids"]));
  const ids: string[] = [];
  (function walk(v: unknown): void {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const id = o.surface_id ?? o.id;
      if (typeof id === "string") ids.push(id);
      Object.values(o).forEach(walk);
    }
  })(out);
  return [...new Set(ids)];
}

const adapter: TerminalAdapter = {
  name: "cmux",
  spawn({ name, cwd, command, env }) {
    const before = new Set(surfaceIds());
    const out = parseJson(cmux(["new-split", "right", "--command", commandLine({ cwd, env, command })]));
    const created = findField(out, ["surface_id"]) ?? surfaceIds().find((id) => !before.has(id));
    if (!created) throw new Error(`could not find the cmux surface created for ${name}`);
    return created;
  },
  send(target, text) {
    cmux(["send", "--surface", target, text]);
    cmux(["send-key", "--surface", target, "enter"]);
  },
  read(target) {
    return cmux(["read-screen", "--surface", target, "--scrollback"]);
  },
  alive(target) {
    try {
      return surfaceIds().includes(target);
    } catch {
      return false;
    }
  },
  close(target) {
    try {
      cmux(["send", "--surface", target, "\u0003"]); // Ctrl-C (send-key 목록에 없음)
      cmux(["send", "--surface", target, "exit"]);
      cmux(["send-key", "--surface", target, "enter"]);
    } catch {
      // 이미 없음
    }
  },
  attachHint() {
    return "look at the cmux window (members are splits)";
  },
};

export default adapter;
