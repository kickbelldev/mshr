import { afterEach, expect, it } from "vitest";
import type { Seen } from "../../entities/agent/services.js";
import { speakIn } from "../../lib/words.js";
import { servicesFeature, type ServicesOutput } from "./index.js";

afterEach(() => speakIn("en"));

it("shows each installed agent's services once the page is open, and what the app reads", async () => {
  const claude: Seen[] = [{ id: "claude.ai Gmail", state: "connected" }, { id: "plugin:notion:notion", state: "login", why: "access denied" }, { id: "old", state: "failed" }];
  const seen = { claude: { asking: false, list: claude }, codex: { asking: true } };
  const looked: string[] = [], sent: ServicesOutput[] = [], watchers = new Set<() => void>();
  const services = { watchers, seen: (agent: "claude" | "codex") => seen[agent], look: async (agent: string) => void looked.push(agent) };
  const feature = servicesFeature({ backbone: { agents: { ready: async () => ["claude", "codex"] }, services }, sendNew: (output: ServicesOutput) => sent.push(output), forget: () => {} } as unknown as Parameters<typeof servicesFeature>[0]);
  for (const tell of watchers) tell();
  expect(sent).toEqual([]);
  feature.actions.services({});
  await expect.poll(() => sent.length).toBe(1);
  expect(looked).toEqual(["claude", "codex"]);
  // src/features/services/wire.rs의 테스트가 이 파일을 읽는다.
  await expect(JSON.stringify(sent[0], null, 1) + "\n").toMatchFileSnapshot("services.fixture.json");
  expect(sent[0]!.services.map(({ rows, note }) => [rows?.map((row) => [row.name, row.note]), note])).toEqual([
    [[["Gmail", ""], ["Notion", "Could not log in: access denied"], ["Old", "Could not connect"]], ""], [undefined, "Asking which services are connected…"],
  ]);
  feature.stop();
  expect(watchers.size).toBe(0);
});
