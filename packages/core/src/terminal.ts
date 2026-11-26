import { execFileSync } from "node:child_process";

/**
 * 터미널 어댑터: 대화형 에이전트 세션을 띄우고, 입력을 넣고, 화면을 읽고, 살아 있는지 본다.
 * tmux는 내장. 다른 터미널(cmux, herdr, orca 등)은 `@mshr/term-<name>` 패키지가 기본 내보내기로 이 인터페이스를 구현한다.
 */
export interface TerminalAdapter {
  readonly name: string;
  /** 새 세션(창/패널)에서 command를 실행하고, 이후 호출에 쓸 대상 id를 돌려준다. */
  spawn(opts: SpawnOptions): string;
  /** 한 줄을 입력하고 Enter를 보낸다. */
  send(target: string, text: string): void;
  /** 화면(스크롤백 포함 마지막 lines줄) 텍스트. */
  read(target: string, lines?: number): string;
  alive(target: string): boolean;
  close(target: string): void;
  /** 사람이 세션을 보려면 무엇을 하면 되는지. */
  attachHint(group: string): string;
}

export interface SpawnOptions {
  /** 세션들을 묶는 이름 (tmux에서는 tmux 세션 이름). */
  group: string;
  /** 이 세션의 이름 (tmux 창 이름). */
  name: string;
  cwd: string;
  command: string;
  env: Record<string, string>;
}

const tmux = (args: string[], input?: string): string =>
  execFileSync("tmux", args, { encoding: "utf8", stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], input });

export const tmuxAdapter: TerminalAdapter = {
  name: "tmux",
  spawn({ group, name, cwd, command, env }) {
    const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    let exists = true;
    try {
      tmux(["has-session", "-t", `=${group}`]);
    } catch {
      exists = false;
    }
    const base = exists
      ? ["new-window", "-d", "-t", `=${group}:`, "-n", name]
      : ["new-session", "-d", "-s", group, "-n", name, "-x", "200", "-y", "50"];
    return tmux([...base, "-P", "-F", "#{pane_id}", "-c", cwd, ...envArgs, command]).trim();
  },
  send(target, text) {
    tmux(["send-keys", "-t", target, "-l", text]);
    // 같은 호출에 Enter를 붙이면 일부 TUI가 붙여넣기 안의 줄바꿈으로 받는다.
    execFileSync("sleep", ["0.3"]);
    tmux(["send-keys", "-t", target, "Enter"]);
  },
  read(target, lines = 200) {
    return tmux(["capture-pane", "-p", "-J", "-t", target, "-S", `-${lines}`]);
  },
  alive(target) {
    try {
      return tmux(["display-message", "-p", "-t", target, "#{pane_dead}"]).trim() === "0";
    } catch {
      return false;
    }
  },
  close(target) {
    try {
      tmux(["kill-pane", "-t", target]);
    } catch {
      // 이미 없음
    }
  },
  attachHint(group) {
    return `tmux attach -t ${group}`;
  },
};

/** 이름으로 어댑터를 찾는다. tmux 외에는 @mshr/term-<name> 패키지를 불러온다. */
export async function loadAdapter(name: string): Promise<TerminalAdapter> {
  if (name === "tmux") return tmuxAdapter;
  const mod = (await import(`@mshr/term-${name}`)) as { default?: TerminalAdapter };
  if (!mod.default) throw new Error(`@mshr/term-${name} has no default export`);
  return mod.default;
}
