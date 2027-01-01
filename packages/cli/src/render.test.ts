import { deriveState, type Event, type GraphSpec } from "@mshr/core";
import { expect, it } from "vitest";
import { renderApproval, renderStatus } from "./render.js";

it("names the check that holds an approval when the step right before it is done", () => {
  const graph: GraphSpec = { version: 1, nodes: { test: { run: "true", inputs: ["code"] }, look: { agent: "review", needs: ["test"] }, ok: { approve: "Ship it?", needs: ["look"] } } };
  const events: Event[] = [
    { type: "plan", graph },
    { type: "start", id: "test", key: "1" }, { type: "finish", id: "test", status: "succeeded", key: "1", outputHash: "o", summary: "ok" },
    { type: "ready", id: "look", key: "2" }, { type: "claim", id: "look", token: "t", workspace: null }, { type: "finish", id: "look", status: "succeeded", key: "2", outputHash: "o", summary: "ok", claim: "t" },
    { type: "reset", ids: ["test"], before: "ok" },
    { type: "start", id: "test", key: "3" }, { type: "finish", id: "test", status: "failed", key: "3", outputHash: "x", summary: "broken" },
  ];
  expect(renderStatus(deriveState(events.map((e) => ({ ...e, ts: "2027-01-01T00:00:00Z" }))))).toMatch(/ok +blocked +test failed/);
});

it("tells the lead which files to mention with the question", () => {
  const text = renderApproval({ id: "ok", question: "Ship it?", ask: "a", approve: "", reject: "", changed: ["a.js"], unchecked: ["b.js"] }).join("\n");
  expect(text).toContain("changed since the user was last asked: a.js");
  expect(text).toContain("not checked as they are now, because they kept changing during the checks: b.js");
});

it("tells the lead that files changed while an approved step ran", () => {
  const text = renderApproval({ id: "ok", question: "Ship it?", ask: "a", approve: "", reject: "", changed: ["a.js"], during: ["prepare"] }).join("\n");
  expect(text).toMatch(/changed while prepare ran.*finished steps are not repeated/);
});
