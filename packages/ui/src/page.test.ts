import { describe, expect, it } from "vitest";

import { MAP_UI_JS } from "./app.generated.js";
import { MAP_DATA_TOOL } from "./contract.js";
import { MAP_VIEW_URI, mapViewHtml, renderMapHtml, scriptJson } from "./page.js";

describe("map pages", () => {
  it("names the view by its code so hosts that cache screens by address load a new one", () => {
    expect(MAP_VIEW_URI).toMatch(/^ui:\/\/mshr\/map-[0-9a-f]{12}\.html$/);
  });

  it("embeds the map UI in the view, which reads the map through the app-only tool", () => {
    expect(MAP_UI_JS).toContain(JSON.stringify(MAP_DATA_TOOL));
    const html = mapViewHtml("1.2.3");
    expect(html).toContain("mshrMap.connect");
    expect(html).not.toMatch(/<\/script(?![>])/i);
  });

  it("carries the data in the one-page HTML without breaking out of its script tag", () => {
    const html = renderMapHtml({ graph: "</script><b>", startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [], patches: [], pace: "stop" } as never);
    expect(html).toContain("mshrMap.mount");
    expect(html).toContain("<title>mshr map · &lt;/script&gt;&lt;b&gt;</title>");
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(scriptJson("\u2028")).toBe('"\\u2028"');
  });
});
