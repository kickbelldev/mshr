/**
 * 실제 브라우저(Chromium)에서 지도 화면의 조작을 확인한다: 배치·스크롤·포커스처럼 DOM 배치가 있어야 보이는 것.
 * 브라우저는 Playwright가 받아 둔 Chromium을 먼저 쓰고, 없으면 로컬에 설치된 Chrome을 쓴다.
 */
import type { MapData, MapNode } from "@mshr/core";
import { phaseOf } from "@mshr/core/phase";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mapViewHtml, renderMapHtml } from "./page.js";

let browser: Browser;
beforeAll(async () => {
  const options = { ignoreDefaultArgs: ["--hide-scrollbars"] };
  browser = await chromium.launch(options).catch((error) => {
    if (process.env.CI) throw error;
    return chromium.launch({ ...options, channel: "chrome" });
  });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const node = (id: string, needs: string[], extra: Partial<MapNode> = {}): MapNode => {
  const n = {
    id,
    title: `Step ${id.toUpperCase()}`,
    kind: "run" as const,
    text: `echo ${id}`,
    needs,
    status: "succeeded",
    origin: 0,
    segments: [{ kind: "run" as const, start: needs.length, end: needs.length + 1, status: "succeeded" as const }],
    ...extra,
  };
  // msh map --json처럼 core가 정한 단계를 싣는다 (extra로 바꾼 status·kind·route까지 반영해서).
  return { ...n, phase: extra.phase ?? phaseOf(n) };
};

/** 직렬 다섯 단계, 마지막은 리드 에이전트를 기다린다. 넓은 화면에서는 상세를 열어도 가로 방향을 유지한다. */
const serial: MapData = {
  startedAt: "2026-12-07T00:00:00Z",
  duration: 30,
  pace: "slow",
  patches: [],
  nodes: [
    node("a", []),
    node("b", ["a"]),
    node("c", ["b"]),
    node("d", ["c"]),
    node("e", ["d"], { kind: "agent", text: "do e", status: "ready", route: { kind: "lead" }, owner: "lead agent", segments: [{ kind: "wait", start: 4, status: "waiting" }] }),
  ],
};

async function open(width: number, height: number, data: MapData = serial): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(renderMapHtml(data));
  return page;
}

async function openWithScrollbar(width: number, height: number, widths: number[]) {
  const levels = widths.map((size, level) =>
    Array.from({ length: size }, (_, i) => `${level}_${i}`));
  const nodes = levels.flatMap((ids, level) => ids.map((id) => node(id, levels[level - 1] ?? [])));
  const page = await open(width, height, { ...serial, nodes });
  await page.addStyleTag({ content: "::-webkit-scrollbar { width: 15px; height: 15px } ::-webkit-scrollbar-thumb { background: grey }" });
  return page;
}

async function waitForDirection(page: Page, direction: "right" | "down") {
  await page.locator(`.mm-scroll.d-${direction}`).waitFor();
}

const inView = (page: Page, id: string) =>
  page.$eval(`[data-node="${id}"]`, (el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight + 1;
  });

describe("map view in a browser", () => {
  it("shows the node a Needs attention button points at on the first press, without changing the graph direction", async () => {
    const page = await open(1060, 550);
    await waitForDirection(page, "right");
    await page.click(".mm-todo-item");
    await waitForDirection(page, "right");
    await expect.poll(() => inView(page, "e")).toBe(true);
    await page.close();
  });

  it("shows the node again when the same button is pressed again, and choosing in the timeline does not move the page", async () => {
    const page = await open(400, 400);
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    await waitForDirection(page, "down");
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => scrollTo(0, 0));
      expect(await inView(page, "e")).toBe(false);
      await page.click(".mm-todo-item");
      await expect.poll(() => inView(page, "e")).toBe(true);
    }
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    await page.$eval(".mm-tl", (el) => el.scrollIntoView());
    const before = await page.evaluate(() => scrollY);
    await page.click(".mm-tl-row >> nth=1");
    await page.locator(".mm-preview").getByText("Step B").waitFor();
    // Check after the selection render and its post-paint scroll effects.
    const after = await page.evaluate(() => new Promise<number>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => resolve(scrollY), 0)));
    }));
    expect(after).toBe(before);
    await page.close();
  });

  it("selects timeline rows with the keyboard and announces selection", async () => {
    const page = await open(400, 600);
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    const row = page.locator(".mm-tl-row").nth(1);
    await row.focus();
    await page.keyboard.press("Enter");
    await page.locator(".mm-preview").getByText("Step B").waitFor();
    expect(await row.getAttribute("aria-pressed")).toBe("true");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await page.locator(".mm-preview").getByText("Step C").waitFor();
    expect(await row.getAttribute("aria-pressed")).toBe("false");
    await page.close();
  });

  it("keeps the focused last node visible when the details panel narrows the graph", async () => {
    const page = await open(1060, 550);
    await waitForDirection(page, "right");
    await page.focus('[data-node="e"]');
    await page.keyboard.press("Enter");
    await waitForDirection(page, "right");
    await expect.poll(() => inView(page, "e")).toBe(true);
    expect(await page.locator('[data-node="e"]:focus').count()).toBe(1);
    await page.close();
  });

  it("keeps the last focused node visible with a classic graph scrollbar", async () => {
    const page = await openWithScrollbar(1280, 440, [1, 6, 1, 1, 1, 1, 1]);
    await waitForDirection(page, "right");
    await page.focus('[data-node="6_0"]');
    await page.keyboard.press("Enter");
    await waitForDirection(page, "right");
    await expect.poll(() => inView(page, "6_0")).toBe(true);
    await page.close();
  });

  it("keeps the direction stable near the fit threshold with a classic scrollbar", async () => {
    const page = await openWithScrollbar(1050, 390, [1, 6, 1, 1, 1, 1]);
    await waitForDirection(page, "down");
    const directions = await page.locator(".mm-scroll").evaluate(async (el) => {
      const observed = new Set<string>();
      for (let frame = 0; frame < 12; frame++) {
        await new Promise(requestAnimationFrame);
        observed.add(el.className);
      }
      return [...observed];
    });
    expect(directions).toEqual(["mm-scroll d-down"]);
    await page.close();
  });

  it("keeps keyboard focus on the chosen node when opening its details", async () => {
    const page = await open(1060, 550);
    await page.focus('[data-node="c"]');
    await page.keyboard.press("Enter");
    await waitForDirection(page, "right");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.node)).toBe("c");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.node)).toBe("d");
    await page.close();
  });

  it("preserves the active view and selection when the MCP host refreshes the same plan", async () => {
    const page = await browser.newPage({ viewport: { width: 400, height: 640 } });
    await page.evaluate(({ html, map }) => {
      const frame = document.createElement("iframe");
      frame.width = "380";
      frame.height = "240";
      let reads = 0;
      window.addEventListener("message", ({ data }) => {
        const send = (msg: object) => frame.contentWindow!.postMessage({ jsonrpc: "2.0", ...msg }, "*");
        if (data.method === "ui/initialize") send({ id: data.id, result: { hostContext: { theme: "dark", displayMode: "inline" } } });
        if (data.method === "ui/notifications/size-changed") frame.height = String(data.params.height);
        if (data.method === "ui/notifications/initialized") send({ method: "ui/notifications/tool-result", params: {} });
        if (data.method === "tools/call") {
          reads++;
          send({ id: data.id, result: { structuredContent: { map: { ...map, duration: 30 + reads } } } });
        }
      });
      frame.srcdoc = html;
      document.body.append(frame);
    }, { html: mapViewHtml("test"), map: {
      ...serial,
      nodes: [...serial.nodes, ...Array.from({ length: 30 }, (_, i) => node(String(i), ["e"], { status: "pending", segments: [] }))],
    } });
    const panel = page.frameLocator("iframe");
    await panel.locator(".mm-row").first().click();
    await expect.poll(async () => (await panel.locator(".mm-preview").boundingBox())?.y).toBeLessThan(570);
    await panel.getByRole("button", { name: "Timeline", exact: true }).click();
    await panel.getByRole("button", { name: "Refresh" }).click();
    await panel.getByText("32.0s", { exact: true }).waitFor();
    expect(await panel.locator(".mm-tl-row[aria-pressed=true]").innerText()).toContain("Step E");
    expect(await panel.locator(".mm-preview").innerText()).toContain("Step E");
    await page.close();
  });

  it("returns focus to the completed group when a focused task finishes during a refresh", async () => {
    const data = { ...serial, nodes: [node("a", [], { status: "running" }), node("b", ["a"], { status: "pending" })] };
    const page = await open(390, 650, data);
    await page.locator(".mm-row").first().press("Enter");
    await page.locator(".mm-preview").waitFor();
    await page.evaluate((next) => {
      const api = (window as unknown as { mshrMap: { mount: (el: Element | null, d: MapData) => void } }).mshrMap;
      api.mount(document.getElementById("app"), next);
    }, { ...data, nodes: [node("a", []), node("b", ["a"], { status: "running" })] });
    const focused = () => page.evaluate(() => document.activeElement?.tagName);
    await expect.poll(focused).toBe("SUMMARY");
    await page.locator(".mm-dock .mm-btn").click();
    expect(await focused()).toBe("SUMMARY");
    await page.close();
  });

  it("keeps a compact selection visible and returns focus after inspecting a long run", async () => {
    const nodes = Array.from({ length: 20 }, (_, i) => node(String(i), i ? [String(i - 1)] : [], { status: "pending", segments: [] }));
    const page = await open(400, 600, { ...serial, nodes });
    const first = page.locator(".mm-row").first();
    await first.press("Enter");
    const preview = page.locator(".mm-preview");
    expect(await preview.innerText()).toContain("Step 0");
    const bounds = await preview.boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(600);
    await preview.click();
    await page.locator("dialog[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".mm-dock .mm-btn").click();
    expect(await first.evaluate((el) => el === document.activeElement)).toBe(true);
    await page.close();
  });

  it("links downstream blocks to their required cause and separates optional failures and skipped work", async () => {
    const fail = node("api", [], { status: "failed", summary: "HTTP 409" });
    const page = await open(390, 650, { ...serial, pace: "stop", nodes: [
      fail, node("lint", [], { status: "failed", optional: true }), node("build", ["api", "lint"], { status: "blocked" }),
      node("report", ["build"], { status: "blocked" }), node("sample", [], { status: "skipped" }),
    ] });
    await page.locator(".mm-row").filter({ hasText: "Step REPORT" }).click();
    expect(await page.locator(".mm-preview").innerText()).toContain("Blocked by api");
    await page.locator(".mm-preview").click();
    await page.locator("dialog .mm-links button").click();
    expect(await page.locator("dialog .mm-error").innerText()).toBe("HTTP 409");
    expect(await page.locator("dialog .mm-links button:visible").count()).toBe(2);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    expect(await page.locator(".mm-todo-item").count()).toBe(1);
    expect(await page.locator('[data-node="sample"]').innerText()).toContain("skipped");
    expect(await page.locator(".mm-progress-key").innerText()).toContain("1 optional failed");
    await page.close();
  });

  it("discloses transitive rerun impact and follows the selected downstream node by keyboard", async () => {
    const page = await open(1060, 650, { ...serial, nodes: [
      node("a", []), node("b", ["a"]), node("c", ["a"]), node("d", ["b", "c"]),
      node("other", []), node("gone", ["a"], { status: "removed", removed: 1 }),
    ] });
    await page.locator('[data-node="a"]').press("Enter");
    const detail = page.locator(".mm-detail");
    await detail.getByText("Rerun impact · 3 downstream").press("Enter");
    const impact = detail.locator("details[open]");
    expect(await impact.innerText()).toContain("forces a fresh attempt");
    expect(await impact.innerText()).toContain("may reuse cached results");
    expect(await impact.getByRole("button").allTextContents()).toEqual(["Step B", "Step C", "Step D"]);
    await impact.getByRole("button", { name: "Step D" }).press("Enter");
    await detail.getByRole("heading", { name: "Step D" }).waitFor();
    expect(await detail.locator("h2:focus").count()).toBe(1);
    await detail.getByText("Rerun impact · 0 downstream").waitFor();
    await page.getByRole("checkbox", { name: "Show removed" }).check();
    await page.locator('[data-node="gone"]').press("Enter");
    await detail.getByRole("heading", { name: "Step GONE" }).waitFor();
    expect(await detail.getByText("Rerun impact", { exact: false }).count()).toBe(0);
    await page.close();
  });

  it("keeps zoom controls outside the graph and starts at readable size", async () => {
    const page = await openWithScrollbar(400, 630, [1, 12, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    await waitForDirection(page, "down");
    const zoom = page.getByTitle("Reset zoom");
    expect(await zoom.innerText()).toBe("100%");
    await page.getByTitle("Fit graph to width").click();
    await expect.poll(() => zoom.innerText()).not.toBe("100%");
    expect(await page.locator(".mm-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await zoom.click();
    await page.getByLabel("Zoom in").click();
    expect(await zoom.innerText()).toBe("110%");
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    expect(await zoom.innerText()).toBe("110%");
    expect(await page.locator(".mm-scroll button:not(.mm-node)").count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.close();
  });

  it("keeps a newly clicked selection when a refresh removes the previously selected node", async () => {
    const initial: MapData = {
      ...serial,
      nodes: [node("a", []), node("b", ["a"]), node("c", ["b"])],
    };
    const refreshed: MapData = {
      ...serial,
      nodes: [node("b", []), node("c", ["b"])],
    };
    const page = await open(1060, 550, initial);
    await page.click('[data-node="a"]');
    await page.locator('.mm-node.sel[data-node="a"]').waitFor();
    await page.evaluate((next) => {
      const api = (window as unknown as { mshrMap: { mount: (el: Element | null, d: MapData) => void } }).mshrMap;
      api.mount(document.getElementById("app"), next);
      (document.querySelector('[data-node="b"]') as HTMLElement).click();
    }, refreshed);
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 20)));
    }));
    expect(await page.locator('.mm-node.sel[data-node="b"]').count()).toBe(1);
    expect(await page.locator(".mm-detail h2").textContent()).toBe("Step B");
    await page.close();
  });

  it("trusts the server-provided phase even when it differs from status and route", async () => {
    const data: MapData = {
      ...serial,
      nodes: [
        node("a", [], {
          kind: "agent",
          status: "ready",
          route: { kind: "lead" },
          owner: "role qa",
          phase: "member",
          segments: [{ kind: "wait", start: 0, status: "waiting" }],
        }),
      ],
    };
    const page = await open(1060, 550, data);
    expect(await page.locator('[data-node="a"].p-member').count()).toBe(1);
    expect(await page.locator('[data-node="a"].p-lead').count()).toBe(0);
    expect(await page.locator(".mm-progress-key").textContent()).toContain("1 waiting for members");
    await page.close();
  });
});
