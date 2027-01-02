/**
 * 견주는 방식(arm). 모두 같은 부탁, 같은 모델, 같은 허락을 받고, 다른 것은 아래에 적힌 것뿐이다.
 * - solo: 에이전트에게 그냥 맡긴다. 서브에이전트를 쓸지는 에이전트가 정한다.
 * - mshr: 같은 부탁에 "mshr로 하라"는 한 줄과 mshr의 스킬을 더한다. 그래프는 에이전트가 짠다.
 * - auto: mshr를 깔아만 둔다. 부탁은 solo와 글자 하나까지 같고, 쓸지는 에이전트가 정한다.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

export const ARMS = {
  solo: { title: "그냥 맡김" },
  auto: { title: "깔아만 둠", mshr: true },
  mshr: { title: "mshr로 맡김", mshr: true, add: { claude: "Use the mshr:run-task-graph skill: plan this as an msh graph and run it with msh.", codex: "Use the run-task-graph skill: plan this as an msh graph and run it with msh." } },
};

/** 부탁의 글. 더하는 한 줄은 에이전트마다 스킬의 이름이 달라 다르다. */
export const promptOf = (task, arm, agent) => [task.request, ARMS[arm].add?.[agent]].filter(Boolean).join("\n\n") + "\n";

/** 사용자의 설정이 어느 방식에도 섞이지 않게 물려주지 않는 환경 변수. */
const DROP = /^(MSHR_|CLAUDECODE$|CLAUDE_CODE_(?!OAUTH_TOKEN$)|CLAUDE_(EFFORT|PROJECT_DIR|PLUGIN)|CODEX_(?!HOME$)|ANTHROPIC_MODEL$|NODE_(?!EXTRA_CA_CERTS$))/;

export function envOf(place, arm) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k)));
  // 깔려 있는 msh는 빼고, mshr를 깐 방식에만 지금 재는 msh를 넣는다.
  const path = [join(place.tools, "node"), ...(ARMS[arm].mshr ? [join(place.tools, "plugin", "bin")] : []), ...(env.PATH ?? "").split(delimiter).filter((dir) => dir && !hasMsh(dir))];
  return { ...env, PATH: path.join(delimiter), MSHR_STATE_DIR: place.state, CLAUDE_CODE_FORWARD_SUBAGENT_TEXT: "1", CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_TMPDIR: place.temp };
}

const known = new Map();
function hasMsh(dir) {
  if (!known.has(dir)) known.set(dir, spawnSync("test", ["-e", join(dir, "msh")]).status === 0);
  return known.get(dir);
}

/** 일할 폴더 밖에 두는 것: 이 저장소의 플러그인 사본(정답이 있는 저장소의 주소를 에이전트에게 알리지 않게)과 node. */
export function layTools(place, repo) {
  mkdirSync(join(place.tools, "node"), { recursive: true });
  mkdirSync(place.state, { recursive: true });
  mkdirSync(place.temp, { recursive: true });
  cpSync(join(repo, "plugin"), join(place.tools, "plugin"), { recursive: true });
  // msh가 있는 폴더를 PATH에서 빼면 같은 폴더의 다른 것도 빠지므로, 쓰는 것은 여기 따로 잇는다.
  for (const [name, path] of Object.entries(place.programs)) writeFileSync(join(place.tools, "node", name), `#!/bin/sh\nexec '${path}' "$@"\n`, { mode: 0o755 });
}

/** Codex는 플러그인을 이번 한 번만 켤 수 없어, 사용자가 msh connect codex와 스킬을 둔 프로젝트처럼 일할 폴더에 둔다. */
export function setUp(place, dir, arm, agent) {
  if (!ARMS[arm].mshr || agent !== "codex") return;
  cpSync(join(place.tools, "plugin", "skills"), join(dir, ".agents", "skills"), { recursive: true });
  spawnSync("msh", ["connect", "codex"], { cwd: dir, env: envOf(place, arm), stdio: "ignore" });
}

/**
 * Codex의 workspace-write와 같은 울타리: 일할 폴더와 임시 폴더에만 쓰고 네트워크는 없다. 그 안의 명령은 묻지 않고 돈다.
 * autoAllowBashIfSandboxed만으로는 heredoc 뒤에 이은 명령이나 반복문이 거절되어, Bash를 통째로 허락한다(울타리는 그대로다).
 */
const sandbox = (place) => ({ enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, filesystem: { allowWrite: [place.state] } });

export const AGENTS = {
  claude: {
    /** 사용자 설정(플러그인, 스킬, CLAUDE.md, 훅)과 연결된 도구를 읽지 않는다. 그래서 방식의 차이가 mshr 하나다. */
    args: ({ arm, model, effort, place }) => [
      // 비용 상한(--max-budget-usd)은 쓰지 않는다: 남은 돈을 차례마다 모델에게 알려 일하는 방식이 달라진다.
      "-p", "--model", model, ...(effort ? ["--effort", effort] : []),
      "--setting-sources", "project", "--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true, sandbox: sandbox(place) }),
      ...(ARMS[arm].mshr ? ["--plugin-dir", join(place.tools, "plugin")] : []),
      "--permission-mode", "acceptEdits", "--allowedTools", "Bash", "--add-dir", place.temp,
      "--output-format", "stream-json", "--verbose",
    ],
  },
  codex: {
    // 믿는 프로젝트로 둔다: 아니면 msh connect codex가 둔 에이전트 정의(.codex/agents)를 읽지 않는다.
    args: ({ model, effort, dir }) => [
      "exec", "--json", "--ignore-user-config", "-c", `projects={${JSON.stringify(dir)}={trust_level="trusted"}}`, "-m", model, ...(effort ? ["-c", `model_reasoning_effort="${effort}"`] : []),
      "--sandbox", "workspace-write", "-c", "allow_login_shell=false", "--skip-git-repo-check", "-",
    ],
  },
};
