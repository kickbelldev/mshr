import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const here = (url) => fileURLToPath(new URL(".", url));

/** 폴더의 파일들 → { 앞말 + 이름: 내용 } */
export const textFiles = (dir, prefix = "") => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort()
  .map((path) => [prefix + path.slice(dir.length).replace(/^\//, ""), readFileSync(path, "utf8")]));

export function put(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

export const read = (dir, name) => { try { return readFileSync(join(dir, name), "utf8"); } catch { return undefined; } };
export const readJson = (dir, name) => { try { return JSON.parse(read(dir, name)); } catch { return undefined; } };

export const check = (name, ok, why = "") => ({ name, ok: !!ok, ...(ok || !why ? {} : { why: String(why).slice(0, 300) }) });

/** 글의 몇 군데를 바꾼다. 바꿀 곳이 꼭 하나씩 있어야 한다. */
export const swap = (text, pairs) => pairs.reduce((t, [a, b]) => {
  if (t.split(a).length !== 2) throw new Error(`not there once: ${a}`);
  return t.replace(a, () => b);
}, text);

const CHECK_MS = 20_000;
/**
 * 에이전트가 만든 모듈을 숨겨 둔 검사로 본다. 모듈마다 따로 띄운다: 끝나지 않는 코드가 다른 모듈의 점수까지 없애지 않게.
 * modules: 검사 묶음 이름 → 그 묶음이 보는 파일.
 */
export async function moduleChecks(dir, checksPath, modules) {
  const all = await import(checksPath);
  const groups = await Promise.all(Object.entries(modules).map(async ([group, file]) => {
    const names = Object.keys(all[group]);
    const seen = new Map();
    if (existsSync(join(dir, file))) for (const c of await inChild([checksPath, group, join(dir, file)])) seen.set(c.name, c);
    return names.map((name) => check(`${group}: ${name}`, seen.get(name)?.ok, seen.get(name)?.why ?? (existsSync(join(dir, file)) ? "did not finish" : `${file} is missing`)));
  }));
  return groups.flat();
}

function inChild(args) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(here(import.meta.url), "check-module.mjs"), ...args], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), CHECK_MS);
    child.on("close", () => {
      clearTimeout(timer);
      done(out.split("\n").filter((l) => l.startsWith("@check ")).map((l) => JSON.parse(l.slice(7))));
    });
  });
}
