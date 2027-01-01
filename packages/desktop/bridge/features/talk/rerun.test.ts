import type { MapData, MapNode } from "@mshr/core";
import { expect, it } from "vitest";
import { rowsOf } from "../map/scene.js";
import { weighed } from "./rerun.js";

const rows = (ids: string[]) => ids.map((id) => ({ id, title: id.toUpperCase() }));
const nothing = { asks: [], again: [], maybe: [], kept: [] };

it("asks nothing when only the picked tasks change", () => {
  expect(weighed(["a"], { ...nothing, kept: ["b"] }, rows)).toBeUndefined();
});

it("says first what the user has to answer again, and counts what does not fit", () => {
  const many = ["c", "d", "e", "f", "g", "h", "i"];
  expect(weighed(["a"], { asks: ["b"], again: [], maybe: many, kept: ["x", "y"] }, rows)).toEqual({
    ids: ["a"], title: "Run “A” again?", kept: "Results kept as they are: 2",
    groups: [{ label: "Asks for your approval again", rows: rows(["b"]) }, { label: "Runs again if a result before it changes", rows: rows(many.slice(0, 5)), more: "and 2 more" }],
  });
  expect(weighed(["a", "b"], { ...nothing, again: ["c"] }, rows)).toMatchObject({ title: "Run 2 tasks again?" });
});

it("writes what the app reads", async () => {
  // src/features/talk/wire.rs의 테스트가 이 파일을 읽는다.
  const node = (id: string, kind: MapNode["kind"], title?: string) => ({ id, kind, title, text: id, needs: [], origin: 0, phase: "done", status: "succeeded", segments: [] }) as unknown as MapNode;
  const data = { duration: 9, nodes: [node("rules", "agent", "규칙 정하기"), node("ok", "approval", "규칙 승인"), node("test", "run")] } as unknown as MapData;
  const ask = weighed(["rules"], { asks: ["ok"], again: [], maybe: ["test", "1", "2", "3", "4", "5"], kept: ["docs"] }, (ids) => rowsOf(data, ids));
  await expect(JSON.stringify({ weighed: ask }, null, 1) + "\n").toMatchFileSnapshot("weighed.fixture.json");
});
