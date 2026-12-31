/** Claude Code의 대화 하나에 지금까지 든 비용 (달러). 사용자가 멈춘 차례의 비용은 결과 줄로 나오지 않지만 대화에는 적혀 있다. 모델을 부르지 않아 비용이 들지 않는다. */
import { execFile } from "node:child_process";

const ARGS = ["-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true })];

/** cwd: 그 대화를 하던 폴더. 알 수 없으면 undefined. */
export function claudeCost(session: string, cwd: string, env: NodeJS.ProcessEnv): Promise<number | undefined> {
  return new Promise((done) => {
    const child = execFile("claude", [...ARGS, "--resume", session], { env, cwd, timeout: 15_000, maxBuffer: 16 << 20 }, (_, out) => done(costIn(String(out))));
    child.stdin?.on("error", () => {});
    child.stdin?.end("/cost");
  });
}

function costIn(out: string): number | undefined {
  for (const line of out.split("\n")) {
    try {
      const { type, total_cost_usd } = JSON.parse(line) as { type?: string; total_cost_usd?: number };
      if (type === "result") return total_cost_usd;
    } catch {
      continue; // 다른 글이 섞일 수 있다.
    }
  }
  return undefined;
}
