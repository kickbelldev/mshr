import { buildMapData, claimForClient, completeAgent, runWorker, sendMessage, Store } from "@mshr/core";
import { MAP_IMAGE_TOOL, renderMapHtml } from "@mshr/ui";
import { rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { embedImages, IMAGE_LIMIT } from "./map-image.js";
import { createInProcessMapReader, mcpHandler } from "./mcp.js";
import { tempDir } from "./testdir.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const url = `data:image/png;base64,${PNG.toString("base64")}`;
let root: string;
let store: Store;
const map = () => buildMapData(store.events())!;
beforeEach(async () => {
  root = tempDir("mshr-image-");
  store = Store.init(root);
  store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "A" } } } });
  await runWorker(store);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("reads only the images that the map's text refers to", async () => {
  const outside = join(tempDir("mshr-shots-"), "b.png");
  const shot = pathToFileURL(outside).href;
  for (const path of [join(root, "a.png"), join(root, "other.png"), join(root, "화면.png"), outside]) writeFileSync(path, PNG);
  writeFileSync(join(root, "secret.png"), "TOKEN=1");
  writeFileSync(join(root, "big.png"), PNG);
  truncateSync(join(root, "big.png"), IMAGE_LIMIT + 1);
  writeFileSync(join(root, "d.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  const readable = ["a.png", outside, shot, encodeURI("화면.png"), "d.svg"];
  const refused = ["secret.png", "big.png", "gone.png", ".", "%zz.png"];
  const [task] = claimForClient(store, "codex");
  sendMessage(store, "user", "Which?", { token: task!.claim, question: true, context: [...readable, ...refused].map((p) => `![x](${p})`).join("\n") });

  const handle = mcpHandler({ version: "0", readMap: createInProcessMapReader(), run: async () => { throw new Error("unused"); } });
  const read = async (args: object) => ((await handle({ id: 1, method: "tools/call", params: { name: MAP_IMAGE_TOOL, arguments: args } })) as any).result.structuredContent.image;
  const at = { cwd: root, graph: "" };
  for (const src of readable) expect(await read({ ...at, src }), src).toMatch(/^data:image\//);
  expect(await read({ ...at, src: "a.png" })).toBe(url);
  for (const src of [...refused, "other.png"]) expect(await read({ ...at, src }), src).toBeUndefined();
  expect(await read({ graph: "", src: "a.png" })).toBeUndefined();

  const images = embedImages(root, map());
  expect(Object.keys(images)).toEqual(readable);
  expect(renderMapHtml(map(), images)).toContain(url);
  rmSync(join(outside, ".."), { recursive: true });
});

it("keeps a formatted summary whole", () => {
  const summary = ["| a | b |", "|---|---|", ...Array.from({ length: 12 }, (_, i) => `| ${i} | x |`)].join("\n");
  const [task] = claimForClient(store, "codex");
  completeAgent(store, "a", { claim: task!.claim!, summary });
  expect(map().nodes[0]!.summary).toBe(summary);
});
