import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * 모듈의 의존 방향을 지킨다. 두 모듈이 서로 부르면 한 가지 책임이 둘로 갈라졌거나 둘이 한 모듈에 섞였다는 뜻이다.
 * 실패하면 예외를 더하지 말고, 양쪽이 함께 쓰는 것을 맡을 모듈로 옮긴다. 타입만 가져오는 것은 실행할 때 사라지므로 보지 않는다.
 */
const packages = fileURLToPath(new URL("../../", import.meta.url));

/** 문장 하나가 실행할 때도 남는가. */
const isValue = (type: string | undefined, names = "") => !type && (!names.startsWith("{") || names.replace(/[{}]/g, "").split(",").some((name) => name.trim() && !name.trim().startsWith("type ")));

/** 폴더 안의 파일마다 실행할 때 불러오는 것: 같은 폴더의 파일이나 패키지의 이름. */
function importsIn(folder: string): Map<string, string[]> {
  const root = join(packages, folder);
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !/\.test\.|\.d\.ts$/.test(file));
  return new Map(files.map((file) => {
    const found = readFileSync(join(root, file), "utf8").matchAll(/^(?:import|export)\s+(?:(type)\s+)?(?:((?:\w+\s*,\s*)?(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+))\s+from\s+)?"([^"]+)"/gm);
    return [file.replace(/\.tsx?$/, ""), [...found].flatMap(([, type, names, target]) =>
      isValue(type, names) ? [target!.startsWith(".") ? normalize(join(dirname(file), target!)).replace(/\.js$/, "") : target!] : [])];
  }));
}

/** 서로 물린 모듈의 고리 하나. 없으면 undefined. */
function cycleIn(graph: Map<string, string[]>): string[] | undefined {
  const done = new Set<string>();
  const visit = (at: string, path: string[]): string[] | undefined => {
    if (path.includes(at)) return [...path.slice(path.indexOf(at)), at];
    if (done.has(at)) return undefined;
    for (const next of graph.get(at) ?? []) {
      const cycle = visit(next, [...path, at]);
      if (cycle) return cycle;
    }
    done.add(at);
    return undefined;
  };
  for (const at of graph.keys()) {
    const cycle = visit(at, []);
    if (cycle) return cycle;
  }
  return undefined;
}

it.each(["core/src", "project/src", "settings/src", "desktop/bridge"])("has no modules that import each other in %s", (folder) => {
  expect(cycleIn(importsIn(folder))?.join(" -> ")).toBeUndefined();
});

it("keeps the graph core unaware of projects, and the project and settings layers unaware of each other and the app", () => {
  const packagesOf = (folder: string) => [...new Set([...importsIn(folder).values()].flat().filter((name) => name.startsWith("@mshr/") || name.startsWith("../..")))].map((name) => basename(name));
  expect(packagesOf("core/src")).toEqual([]);
  expect(packagesOf("project/src")).toEqual(["core"]);
  expect(packagesOf("settings/src")).toEqual(["core"]);
});

it("finds a cycle through several modules, and none in a diamond", () => {
  expect(cycleIn(new Map([["a", ["b"]], ["b", ["c"]], ["c", ["b"]]]))).toEqual(["b", "c", "b"]);
  expect(cycleIn(new Map([["a", ["b", "c"]], ["b", ["d"]], ["c", ["d"]], ["d", []]]))).toBeUndefined();
});
