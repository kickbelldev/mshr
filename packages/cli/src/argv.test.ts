import { describe, expect, it } from "vitest";

import { commandOf } from "./argv.js";

describe("commandOf", () => {
  it("skips the graph option before the command", () => {
    expect(commandOf(["wait"])).toBe("wait");
    expect(commandOf(["-g", "build", "wait"])).toBe("wait");
    expect(commandOf(["--graph=build", "--json", "status"])).toBe("status");
    expect(commandOf([])).toBeUndefined();
  });
});
