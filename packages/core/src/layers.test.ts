import { expect, it } from "vitest";
import { layersOf } from "./layers.js";

const idsOf = (nodes: Parameters<typeof layersOf>[0]) => layersOf(nodes).map((layer) => layer.map((n) => n.id));

it("puts each node after the longest path to it, ignoring needs that are not there", () => {
  expect(idsOf([
    { id: "end", needs: ["root", "mid", "missing"] },
    { id: "mid", needs: ["root"] },
    { id: "root", needs: ["root", "missing"] },
    { id: "alone", needs: [] },
  ])).toEqual([["root", "alone"], ["mid"], ["end"]]);
});

it("places work near the tasks that use it instead of leaving a long line behind", () => {
  // 준비(setup)는 맨 끝에서만 쓰고, 실험(try)과 그 검토(review)의 결과는 모두 세 층 아래에서 쓴다.
  const nodes = [
    { id: "start", needs: [] }, { id: "setup", needs: [] },
    { id: "try", needs: ["start"] }, { id: "review", needs: ["try"] },
    { id: "clone", needs: ["start"] }, { id: "install", needs: ["clone"] },
    { id: "test", needs: ["install", "try"] }, { id: "build", needs: ["install", "try"] }, { id: "lint", needs: ["install", "try"] },
    { id: "end", needs: ["test", "build", "lint", "review", "setup"] },
  ];
  expect(idsOf(nodes)).toEqual([["start"], ["clone"], ["try", "install"], ["setup", "review", "test", "build", "lint"], ["end"]]);
});

it("keeps dependencies in earlier layers without adding layers", () => {
  const branches = [
    { id: "audit", needs: [] }, { id: "cards", needs: [] }, { id: "tests", needs: [] },
    { id: "deps", needs: [] }, { id: "verify", needs: ["deps", "tests", "views", "links", "find", "projects"] },
    { id: "probe", needs: [] }, { id: "screen", needs: ["ui"] }, { id: "review", needs: ["ui", "audit", "probe"] },
    { id: "views", needs: ["cards"] }, { id: "links", needs: ["cards"] },
    { id: "find", needs: ["cards"] }, { id: "projects", needs: [] }, { id: "large", needs: ["ui"] },
    { id: "ui", needs: ["links", "projects", "views", "find", "deps", "tests"] },
    { id: "activate", needs: ["review", "screen", "large", "verify"] },
  ];
  const layers = idsOf(branches);
  const layerOf = new Map(layers.flatMap((ids, i) => ids.map((id) => [id, i])));
  for (const n of branches) for (const dep of n.needs) expect(layerOf.get(dep), `${dep} → ${n.id}`).toBeLessThan(layerOf.get(n.id)!);
  expect(layers.map((ids) => ids.length > 0)).toEqual([true, true, true, true, true]);
});
