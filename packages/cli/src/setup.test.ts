import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitBudgetMs } from "./argv.js";
import { setup as runSetup } from "./setup.js";
import { tempDir } from "./testdir.js";

const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let dir: string;
let bin: string;

beforeEach(() => {
  dir = tempDir("mshr-setup-");
  bin = join(dir, "bin");
  mkdirSync(bin);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** 앱의 명령 흉내. replies: 인자 → 답 (문자열은 표준 출력, { fail }은 표준 오류와 종료 코드 1). 부른 인자는 순서대로 적는다. */
type Reply = string | { fail: string };
function app(command: string, replies: Record<string, unknown>, file = join(bin, command)): void {
  mkdirSync(dirname(file), { recursive: true });
  const table: Record<string, Reply> = Object.fromEntries(
    Object.entries(replies).map(([k, v]) => [k, typeof v === "string" || (v && typeof v === "object" && "fail" in v) ? (v as Reply) : JSON.stringify(v)]),
  );
  writeFileSync(file, `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2).join(" ");
const log = ${JSON.stringify(join(dir, `${command}.log`))};
// "after:" 답은 바꾸는 명령(--json이 없는 명령)을 부른 뒤부터 쓴다.
const changed = existsSync(log) && readFileSync(log, "utf8").split("\\n").some((l) => l && !l.endsWith("--json"));
appendFileSync(log, args + "\\n");
const table = ${JSON.stringify(table)};
const reply = (changed ? table["after:" + args] : undefined) ?? table[args] ?? "";
if (typeof reply === "object") { console.error(reply.fail); process.exit(1); }
process.stdout.write(reply);
`);
  chmodSync(file, 0o755);
}
/** 앱을 바꾸는 명령만. */
const changes = (command: string) => {
  const log = join(dir, `${command}.log`);
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((l) => l && !l.endsWith("--json")) : [];
};
/** 이 컴퓨터에 진짜로 깔린 앱은 찾지 않는다: PATH, 홈, 앱 폴더를 모두 임시 폴더로 준다. */
function setup(...args: string[]) {
  const progress: string[] = [];
  let stdout = "";
  let results: unknown;
  const status = runSetup(
    args.filter((a) => !a.startsWith("--")),
    { dryRun: args.includes("--dry-run"), progress: (line) => progress.push(line) },
    (text, data) => {
      stdout = `${text}\n`;
      ({ results } = data as { results: unknown });
    },
    { path: bin, home: dir, root: dir },
  );
  return { status, stdout, results, progress };
}

const claudeRow = (over = {}) => ({ id: "mshr@mshr", version: "0.2.0", scope: "user", enabled: true, ...over });
const GITHUB = { name: "mshr", source: "github", repo: "kickbelldev/mshr" };
const codexRow = (over = {}) => ({ pluginId: "mshr@mshr", version: "0.2.0", enabled: true, marketplaceSource: { sourceType: "git", source: "https://github.com/kickbelldev/mshr.git" }, ...over });
const codexMarket = (marketplaceSource: object) => ({ marketplaces: [{ name: "mshr", marketplaceSource }] });

const freshClaude = () => app("claude", {
  "plugin list --json": [], "after:plugin list --json": [claudeRow()],
  "plugin marketplace list --json": [], "after:plugin marketplace list --json": [GITHUB],
});
const freshCodex = () => app("codex", {
  "plugin list --json": { installed: [] }, "after:plugin list --json": { installed: [codexRow()] },
  "plugin marketplace list --json": { marketplaces: [] },
});

describe("msh setup", () => {
  it("installs the plugin into every app it finds and skips the others", () => {
    freshClaude();
    freshCodex();
    const r = setup();
    expect(r.status).toBe(0);
    expect(changes("claude")).toEqual(["plugin marketplace add kickbelldev/mshr", "plugin install mshr@mshr --scope user"]);
    expect(changes("codex")).toEqual(["plugin marketplace add kickbelldev/mshr", "plugin add mshr@mshr"]);
    expect(r.stdout).toContain("Claude Code: installed mshr 0.2.0\nCodex / ChatGPT desktop: installed mshr 0.2.0\nAntigravity: skipped, no agy command found");
    expect(r.stdout).toContain("open a new conversation");
    expect(r.progress).toEqual([...changes("claude").map((c) => `$ claude ${c}`), ...changes("codex").map((c) => `$ codex ${c}`)]);
  });

  it("finds a command that came with the app when it is not on PATH", () => {
    app("codex", { "plugin list --json": { installed: [codexRow({ enabled: false })] } }, join(dir, "Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"));
    app("agy", { "plugin list --json": [{ name: "mshr", enabled: false }] }, join(dir, ".local/bin/agy"));
    expect(setup("codex", "antigravity").results).toMatchObject([{ client: "codex", state: "off" }, { client: "antigravity", state: "off" }]);
  });

  it("updates an installed plugin from the source it already uses", () => {
    app("claude", {
      "plugin list --json": [claudeRow({ version: "0.1.0" })], "after:plugin list --json": [claudeRow()],
      "plugin marketplace list --json": [{ name: "mshr", source: "directory", path: "/src/mshr" }],
    });
    app("codex", {
      "plugin list --json": { installed: [codexRow({ marketplaceSource: { sourceType: "local", source: "/src/mshr" } })] },
      "plugin marketplace list --json": codexMarket({ sourceType: "local", source: "/src/mshr" }),
    });
    const r = setup();
    expect(changes("claude")).toEqual(["plugin marketplace update mshr", "plugin update mshr@mshr --scope user"]);
    expect(changes("codex")).toEqual(["plugin add mshr@mshr"]);
    expect(r.stdout).toContain("Claude Code: updated mshr to 0.2.0 (from /src/mshr)");
    expect(r.stdout).toContain("Codex / ChatGPT desktop: mshr 0.2.0 (from /src/mshr) is already up to date");
  });

  it("installs and updates Antigravity from the plugin folder on GitHub", () => {
    app("agy", { "plugin list --json": [{ name: "mshr", enabled: true, version: "0.1.0" }], "after:plugin list --json": [{ name: "mshr", enabled: true, version: "0.2.0" }] });
    expect(setup("antigravity").stdout).toContain("Antigravity: updated mshr to 0.2.0\n");
    expect(changes("agy")).toEqual(["plugin install https://github.com/kickbelldev/mshr/tree/main/plugin-antigravity"]);
  });

  it("refreshes a Git marketplace in Codex before installing", () => {
    app("codex", {
      "plugin list --json": { installed: [codexRow()] },
      "plugin marketplace list --json": codexMarket({ sourceType: "git", source: "https://github.com/kickbelldev/mshr.git" }),
    });
    setup("codex");
    expect(changes("codex")).toEqual(["plugin marketplace upgrade mshr", "plugin add mshr@mshr"]);
  });

  it("leaves a plugin the user turned off alone", () => {
    app("claude", { "plugin list --json": [claudeRow({ enabled: false })], "plugin marketplace list --json": [GITHUB] });
    const r = setup("claude-code");
    expect(r.status).toBe(0);
    expect(changes("claude")).toEqual([]);
    expect(r.stdout).toContain("turned off, so it was left alone. To turn it on: claude plugin enable mshr@mshr");
  });

  it("ignores a project-only install in Claude Code", () => {
    app("claude", {
      "plugin list --json": [claudeRow({ scope: "project" })], "after:plugin list --json": [claudeRow({ scope: "project" }), claudeRow()],
      "plugin marketplace list --json": [GITHUB],
    });
    setup("claude-code");
    expect(changes("claude")).toEqual(["plugin marketplace update mshr", "plugin install mshr@mshr --scope user"]);
  });

  it("goes on to the next app when one fails, and reports it", () => {
    app("claude", { "plugin list --json": [], "plugin marketplace list --json": [], "plugin marketplace add kickbelldev/mshr": { fail: "no network" } });
    freshCodex();
    const r = setup();
    expect(r.status).toBe(1);
    expect(r.results).toMatchObject([
      { client: "claude-code", state: "failed", reason: "claude plugin marketplace add kickbelldev/mshr: no network" },
      { client: "codex", state: "installed", version: "0.2.0" },
      { client: "antigravity", state: "not-found" },
    ]);
  });

  it("does not call it installed until the app lists it, and changes nothing when the list is unreadable", () => {
    app("claude", { "plugin list --json": [], "plugin marketplace list --json": [] });
    app("codex", { "plugin list --json": "PLUGIN STATUS\n" });
    const r = setup();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("Claude Code accepted the commands but does not list the plugin");
    expect(r.stdout).toContain("did not print JSON; update Codex / ChatGPT desktop");
    expect(changes("codex")).toEqual([]);
  });

  it("shows the commands without running them with --dry-run", () => {
    freshClaude();
    const r = setup("--dry-run");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Claude Code: would run\n  claude plugin marketplace add kickbelldev/mshr\n  claude plugin install mshr@mshr --scope user\n");
    expect(changes("claude")).toEqual([]);
  });

  it("fails when a named app is missing, has no plugin, or nothing is installed", () => {
    expect(setup("codex")).toMatchObject({ status: 1, results: [{ client: "codex", state: "not-found" }] });
    // 이름이 틀리면 앱을 찾기 전에 멈추므로 진짜 msh로 본다.
    const msh = (...args: string[]) => spawnSync(process.execPath, [CLI, "setup", ...args], { cwd: dir, encoding: "utf8" });
    expect(msh("t3code")).toMatchObject({ status: 2, stderr: expect.stringContaining("t3code has no plugin to install") });
    expect(msh("cursor", "--dry-run")).toMatchObject({ status: 2, stderr: expect.stringContaining("unknown client: cursor") });
    const none = setup();
    expect(none.status).toBe(1);
    expect(none.stdout).toContain("msh skill >> AGENTS.md");
  });

  it("gives the MCP server time for downloads", () => expect(waitBudgetMs(["setup"])).toBeGreaterThan(180_000));
});
