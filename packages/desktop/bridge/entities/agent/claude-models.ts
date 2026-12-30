/**
 * Claude Code에서 고를 수 있는 모델. 계정과 설정마다 다르고 새로 생기기도 해서 적어 두지 않고 Claude Code에 묻는다.
 * Agent SDK의 supportedModels()와 같은 물음이다. 모델을 부르지 않고, 사용자의 훅과 MCP 서버도 띄우지 않는다.
 */
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import type { Model } from "./agents.js";

const ASK = { type: "control_request", request_id: "models", request: { subtype: "initialize" } };
const ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true })];

/** 답하지 않거나 이 물음을 모르는 예전 버전이면 비어 있다. 그때는 Claude Code의 설정을 따른다. */
export function claudeModels(env: NodeJS.ProcessEnv): Promise<Model[]> {
  return new Promise((done) => {
    const child = execFile("claude", ARGS, { env, cwd: tmpdir(), timeout: 5000, maxBuffer: 16 << 20 }, (_, out) => done(modelsIn(String(out))));
    child.stdin?.on("error", () => {});
    child.stdin?.end(`${JSON.stringify(ASK)}\n`);
  });
}

function modelsIn(out: string): Model[] {
  for (const line of out.split("\n")) {
    try {
      const { type, response } = JSON.parse(line) as { type?: string; response?: { response?: { models?: { value: string; displayName: string }[] } } };
      // default는 설정을 따르는 것이라 앱의 "설정대로"와 같다.
      if (type === "control_response") return (response?.response?.models ?? []).filter((one) => one.value !== "default").map((one) => ({ id: one.value, label: one.displayName }));
    } catch {
      continue; // 다른 글이 섞일 수 있다.
    }
  }
  return [];
}
