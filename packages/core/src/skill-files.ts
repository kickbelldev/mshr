import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { sha256, sha256File } from "./file-chunks.js";

/** 스킬 폴더 하나를 읽는 일: 파일 목록, 내용의 해시, SKILL.md의 머리. 어디에 있는 스킬인지는 위층이 안다 (upper.ts). */

export const SKILL_FILE = "SKILL.md";
/** 스킬 폴더의 이름. 이미 깔려 있는 것은 대문자도 있다. */
export const SKILL_NAME = /^[A-Za-z0-9][\w.-]{0,63}$/;
/** 새로 만드는 스킬의 이름. 스킬 규격(agentskills.io)이 받는 글자만 쓴다. */
export const NEW_SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** 노드의 skills에 적는 이름. 플러그인의 스킬은 <플러그인>:<스킬>. */
export const SKILL_REF = /^(?:[A-Za-z0-9][\w.-]{0,63}:)?[A-Za-z0-9][\w.-]{0,63}$/;

const MAX_FILES = 2000;
const MAX_BYTES = 50 * 1024 * 1024;
/** 스킬의 내용이 아닌 것. Finder가 폴더를 여는 것만으로 내용이 바뀐 것처럼 보이지 않게 한다. */
const NOT_CONTENT = new Set([".git", ".DS_Store"]);

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
export const isSkill = (dir: string): boolean => isFile(join(dir, SKILL_FILE));

/** 스킬 폴더의 파일 (폴더 기준 경로, / 구분, 정렬됨). 링크나 특수 파일은 폴더 밖을 가리킬 수 있어 받지 않는다. */
export function skillFiles(dir: string): string[] {
  const files: string[] = [];
  let bytes = 0;
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (NOT_CONTENT.has(entry.name)) continue;
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        files.push(relative(dir, path).split(sep).join("/"));
        bytes += lstatSync(path).size;
        if (files.length > MAX_FILES || bytes > MAX_BYTES) throw new Error(`it is too large (the limit is ${MAX_FILES} files and ${MAX_BYTES / 1024 / 1024} MB)`);
      } else throw new Error(`${relative(dir, path)} is a link or a special file; a skill may hold only regular files`);
    }
  };
  walk(dir);
  return files.sort();
}

const executable = (path: string) => (lstatSync(path).mode & 0o111) !== 0;

/** 파일의 경로, 내용, 실행 권한으로 만든 해시. */
export function skillDigest(dir: string): string {
  return sha256(JSON.stringify(skillFiles(dir).map((file) => [file, executable(join(dir, file)), sha256File(join(dir, file))])));
}

/** 읽을 수 없는 스킬이면 undefined. */
export function digestOf(dir: string): string | undefined {
  try {
    return skillDigest(dir);
  } catch {
    return undefined;
  }
}

/** 내용이 digest인 스킬 폴더의 사본을 to에 놓는다. 다 복사한 뒤 이름을 바꾸므로 반만 복사된 폴더가 보이지 않는다. */
export function copySkill(from: string, to: string, digest: string): void {
  const temp = join(dirname(to), `.${randomUUID()}`);
  try {
    mkdirSync(temp, { recursive: true });
    for (const file of skillFiles(from)) {
      const target = join(temp, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(from, file), target);
      chmodSync(target, executable(join(from, file)) ? 0o755 : 0o644);
    }
    if (skillDigest(temp) !== digest) throw new Error("its files changed while they were copied");
    rmSync(to, { recursive: true, force: true });
    renameSync(temp, to);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const HEAD = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
/** 머리를 뺀 안내. */
export const bodyOf = (text: string): string => text.replace(HEAD, "").trim();

/** SKILL.md 머리의 YAML. 설명에 콜론을 그대로 쓴 파일이 많아, YAML로 읽히지 않으면 한 줄씩 읽는다. */
export function frontmatter(text: string): Record<string, unknown> {
  const head = HEAD.exec(text)?.[1];
  if (head === undefined) return {};
  try {
    const data = parseYaml(head) as unknown;
    if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // 아래에서 한 줄씩 읽는다.
  }
  return Object.fromEntries([...head.matchAll(/^([\w-]+):[ \t]*(.*)$/gm)].map((m) => [m[1]!, m[2]!.trim().replace(/^(["'])(.*)\1$/, "$2")]));
}

/** 언제 쓰는 스킬인가. 다른 작업의 프롬프트에 한 줄로 들어가므로 줄을 펴고 길이를 줄인다. */
export function aboutOf(text: string): string {
  const { description } = frontmatter(text);
  return typeof description === "string" ? description.replace(/\s+/g, " ").trim().slice(0, 1024) : "";
}

/** 언제 쓰는지와 안내만 바꾼 글. 머리의 다른 값(허락한 도구 등)과 주석은 그대로 둔다. */
export function rewriteSkill(text: string, { description, body }: { description: string; body: string }): string {
  let head = HEAD.exec(text)?.[1] ?? "";
  if (aboutOf(text) !== description) {
    // JSON 글자열은 YAML에서도 같은 글로 읽힌다. 여러 줄로 적은 설명은 들여 쓴 줄까지가 값이다.
    const line = `description: ${JSON.stringify(description)}`;
    const old = /^description:.*(?:\r?\n(?:[ \t]+.*|(?=\r?\n[ \t])))*$/m;
    head = old.test(head) ? head.replace(old, () => line) : [head, line].filter(Boolean).join("\n");
  }
  return `---\n${head}\n---\n\n${body.trim()}\n`;
}

export function skillText(dir: string): string {
  try {
    return readFileSync(join(dir, SKILL_FILE), "utf8");
  } catch {
    return "";
  }
}

/** 화면에 보이지 않지만 에이전트는 읽는 글자 (방향 바꿈, 폭 없는 글자, 태그 글자). 이모지와 일부 언어가 쓰는 U+200C·U+200D는 뺀다. */
const HIDDEN = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u{E0000}-\u{E007F}]|(?<!^)\uFEFF/u;
const SCRIPT = /\.(sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|php|js|mjs|cjs|ts|mts|tsx|jsx|lua|go|rs|swift|applescript|scpt|jar|exe|so|dylib|dll|wasm)$/i;

/** 저장하기 전에 사용자가 볼 것. */
export interface SkillContents {
  digest: string;
  files: string[];
  /** 에이전트가 실행할 수 있는 파일. */
  scripts: string[];
  /** SKILL.md 전체. */
  text: string;
  /** 보이지 않는 글자가 든 파일. */
  hidden: string[];
}

export function skillContents(dir: string): SkillContents {
  const files = skillFiles(dir);
  const scripts = files.filter((file) => SCRIPT.test(file) || executable(join(dir, file)));
  return {
    digest: skillDigest(dir), files, scripts, text: skillText(dir),
    hidden: files.filter((file) => (/\.(md|txt|ya?ml|json)$/i.test(file) || scripts.includes(file)) && HIDDEN.test(readFileSync(join(dir, file), "utf8"))),
  };
}
