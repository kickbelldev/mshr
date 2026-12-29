import { expect, it } from "vitest";
import { layersOf } from "./layers.js";

it("puts each node after the longest path to it, ignoring needs that are not there", () => {
  const ids = layersOf([
    { id: "end", needs: ["root", "mid", "missing"] },
    { id: "mid", needs: ["root"] },
    { id: "root", needs: ["root", "missing"] },
    { id: "alone", needs: [] },
  ]).map((layer) => layer.map((n) => n.id));
  expect(ids).toEqual([["root", "alone"], ["mid"], ["end"]]);
});
