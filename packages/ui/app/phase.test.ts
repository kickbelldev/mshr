import { describe, expect, it } from "vitest";

import { phaseOf as corePhaseOf } from "@mshr/core/phase";

import { phaseOf } from "./phase.js";

describe("node phase", () => {
  it("groups finished, failed and running states", () => {
    for (const status of ["succeeded", "cached", "skipped"]) expect(phaseOf({ status, kind: "run" })).toBe("done");
    expect(phaseOf({ status: "failed", kind: "run" })).toBe("failed");
    expect(phaseOf({ status: "blocked", kind: "agent" })).toBe("blocked");
    expect(phaseOf({ status: "running", kind: "run" })).toBe("working");
    expect(phaseOf({ status: "claimed", kind: "agent" })).toBe("working");
    expect(phaseOf({ status: "pending", kind: "agent" })).toBe("pending");
    expect(phaseOf({ status: "removed", kind: "run" })).toBe("removed");
  });

  it("tells a ready node that starts by itself from one that waits for someone, by core's route", () => {
    expect(phaseOf({ status: "ready", kind: "run" })).toBe("queued");
    expect(phaseOf({ status: "ready", kind: "agent", route: { kind: "headless", runner: "claude" } })).toBe("queued");
    expect(phaseOf({ status: "ready", kind: "agent", route: { kind: "lead" } })).toBe("lead");
    expect(phaseOf({ status: "ready", kind: "approval", route: { kind: "user" } })).toBe("user");
    expect(phaseOf({ status: "ready", kind: "agent", route: { kind: "team", team: "a" } })).toBe("member");
  });

  it("is core's phaseOf, so the map view, pace and the Claude pane read the same phase", () => {
    expect(phaseOf).toBe(corePhaseOf);
    expect(phaseOf({ status: "ready", kind: "agent" })).toBe("member");
  });
});
