/**
 * 요청을 맡길 수 있는 에이전트. 시작하고 이어 가는 명령과, 그 에이전트가 찍는 한 줄을 읽는 법만 안다.
 * 둘 다 화면 없이 도는 방식이라 묻지 않고 할 수 있는 일을 미리 정한다: 맡긴 폴더의 파일 편집과 msh 명령. 연결된 도구는 앱이 물어 준다(tool-hook.ts).
 * msh는 그래프에 적은 명령을 돌리므로 사실상 셸을 쓰는 것과 같다. 요청 화면이 이 점을 사용자에게 알린다.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeCost } from "./claude-cost.js";
import { claudeModels } from "./claude-models.js";

export type AgentName = "claude" | "codex";

/** id: 에이전트에게 그대로 넘기는 이름 */
export interface Model { id: string; label: string }

/** 에이전트가 찍은 한 줄에서 앱이 쓰는 것. */
export type Entry =
  | { kind: "session"; id: string }
  | { kind: "said"; text: string }
  | { kind: "did"; text: string }
  /** capped: 사용자가 정한 비용 상한에 닿아 멈췄다. */
  | { kind: "ended"; ok: boolean; text?: string; capped?: true }
  /** 그 대화에 지금까지 든 비용 (달러) */
  | { kind: "cost"; session: string; usd: number }
  /** 뒤에서 아직 도는 것. agents: 그 가운데 에이전트가 있다. 나머지는 켜 둔 셸 명령이다. */
  | { kind: "behind"; agents: boolean };

interface Agent {
  /**
   * 처음이면 session은 앱이 정한 번호, 이어 갈 때는 에이전트가 알려 준 번호. 시킬 말은 표준 입력으로 준다.
   * model: 사용자가 고른 모델. 없으면 에이전트의 설정을 따른다.
   * cwd: 시작하는 폴더. Codex는 이어 갈 때 처음 시작한 폴더를 따르므로 따로 알려야 worktree로 옮겨 간다.
   * dirs: 시작하는 폴더 말고도 읽고 고칠 폴더 (지도의 기록이 있는 작업의 폴더, 함께 일할 다른 저장소).
   * left: 이번에 쓸 수 있는 비용 (달러). 넘으면 에이전트가 스스로 멈춘다.
   * hooks: 연결된 도구를 쓰기 전에 사용자에게 묻는 훅 (tool-hook.ts).
   */
  args(session: string, resume: boolean, dirs: string[], more: { cwd: string; model?: string; web?: boolean; left?: number; hooks?: string }): string[];
  /** 그 대화에 든 비용을 모델을 부르지 않고 묻는 법. 비용을 알려 주는 에이전트에만 있고, 그런 에이전트에게만 상한을 정할 수 있다. */
  cost?: (session: string, cwd: string, env: NodeJS.ProcessEnv) => Promise<number | undefined>;
  /** 지금 고를 수 있는 모델. 알 수 없으면 비어 있고, 그때는 고르지 않고 맡긴다. */
  models(env: NodeJS.ProcessEnv): Promise<Model[]>;
  read(event: Record<string, any>): Entry[];
  env?: Record<string, string>;
}

const oneLine = (text: unknown, max = 160) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

export const codexHome = (env: NodeJS.ProcessEnv): string => env.CODEX_HOME || join(homedir(), ".codex");

export const AGENTS: Record<AgentName, Agent> = {
  claude: {
    // 서브에이전트가 한 말도 함께 찍는다 (records.ts). 같은 일을 하는 옵션은 예전 버전이 모르는 옵션이라며 멈춘다.
    // 차례를 마친 claude는 뒤에서 도는 서브에이전트를 10분만 기다렸다가 끊는다. 사용자의 답을 기다리는 중일 수 있어 끝까지 기다리게 하고, 켜 둔 셸만 남으면 앱이 끝낸다 (leads.ts의 sweep).
    env: { CLAUDE_CODE_FORWARD_SUBAGENT_TEXT: "1", CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" },
    models: claudeModels,
    cost: claudeCost,
    // 상한은 부를 때마다 처음부터 세고, 서브에이전트가 쓴 것도 든다.
    args: (session, resume, dirs, { model, web, left, hooks }) => [
      "-p", ...(model ? ["--model", model] : []), ...(left === undefined ? [] : ["--max-budget-usd", left.toFixed(2)]), ...(hooks ? ["--settings", hooks] : []), "--add-dir", ...dirs, "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--allowedTools", "Bash(msh *)", ...(web ? ["WebSearch", "WebFetch"] : []),
      resume ? "--resume" : "--session-id", session,
    ],
    read(event) {
      // 서브에이전트가 한 일은 태스크를 눌렀을 때 보인다 (records.ts).
      if (event.parent_tool_use_id) return [];
      if (event.type === "system" && event.subtype === "init") return [{ kind: "session", id: event.session_id }];
      if (event.type === "system" && event.subtype === "background_tasks_changed") return [{ kind: "behind", agents: (event.tasks ?? []).some(({ task_type }: { task_type?: string }) => /agent|workflow/.test(task_type ?? "")) }];
      if (event.type === "result") {
        const cost: Entry[] = typeof event.total_cost_usd === "number" ? [{ kind: "cost", session: event.session_id, usd: event.total_cost_usd }] : [];
        // 닿았다는 말은 앱이 사용자의 말로 한다.
        if (event.subtype === "error_max_budget_usd") return [...cost, { kind: "ended", ok: false, capped: true }];
        return [...cost, { kind: "ended", ok: !event.is_error, text: event.result ?? event.errors?.join("\n") }];
      }
      if (event.type !== "assistant") return [];
      return (event.message?.content ?? []).flatMap((part: Record<string, any>): Entry[] => {
        if (part.type === "text" && part.text.trim()) return [{ kind: "said", text: part.text }];
        if (part.type !== "tool_use") return [];
        const { command, description, file_path, pattern } = part.input ?? {};
        return [{ kind: "did", text: oneLine(command ?? [part.name, file_path ?? pattern ?? description].filter(Boolean).join(" ")) }];
      });
    },
  },
  codex: {
    // 로그인 셸은 설정 파일을 다시 읽어 PATH의 순서를 바꾼다: 사용자가 깔아 둔 msh가 앱의 msh보다 먼저 잡혀 지도가 다른 곳에 적힌다.
    // 넘겨주는 환경은 앱이 로그인 셸에서 미리 읽어 둔 것이라(loginEnv) 다시 읽지 않아도 된다. ~/.zshenv는 이래도 읽힌다.
    // 쓸 수 있는 모델은 계정마다 다르다. Codex가 마지막으로 받아 둔 목록을 읽고, 없으면 고르지 않게 한다. (codex-rs/models-manager)
    models: async (env) => {
      try {
        const { models } = JSON.parse(readFileSync(join(codexHome(env), "models_cache.json"), "utf8")) as { models: { slug: string; display_name: string; visibility: string; priority: number }[] };
        return models.filter((one) => one.visibility === "list").sort((a, b) => a.priority - b.priority).map((one) => ({ id: one.slug, label: one.display_name }));
      } catch {
        return [];
      }
    },
    args: (session, resume, dirs, { cwd, model, web, hooks }) => ["exec", "--json", "-C", cwd, ...(model ? ["-m", model] : []), ...(web ? ["-c", `web_search="live"`] : []), ...(hooks ? ["-c", hooks] : []), "--skip-git-repo-check", "-c", "allow_login_shell=false", "--sandbox", "workspace-write", ...dirs.flatMap((dir) => ["--add-dir", dir]), ...(resume ? ["resume", session, "-"] : ["-"])],
    read(event) {
      if (event.type === "thread.started") return [{ kind: "session", id: event.thread_id }];
      if (event.type === "turn.completed") return [{ kind: "ended", ok: true }];
      if (event.type === "turn.failed") return [{ kind: "ended", ok: false, text: event.error?.message }];
      if (event.type !== "item.completed") return [];
      const { item } = event;
      if (item?.type === "agent_message") return [{ kind: "said", text: item.text }];
      if (item?.type === "command_execution") return [{ kind: "did", text: oneLine(item.command) }];
      if (item?.type === "file_change") return [{ kind: "did", text: oneLine(`Edit ${(item.changes ?? []).map((c: { path: string }) => c.path).join(", ")}`) }];
      return [];
    },
  },
};
