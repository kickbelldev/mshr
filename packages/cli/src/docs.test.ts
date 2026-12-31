// 처음 쓰는 사람이 따라 하는 문서와 예시가 지금 msh로 그대로 되는지 본다.
import { parse as parseYaml } from "yaml";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");
/** 영어(`X.md`)와 한국어(`X.ko.md`)가 같은 내용인 문서. */
const TRANSLATED = ["README", "docs/graph-file", "docs/plugins", "examples/README"];
const DOCS = [...TRANSLATED.flatMap((name) => [`${name}.md`, `${name}.ko.md`]), "docs/README.md", "docs/README.ko.md", "docs/how-it-works.md", "docs/releasing.md", "packages/cli/README.md"];

const env: NodeJS.ProcessEnv = { ...process.env };
for (const name of ["MSHR_ROOT", "MSHR_GRAPH", "NODE_TEST_CONTEXT"]) delete env[name];
const node = (cwd: string, args: string[], input?: string) => spawnSync(process.execPath, args, { cwd, env, input, encoding: "utf8" });

function inTemp(work: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "mshr-docs-"));
  try {
    work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 엄격한 검사를 경고와 힌트 없이 통과해야 한다. */
function expectCleanPlan(yaml: string): void {
  inTemp((dir) => {
    const r = node(dir, [join(root, "packages/cli/dist/index.js"), "-C", dir, "plan", "-", "--strict"], yaml);
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatch(/^planned \d+ nodes[^\n]*\n$/);
    expect(r.status).toBe(0);
  });
}

const examples = readdirSync(join(root, "examples"), { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".yaml"));
const graphs = DOCS.flatMap((path) => [...read(path).matchAll(/```yaml\n([\s\S]*?)```/g)]
  .map((match) => match[1]!)
  .filter((yaml) => parseYaml(yaml)?.version === 1)
  .map((yaml, i) => ({ name: `${path} #${i + 1}`, yaml })));

describe("docs for newcomers", () => {
  it.each(examples)("examples/%s passes a strict plan", (path) => expectCleanPlan(read(`examples/${path}`)));
  it("this repository's own mshr.yaml passes a strict plan", () => expectCleanPlan(read("mshr.yaml")));

  it("finds the graphs shown in the docs", () => expect(graphs.length).toBeGreaterThanOrEqual(3));
  it.each(graphs)("$name passes a strict plan", ({ yaml }) => expectCleanPlan(yaml));

  it.each(DOCS)("%s links to files that exist", (path) => {
    const links = [...read(path).matchAll(/\]\(([^)#\s]+)[^)]*\)|(?:src|srcset)="([^"]+)"/g)]
      .map((match) => (match[1] ?? match[2])!)
      .filter((link) => !/^[a-z]+:/.test(link));
    expect(links.filter((link) => !existsSync(join(root, dirname(path), link)))).toEqual([]);
  });

  // 한쪽에만 항목을 더하거나 빼면 걸린다. 표는 첫 칸의 코드(필드 이름, 파일, 명령)가 같아야 한다.
  it.each(TRANSLATED)("%s.md and its Korean version have the same outline", (name) => {
    const outline = (path: string) => read(path).split("\n").flatMap((line) => {
      const row = /^\| (`[^|]*`) \|/.exec(line);
      return row ? [row[1]!] : /^(#+ |```\w*|- |\d\. |\|)/.exec(line)?.[1] ?? [];
    });
    expect(outline(`${name}.ko.md`)).toEqual(outline(`${name}.md`));
  });

  it.each([
    ["README.md", "quickstart", /change `(item\.price)` to `([^`]+)`/],
    ["README.ko.md", "quickstart-ko", /`(item\.price)`를 `([^`]+)`로 고치고/],
  ])("%s fixes the bug in examples/%s", (readme, example, pattern) => {
    const edit = pattern.exec(read(readme))!;
    inTemp((dir) => {
      cpSync(join(root, "examples", example), dir, { recursive: true });
      expect(node(dir, ["--test"]).status).toBe(1);
      const file = join(dir, "src/cart.mjs");
      writeFileSync(file, readFileSync(file, "utf8").replace(edit[1]!, edit[2]!));
      expect(node(dir, ["--test"]).status).toBe(0);
    });
  });
});
