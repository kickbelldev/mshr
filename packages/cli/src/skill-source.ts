import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { findSkill, physical, sha256, SKILL_FILE, SKILL_NAME, skillDigest, skillDir, skillFiles, type SkillRecord } from "@mshr/core";
import { parse as parseYaml } from "yaml";
import { UsageError } from "./input.js";

/**
 * 스킬과 플러그인을 가져올 곳을 열어 무엇이 들어 있는지 읽는다. 여기서는 아무것도 저장하거나 실행하지 않는다.
 * 플러그인에서도 스킬만 꺼낸다. 훅, MCP 서버처럼 스스로 도는 것은 옮기지 않고, 있다는 것만 알린다.
 */

const FETCH_TIMEOUT_MS = 120_000;
const MAX_DEPTH = 8;
const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;

export interface FoundSkill {
  name: string;
  description: string;
  /** 가져온 곳 안의 폴더. 뿌리면 "". */
  path: string;
  digest: string;
  files: string[];
  bytes: number;
  /** 에이전트가 실행할 수 있는 파일. */
  scripts: string[];
  /** SKILL.md 전체. */
  text: string;
  /** 사용자가 알고 정해야 할 것. */
  notes: string[];
  /** 보관함에 같은 이름이 있으면 그것과, 바뀌는 파일. */
  replaces?: { source: string; commit?: string; same: boolean; changed: string[] };
}

export interface SourceContents {
  source: string;
  commit?: string;
  skills: FoundSkill[];
  /** 가져올 수 없는 스킬과 그 이유. */
  unusable: { path: string; reason: string }[];
  /** 플러그인에서 옮기지 않는 것. */
  leftOut: { plugin: string; parts: string[] }[];
}

type Place = { kind: "folder"; dir: string } | { kind: "git"; url: string; ref?: string; path: string; name: string };

/** 폴더는 ./, /, ~로 시작한다. 나머지는 GitHub의 owner/repo이거나 Git 주소다. */
export function parseSource(source: string): Place {
  if (/^(\.{0,2}\/|\.{1,2}$|~(\/|$))/.test(source)) return { kind: "folder", dir: resolve(source.replace(/^~/, homedir())) };
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(source);
  if (short) return { kind: "git", url: `https://github.com/${short[1]}/${short[2]}.git`, path: "", name: short[2]! };
  const page = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/#?]+)(?:\/([^#?]*))?)?\/?$/.exec(source);
  if (page) {
    const path = decodeURIComponent(page[4] ?? "").replace(/(^|\/)SKILL\.md$/, "").replace(/\/+$/, "");
    if (path.split("/").includes("..")) throw new UsageError(`not a folder in that repository: ${path}`);
    return { kind: "git", url: `https://github.com/${page[1]}/${page[2]}.git`, ...(page[3] ? { ref: decodeURIComponent(page[3]) } : {}), path, name: page[2]! };
  }
  if (/^https:\/\/[^/]*@/.test(source)) throw new UsageError("leave the user name and token out of the address (it is saved with the skill); Git uses your own sign-in");
  const git = /^((?:https|ssh):\/\/[^\s#]+|[\w.-]+@[\w.-]+:[^\s#]+)(?:#(\S+))?$/.exec(source);
  if (git) return { kind: "git", url: git[1]!, ...(git[2] ? { ref: git[2] } : {}), path: "", name: basename(git[1]!).replace(/\.git$/, "") };
  throw new UsageError(`cannot tell where to get skills from: ${source}. Use owner/repo, a GitHub or Git address (https or ssh), or a folder starting with ./, / or ~`);
}

/** 저장소의 한 커밋만 받는다. 저장소의 훅, 서브모듈, 다른 전송 방식은 쓰지 않는다. */
function fetchCommit({ url, ref }: { url: string; ref?: string }, dir: string): string {
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "protocol.ssh.allow=always", ...args], {
      cwd: dir, encoding: "utf8", timeout: FETCH_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1", GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
    });
    if (r.error || r.status !== 0) {
      const slow = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
      throw new Error(`could not get ${url}${ref ? ` (${ref})` : ""}: ${slow ? `no answer in ${FETCH_TIMEOUT_MS / 1000}s` : (r.error?.message ?? r.stderr.trim())}`);
    }
    return r.stdout.trim();
  };
  git("init", "-q", "--template=");
  git("fetch", "-q", "--depth=1", "--no-tags", "--no-recurse-submodules", "--end-of-options", url, ref ?? "HEAD");
  git("checkout", "-q", "--detach", "FETCH_HEAD");
  return git("rev-parse", "HEAD");
}

/** 가져올 곳을 열어 읽고, 다 쓰면 임시 폴더를 지운다. read가 받는 폴더 안에서 skills의 path를 찾는다. */
export function openSource<T>(source: string, read: (contents: SourceContents, root: string) => T): T {
  const place = parseSource(source);
  if (place.kind === "folder") {
    const root = physical(place.dir);
    try {
      if (!statSync(root).isDirectory()) throw new Error("not a folder");
    } catch {
      throw new UsageError(`no such folder: ${place.dir}`);
    }
    return read(contentsOf({ source: root, name: basename(root), ownFolder: true }, root), root);
  }
  const temp = mkdtempSync(join(physical(tmpdir()), "msh-skills-"));
  try {
    const commit = fetchCommit(place, temp);
    const root = physical(join(temp, place.path));
    if (root !== temp && !root.startsWith(temp + sep)) throw new UsageError(`${place.path} leads out of that repository`);
    try {
      if (!statSync(root).isDirectory()) throw new Error("not a folder");
    } catch {
      throw new UsageError(`${source} has no folder ${place.path}`);
    }
    return read(contentsOf({ source, commit, name: basename(place.path) || place.name, ownFolder: false }, root), root);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

interface Origin {
  source: string;
  commit?: string;
  /** 뿌리 폴더가 스킬일 때 쓸 이름. */
  name: string;
  /** 사용자의 폴더. 스킬 폴더를 링크로 모아 둔 곳(~/.claude/skills)이 많아 링크를 따라간다. */
  ownFolder: boolean;
}

function contentsOf(origin: Origin, root: string): SourceContents {
  const dirs: string[] = [];
  const plugins: string[] = [];
  const walk = (dir: string, depth: number) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (entries.some((e) => PLUGIN_FOLDERS.includes(e.name) && isFile(join(dir, e.name, "plugin.json")))) plugins.push(dir);
    // 스킬 안의 폴더는 그 스킬의 일부다.
    if (entries.some((e) => e.name === SKILL_FILE)) return void dirs.push(dir);
    if (depth === MAX_DEPTH) return;
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules") walk(path, depth + 1);
      else if (origin.ownFolder && entry.isSymbolicLink() && isFile(join(path, SKILL_FILE))) dirs.push(path);
    }
  };
  walk(root, 0);

  const at = (dir: string) => relative(root, dir).split(sep).join("/");
  const unusable: SourceContents["unusable"] = [];
  const byName = new Map<string, FoundSkill[]>();
  for (const dir of dirs) {
    try {
      const skill = readSkill(physical(dir), at(dir), at(dir) ? basename(dir) : origin.name);
      byName.set(skill.name, [...(byName.get(skill.name) ?? []), skill]);
    } catch (e) {
      unusable.push({ path: at(dir) || ".", reason: (e as Error).message });
    }
  }
  const skills: FoundSkill[] = [];
  for (const [name, same] of byName) {
    // 앱마다 같은 스킬의 사본을 두는 저장소가 많다. 내용이 같으면 하나로 본다.
    if (same.every((s) => s.digest === same[0]!.digest)) skills.push(same.reduce((a, b) => (b.path.length < a.path.length ? b : a)));
    else for (const s of same) unusable.push({ path: s.path || ".", reason: `another folder here has a different skill named ${name}; add the folder you want by its own address` });
  }
  const leftOut = plugins.flatMap((dir) => {
    const parts = partsOf(dir);
    return parts.length ? [{ plugin: at(dir) || origin.name, parts }] : [];
  });
  return { source: origin.source, ...(origin.commit ? { commit: origin.commit } : {}), skills: skills.sort((a, b) => (a.name < b.name ? -1 : 1)), unusable, leftOut };
}

const PLUGIN_FOLDERS = [".claude-plugin", ".codex-plugin", ".antigravity-plugin"];

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** 플러그인에 있지만 옮기지 않는 것의 이름. */
function partsOf(dir: string): string[] {
  const manifests = PLUGIN_FOLDERS.map((folder) => {
    try {
      return (JSON.parse(readFileSync(join(dir, folder, "plugin.json"), "utf8")) ?? {}) as Record<string, unknown>;
    } catch {
      return {};
    }
  });
  const entries = new Set(readdirSync(dir));
  const has = (field: string, ...files: string[]) => manifests.some((m) => m[field] !== undefined) || files.some((f) => entries.has(f));
  return [
    ...(has("hooks", "hooks") ? ["hooks"] : []),
    ...(has("mcpServers", ".mcp.json", "mcp_config.json") ? ["MCP servers"] : []),
    ...(has("agents", "agents") ? ["agents"] : []),
    ...(has("commands", "commands") ? ["commands"] : []),
    ...(has("lspServers", ".lsp.json") ? ["language servers"] : []),
  ];
}

/** SKILL.md 머리의 YAML. 설명에 콜론을 그대로 쓴 파일이 많아, YAML로 읽히지 않으면 한 줄씩 읽는다. */
export function frontmatter(text: string): Record<string, unknown> {
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (head === undefined) return {};
  try {
    const data = parseYaml(head) as unknown;
    if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // 아래에서 한 줄씩 읽는다.
  }
  return Object.fromEntries([...head.matchAll(/^([\w-]+):[ \t]*(.*)$/gm)].map((m) => [m[1]!, m[2]!.trim().replace(/^(["'])(.*)\1$/, "$2")]));
}

/** 화면에 보이지 않지만 에이전트는 읽는 글자 (방향 바꿈, 폭 없는 글자, 태그 글자). 이모지와 일부 언어가 쓰는 U+200C·U+200D는 뺀다. */
const HIDDEN = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u{E0000}-\u{E007F}]|(?<!^)\uFEFF/u;
const SCRIPT = /\.(sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|php|js|mjs|cjs|ts|mts|tsx|jsx|lua|go|rs|swift|applescript|scpt|jar|exe|so|dylib|dll|wasm)$/i;

function readSkill(dir: string, path: string, folder: string): FoundSkill {
  const files = skillFiles(dir);
  if (files.length > MAX_FILES) throw new Error(`it has ${files.length} files (the limit is ${MAX_FILES})`);
  const bytes = files.reduce((sum, file) => sum + lstatSync(join(dir, file)).size, 0);
  if (bytes > MAX_BYTES) throw new Error(`it is ${Math.ceil(bytes / 1024 / 1024)} MB (the limit is ${MAX_BYTES / 1024 / 1024} MB)`);
  const text = readFileSync(join(dir, SKILL_FILE), "utf8");
  const head = frontmatter(text);
  const name = [head.name, folder.toLowerCase()].find((n): n is string => typeof n === "string" && SKILL_NAME.test(n));
  if (!name) throw new Error("its name must be lower-case letters, digits, - and _");
  // 설명은 다른 작업의 프롬프트에 한 줄로 들어간다.
  const description = typeof head.description === "string" ? head.description.replace(/\s+/g, " ").trim().slice(0, 1024) : "";
  if (!description) throw new Error(`its ${SKILL_FILE} has no description, so an agent cannot tell when to use it`);
  const scripts = files.filter((file) => SCRIPT.test(file) || (lstatSync(join(dir, file)).mode & 0o111) !== 0);
  const hidden = files.filter((file) => (/\.(md|txt|ya?ml|json)$/i.test(file) || scripts.includes(file)) && HIDDEN.test(readFileSync(join(dir, file), "utf8")));
  const ignored = [
    ...(head["allowed-tools"] !== undefined ? ["the tools it asks to be allowed (allowed-tools)"] : []),
    ...(head.hooks !== undefined ? ["its hooks"] : []),
    ...(/(^|\s)!`[^`\n]+`/m.test(text) ? ["commands it wants run when it opens (!`...`)"] : []),
  ];
  const digest = skillDigest(dir);
  const replaces = replacing(name, dir, digest);
  return {
    name, description, path, digest, files, bytes, scripts, text,
    notes: [
      ...(hidden.length ? [`has characters that do not show on screen but an agent reads: ${hidden.join(", ")}`] : []),
      ...(ignored.length ? [`mshr leaves out ${ignored.join(", ")}`] : []),
    ],
    ...(replaces ? { replaces } : {}),
  };
}

function replacing(name: string, dir: string, digest: string): FoundSkill["replaces"] {
  const old: SkillRecord | undefined = findSkill(name);
  if (!old) return undefined;
  const from = { source: old.source, ...(old.commit ? { commit: old.commit } : {}) };
  if (old.digest === digest) return { ...from, same: true, changed: [] };
  const read = (base: string) => {
    try {
      return new Map(skillFiles(base).map((file) => [file, sha256(readFileSync(join(base, file)).toString("latin1"))]));
    } catch {
      return new Map<string, string>();
    }
  };
  const [before, after] = [read(skillDir(name)), read(dir)];
  const changed = [
    ...[...after].flatMap(([file, hash]) => (!before.has(file) ? [`${file} (new)`] : before.get(file) !== hash ? [file] : [])),
    ...[...before.keys()].filter((file) => !after.has(file)).map((file) => `${file} (gone)`),
  ];
  return { ...from, same: false, changed };
}
