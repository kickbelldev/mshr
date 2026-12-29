/**
 * 요청을 맡길 수 있는 에이전트. 시작하고 이어 가는 명령과, 그 에이전트가 찍는 한 줄을 읽는 법만 안다.
 * 둘 다 화면 없이 도는 방식이라 묻지 않고 할 수 있는 일을 미리 정한다: 맡긴 폴더의 파일 편집과 msh 명령.
 * msh는 그래프에 적은 명령을 돌리므로 사실상 셸을 쓰는 것과 같다. 요청 화면이 이 점을 사용자에게 알린다.
 */
export type AgentName = "claude" | "codex";

/** 에이전트가 찍은 한 줄에서 앱이 쓰는 것. */
export type Entry =
  | { kind: "session"; id: string }
  | { kind: "said"; text: string }
  | { kind: "did"; text: string }
  | { kind: "ended"; ok: boolean; text?: string };

interface Agent {
  /**
   * 처음이면 session은 앱이 정한 번호, 이어 갈 때는 에이전트가 알려 준 번호. 시킬 말은 표준 입력으로 준다.
   * dirs: 시작하는 폴더 말고도 읽고 고칠 폴더 (지도의 기록이 있는 작업의 폴더, 함께 일할 다른 저장소).
   */
  args(session: string, resume: boolean, dirs: string[]): string[];
  read(event: Record<string, any>): Entry[];
  env?: Record<string, string>;
}

const oneLine = (text: unknown, max = 160) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

export const AGENTS: Record<AgentName, Agent> = {
  claude: {
    // 서브에이전트가 한 말도 함께 찍는다 (activity.ts). 같은 일을 하는 옵션은 예전 버전이 모르는 옵션이라며 멈춘다.
    env: { CLAUDE_CODE_FORWARD_SUBAGENT_TEXT: "1" },
    args: (session, resume, dirs) => [
      "-p", "--add-dir", ...dirs, "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--allowedTools", "Bash(msh *)",
      resume ? "--resume" : "--session-id", session,
    ],
    read(event) {
      // 서브에이전트가 한 일은 태스크를 눌렀을 때 보인다 (activity.ts).
      if (event.parent_tool_use_id) return [];
      if (event.type === "system" && event.subtype === "init") return [{ kind: "session", id: event.session_id }];
      if (event.type === "result") return [{ kind: "ended", ok: !event.is_error, text: event.result ?? event.errors?.join("\n") }];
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
    args: (session, resume, dirs) => ["exec", "--json", "--skip-git-repo-check", "-c", "allow_login_shell=false", "--sandbox", "workspace-write", ...dirs.flatMap((dir) => ["--add-dir", dir]), ...(resume ? ["resume", session, "-"] : ["-"])],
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
