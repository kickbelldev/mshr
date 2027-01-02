/**
 * 실제 브라우저(Chromium)에서 지도 화면의 조작을 확인한다: 배치·스크롤·포커스처럼 DOM 배치가 있어야 보이는 것.
 * 브라우저는 Playwright가 받아 둔 Chromium을 먼저 쓰고, 없으면 로컬에 설치된 Chrome을 쓴다.
 */
import type { MapData, MapNode } from "@mshr/core";
import { phaseOf } from "@mshr/core/phase";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { RunItem } from "./contract.js";
import { mapViewHtml, renderMapHtml } from "./page.js";

let browser: Browser;
beforeAll(async () => {
  const options = { ignoreDefaultArgs: ["--hide-scrollbars"] };
  browser = await chromium.launch(options).catch((error) => {
    if (process.env.CI) throw error;
    return chromium.launch({ ...options, channel: "chrome" });
  });
}, 60_000);
// 바쁜 Mac에서는 Chromium이 끝나는 데 10초(훅 기본 제한)를 넘기도 한다. Playwright는 30초가 지나면 강제로 끝낸다.
afterAll(async () => {
  await browser?.close();
}, 60_000);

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

/** 크기 변화 알림이 늦게 오는 브라우저. 그 사이에 들어온 입력과 갱신도 제대로 처리하는지 본다. */
async function openWithLateResize(width: number, height: number, data: MapData): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  const late = `<script>{
    const Native = ResizeObserver;
    window.ResizeObserver = class extends Native { constructor(notify) { super((...args) => setTimeout(notify, 300, ...args)); } };
  }</script>`;
  await page.setContent(renderMapHtml(data).replace("<head>", () => `<head>${late}`));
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
  it("speaks the language of the browser, and English when it has no translation", async () => {
    for (const [locale, tab] of [["ko-KR", "시간순"], ["zh-TW", "時間軸"], ["it-IT", "Timeline"]] as const) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, locale });
      await page.setContent(renderMapHtml(serial));
      await page.getByRole("button", { name: tab, exact: true }).click();
      expect(await page.locator(".mm-tl-row").count()).toBe(5);
      await page.close();
    }
  });

  it("keeps the header inside the window when many phases share it", async () => {
    const busy: MapData = {
      ...serial, graph: "booking-reminders", duration: 1126,
      nodes: [
        ...Array.from({ length: 10 }, (_, i) => node(`done${i}`, [])),
        node("bad", [], { status: "failed" }),
        ...["r1", "r2", "r3"].map((id) => node(id, [], { status: "running" })),
        node("ok", [], { kind: "approval", status: "ready", ask: "q" }),
        ...["p1", "p2", "p3"].map((id) => node(id, ["ok"], { status: "pending" })),
      ],
    };
    for (const width of [360, 600, 1000, 1200, 1360, 1440, 1720]) {
      const page = await open(width, 800, busy);
      await page.getByRole("button", { name: "Graph", exact: true }).click();
      expect(await page.locator(".mm-stats").innerText()).toContain("10 / 18 completed");
      expect(await page.locator(".mm-keys button").count()).toBe(5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px`).toBe(true);
      await page.close();
    }
  });

  it("shows the kind of equally successful nodes and their current executor on a narrow graph", async () => {
    const page = await open(390, 650, { ...serial, nodes: [
      node("test", []),
      node("review", ["test"], {
        kind: "agent", route: { kind: "lead" }, owner: "lead agent",
        segments: [
          { kind: "work", start: 1, end: 2, status: "failed", by: "first-worker" },
          { kind: "work", start: 3, end: 4, status: "succeeded", by: "reviewer" },
        ],
      }),
    ] });
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    for (const [id, kind] of [["test", "Task"], ["review", "Agent"]] as const) {
      const card = page.locator(`[data-node="${id}"]`);
      const badge = card.locator(".mm-node-kind");
      expect(await badge.getAttribute("aria-label")).toBe(kind);
      expect(await badge.isVisible()).toBe(true);
      expect(await badge.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      expect(await page.getByRole("button", { name: new RegExp(`\\b${kind}\\b`, "i") }).and(card).count()).toBe(1);
      expect(await card.innerText()).toContain(`Step ${id.toUpperCase()}`);
      expect(await card.getAttribute("aria-label")).toContain("done");
    }
    const review = page.locator('[data-node="review"]');
    // 끝난 카드는 제목만 보인다. 나머지는 읽어 주는 이름과 상세에 있다.
    const label = await review.getAttribute("aria-label");
    expect(label).toContain("2 tries");
    expect(label).toContain("reviewer");
    expect(label).not.toContain("first-worker");
    expect(label).not.toMatch(/\blead\b/i);
    await review.press("Enter");
    await page.locator(".mm-preview").click();
    const chips = page.locator("dialog[open] .mm-chips");
    expect(await chips.innerText()).toContain("reviewer");
    expect(await chips.innerText()).not.toContain("first-worker");
    await page.close();
  });

  it("uses the active claim or final attempt and never credits an earlier worker for the current state", async () => {
    const earlier: MapNode["segments"][number] = { kind: "work", start: 0, end: 1, status: "succeeded", by: "old-worker" };
    const agent = (id: string, extra: Partial<MapNode>) => node(id, [], {
      kind: "agent", route: { kind: "lead" }, owner: "lead agent", ...extra,
    });
    const nodes = [
      agent("retry", { status: "ready", segments: [earlier, { kind: "wait", start: 2, status: "waiting" }] }),
      agent("cache", { status: "cached", segments: [earlier, { kind: "cache", start: 2, end: 2, status: "cached" }] }),
      agent("unclaimed", { segments: [earlier, { kind: "work", start: 2, end: 2, status: "succeeded" }] }),
      agent("active", { status: "claimed", claimedBy: "new-worker", segments: [earlier, { kind: "work", start: 2, status: "running", by: "new-worker" }] }),
      agent("failed", { status: "failed", segments: [earlier, { kind: "work", start: 2, end: 3, status: "failed", by: "new-worker" }] }),
    ];
    const page = await open(1060, 650, { ...serial, nodes });
    for (const n of nodes) {
      const card = page.locator(`[data-node="${n.id}"]`);
      await card.press("Enter");
      await page.locator(".mm-detail").getByRole("heading", { name: n.title!, exact: true }).waitFor();
      for (const view of [card, page.locator(".mm-detail .mm-chips")]) {
        const label = await view.innerText();
        expect(label).not.toContain("old-worker");
        if (n.id === "active" || n.id === "failed") expect(label).toContain("new-worker");
      }
    }
    await page.close();
  });

  it.each([
    { route: { kind: "role", role: "qa" } as const, owner: "role qa" },
    { route: { kind: "team", team: "platform" } as const, owner: "team platform" },
  ])("keeps $owner visible before and after a worker takes the assignment", async ({ route, owner }) => {
    const agent = (status: string, extra: Partial<MapNode> = {}) => node(status, [], {
      kind: "agent", status, route, owner, segments: [], ...extra,
    });
    const nodes = [
      agent("pending"), agent("blocked"),
      agent("claimed", { claimedBy: "worker-17" }),
      agent("succeeded", { segments: [{ kind: "work", start: 1, end: 2, status: "succeeded", by: "worker-17" }] }),
    ];
    const page = await open(1060, 650, { ...serial, nodes });
    for (const n of nodes) {
      const card = page.locator(`[data-node="${n.id}"]`);
      const hasWorker = n.status === "claimed" || n.status === "succeeded";
      expect(await card.innerText()).toContain(hasWorker ? "worker-17" : owner);
      await card.press("Enter");
      const detail = page.locator(".mm-detail");
      await detail.getByRole("heading", { name: n.title!, exact: true }).waitFor();
      const labels = await detail.locator(".mm-chips").innerText();
      expect(labels.split(owner)).toHaveLength(2);
      if (hasWorker) expect(labels).toContain("worker-17");
    }
    await page.close();
  });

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
    const page = await openWithScrollbar(1400, 390, [1, 6, 1, 1, 1, 1, 1]);
    await waitForDirection(page, "right");
    await page.focus('[data-node="6_0"]');
    await page.keyboard.press("Enter");
    await waitForDirection(page, "right");
    await expect.poll(() => inView(page, "6_0")).toBe(true);
    await page.close();
  });

  it("keeps the direction stable near the fit threshold with a classic scrollbar", async () => {
    // 스크롤바가 본문 폭을 줄이는지는 운영체제마다 다르다 (macOS의 겹침식은 줄이지 않는다).
    // 그래서 폭마다 방향을 정해 두지 않고, 경계 양쪽을 훑으며 어느 폭에서도 방향이 오가지 않는지 본다.
    const shown = await Promise.all(Array.from({ length: 11 }, async (_, i) => {
      const width = 1090 + i * 5;
      const page = await openWithScrollbar(width, 390, [1, 6, 1, 1, 1, 1]);
      const directions = await page.locator(".mm-scroll").evaluate(async (el) => {
        const frames = async (n: number, each = () => {}) => {
          for (let i = 0; i < n; i++) {
            await new Promise(requestAnimationFrame);
            each();
          }
        };
        await frames(5); // 처음 폭을 재고 스크롤바가 자리 잡을 때까지
        const observed = new Set<string>();
        await frames(12, () => observed.add(el.className));
        return [...observed];
      });
      await page.close();
      expect(directions, `${width}px`).toHaveLength(1);
      return directions[0];
    }));
    expect(new Set(shown)).toEqual(new Set(["mm-scroll d-down", "mm-scroll d-right"]));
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
    await panel.getByText("32.0s elapsed", { exact: true }).waitFor();
    expect(await panel.locator(".mm-tl-row[aria-pressed=true]").innerText()).toContain("Step E");
    expect(await panel.locator(".mm-preview").innerText()).toContain("Step E");
    await page.close();
  });

  describe("in an app", () => {
    const run = (extra: Partial<RunItem>): RunItem => ({
      cwd: "/work/shop", graph: "", planId: "p1", startedAt: serial.startedAt, updatedAt: new Date().toISOString(), state: "done", done: 5, total: 5, stages: [], ...extra,
    });
    const runs = [
      run({ title: "Send reminders", state: "user", detail: "Publish **now**?", done: 4 }),
      run({ cwd: "/work/site", graph: "copy", planId: "p2", state: "failed", detail: "Test: 2 failed", done: 3 }),
      run({ title: "Old plan", planId: "p0", past: true }),
      run({ title: "Forgotten", planId: "p3", state: "working", updatedAt: "2026-01-01T00:00:00Z" }),
    ];
    /** 도구를 부르면 답하고 받은 호출을 모으는 앱. host: 앱이 알려 주는 자리. moves: 패널로 옮겨 달라는 요청을 들어주는지. */
    async function app(size: { width: number; height: number }, host: object, opened: object, moves = true, locale = "en-US") {
      const page = await browser.newPage({ viewport: size, locale });
      await page.setContent('<!doctype html><body style="margin:0">');
      await page.evaluate(({ html, map, runs, host, opened, moves }) => {
        const calls: unknown[] = ((window as unknown as { calls: unknown }).calls = []) as never;
        const frame = document.createElement("iframe");
        frame.style.cssText = "border:0;width:100vw;height:100vh";
        const send = (msg: object) => frame.contentWindow!.postMessage({ jsonrpc: "2.0", ...msg }, "*");
        (window as unknown as { send: unknown }).send = send;
        window.addEventListener("message", ({ data: { id, method, params } }) => {
          if (method === "ui/notifications/initialized") send({ method: "ui/notifications/tool-result", params: { structuredContent: opened } });
          if (method === "ui/notifications/size-changed") (window as unknown as { asked: number }).asked = params.height;
          if (id === undefined) return;
          if (method === "tools/call") calls.push([params.name, params.arguments]);
          send({ id, result: method === "ui/initialize" ? { hostContext: host }
            : method === "ui/request-display-mode" ? { mode: moves ? params.mode : "inline" }
            : params.name === "mshr_map_runs" ? { structuredContent: { runs } }
            : { structuredContent: { ...params.arguments, live: false, map: { ...map, ...(params.arguments.plan ? { past: true } : {}) } } } });
        });
        frame.srcdoc = html;
        document.body.append(frame);
      }, { html: mapViewHtml("test"), map: { ...serial, title: "Send reminders", planId: "p1" }, runs, host, opened, moves });
      const calls = () => page.evaluate(() => (window as unknown as { calls: [string, object][] }).calls);
      return { page, view: page.frameLocator("iframe"), calls };
    }
    const panel = { displayMode: "fullscreen", availableDisplayModes: ["inline", "fullscreen"] };
    const chat = { ...panel, displayMode: "inline" };

    it("starts with the runs when the user opens it, and goes to a run and back", async () => {
      const { page, view, calls } = await app({ width: 500, height: 800 }, panel, { cwd: "/work/shop", picked: false, graph: "" });
      await view.getByRole("heading", { name: "Runs" }).waitFor();
      await view.locator(".mm-row").first().waitFor();
      expect(await view.locator(".mm-group > h2").allInnerTexts()).toEqual(["Needs you 1", "Finished 2", "Left unfinished 1"]);
      const rows = await view.locator(".mm-row").allInnerTexts();
      expect(rows[0]).toMatch(/Send reminders\s+Publish now\?\s+shop\s*4 \/ 5\s*just now/);
      expect(rows[1]).toMatch(/copy\s+Test: 2 failed\s+site/);
      expect(await calls()).toEqual([["mshr_map_runs", {}]]);

      await view.getByText("Old plan").click();
      await view.getByText("Earlier run.").waitFor();
      expect((await calls()).at(-1)).toEqual(["mshr_map_data", { cwd: "/work/shop", graph: "", plan: "p0" }]);
      await view.getByRole("button", { name: "All runs" }).click();
      await view.getByText("Test: 2 failed").click();
      await view.getByRole("button", { name: "Timeline" }).waitFor();
      expect((await calls()).at(-1)).toEqual(["mshr_map_data", { cwd: "/work/site", graph: "copy" }]);
      await page.close();
    });

    it("shows the map right away when an agent names the project", async () => {
      const { page, view } = await app({ width: 1200, height: 800 }, panel, { cwd: "/work/shop", picked: true, graph: "" });
      await view.locator('[data-node="e"]').waitFor();
      expect(await view.getByRole("heading", { name: "Send reminders" }).isVisible()).toBe(true);
      await page.close();
    });

    it("keeps to a short summary in the chat and opens the map in the panel", async () => {
      const { page, view, calls } = await app({ width: 700, height: 600 }, chat, { cwd: "/work/shop", picked: true, graph: "" });
      const row = view.locator('.mm-chat [data-row="e"]');
      await row.waitFor();
      expect(await view.locator("nav, [data-node], .mm-overview").count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBeLessThan(240);
      await row.click();
      await view.getByRole("button", { name: "Graph", exact: true }).waitFor();
      expect(await view.locator(".mm-preview").innerText()).toContain("Step E");
      // 패널에서 다른 실행을 보다가 채팅으로 돌아오면, 요약은 이 대화가 띄운 실행이다.
      await view.getByRole("button", { name: "All runs" }).click();
      await view.getByText("Test: 2 failed").click();
      await expect.poll(async () => (await calls()).at(-1)).toEqual(["mshr_map_data", { cwd: "/work/site", graph: "copy" }]);
      await page.evaluate(() => (window as unknown as { send: (m: object) => void }).send({ method: "ui/notifications/host-context-changed", params: { displayMode: "inline" } }));
      await row.waitFor();
      expect((await calls()).at(-1)).toEqual(["mshr_map_data", { cwd: "/work/shop", graph: "" }]);
      await page.close();
    });

    it("opens the map when the app moves it to the panel by itself", async () => {
      const { page, view } = await app({ width: 1200, height: 800 }, chat, { cwd: "/work/shop", picked: true, graph: "" });
      await view.locator('.mm-chat [data-row="e"]').waitFor();
      await page.evaluate(() => (window as unknown as { send: (m: object) => void }).send({ method: "ui/notifications/host-context-changed", params: { displayMode: "fullscreen" } }));
      await view.locator('[data-node="e"]').waitFor();
      expect(await view.locator(".mm-chat").count()).toBe(0);
      await page.close();
    });

    it("speaks the language of the app, and changes with it", async () => {
      // 브라우저의 언어보다 앱이 알려 준 언어가 먼저다.
      const { page, view } = await app({ width: 500, height: 800 }, { ...panel, locale: "ko-KR" }, { cwd: "/work/shop", picked: false, graph: "" }, true, "ja-JP");
      await view.getByRole("heading", { name: "작업 목록" }).waitFor();
      await view.locator(".mm-row").first().waitFor();
      expect(await view.locator(".mm-group > h2").allInnerTexts()).toEqual(["내가 답할 것 1", "끝났어요 2", "하다 만 것 1"]);
      expect(await view.locator("html").getAttribute("lang")).toBe("ko");
      await page.evaluate(() => (window as unknown as { send: (m: object) => void }).send({ method: "ui/notifications/host-context-changed", params: { locale: "fr" } }));
      await view.getByRole("heading", { name: "Exécutions" }).waitFor();
      expect(await view.locator(".mm-row").count()).toBe(4);
      await page.close();
    });

    it("speaks the language of the browser when the app does not say", async () => {
      const { page, view } = await app({ width: 500, height: 800 }, panel, { cwd: "/work/shop", picked: false, graph: "" }, true, "ja-JP");
      await view.getByRole("heading", { name: "実行" }).waitFor();
      await page.close();
    });

    it.each([
      ["has no panel", { displayMode: "inline" }, true],
      ["refuses to move the view", chat, false],
    ])("unfolds the map in the chat when the app %s", async (_why, host, moves) => {
      const { page, view } = await app({ width: 700, height: 600 }, host, { cwd: "/work/shop", picked: true, graph: "" }, moves);
      await view.getByRole("button", { name: "Open the map" }).click();
      await view.getByRole("button", { name: "Graph", exact: true }).waitFor();
      await view.getByRole("button", { name: "Show less" }).click();
      await view.locator(".mm-chat").waitFor();
      await page.close();
    });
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
    expect(await page.locator('[data-node="sample"]').getAttribute("aria-label")).toContain("skipped");
    expect(await page.locator(".mm-keys").innerText()).toContain("1 optional failed");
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
    // 이웃한 두 작업을 함께 기다리는 작업들: 갈래 모양이 서로 달라 묶이지 않고 한 층에 넓게 놓인다.
    const wide = Array.from({ length: 12 }, (_, i) => node(`w${i}`, ["root"]));
    const next = wide.slice(1).map((n, i) => node(`x${i}`, [`w${i}`, n.id]));
    const tail = Array.from({ length: 10 }, (_, i) => node(`t${i}`, i ? [`t${i - 1}`] : next.map((n) => n.id)));
    const page = await open(400, 630, { ...serial, nodes: [node("root", []), ...wide, ...next, ...tail] });
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    await waitForDirection(page, "down");
    const zoom = page.getByTitle("Reset zoom");
    expect(await zoom.innerText()).toBe("100%");
    const scroll = page.locator(".mm-scroll");
    expect(await scroll.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    const mini = page.getByRole("button", { name: "Graph minimap" });
    await mini.focus();
    expect(await mini.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await mini.click({ position: { x: 2, y: 5 } });
    await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBe(0);
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(0);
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

  it("opens at a readable size and fits the whole width when asked", async () => {
    // 옆으로 놓이지만 한 화면보다 긴 그래프
    const long: MapData = { ...serial, nodes: Array.from({ length: 8 }, (_, i) => node(`s${i}`, i ? [`s${i - 1}`] : [])) };
    const page = await open(1600, 800, long);
    await waitForDirection(page, "right");
    const scroll = page.locator(".mm-scroll");
    const overflow = () => scroll.evaluate((el) => el.scrollWidth - el.clientWidth);
    const titleSize = await page.locator(".mm-node-title").first().evaluate(el =>
      parseFloat(getComputedStyle(el).fontSize) * new DOMMatrix(getComputedStyle(el.closest(".mm-canvas")!).transform).a);
    expect(titleSize).toBeGreaterThanOrEqual(11.5);
    expect(await overflow()).toBeGreaterThan(0);

    const fit = page.getByTitle("Fit graph to width");
    await fit.click();
    await expect.poll(overflow).toBe(0);
    expect(await fit.getAttribute("aria-pressed")).toBe("true");
    // 상세를 열어 자리가 좁아져도 계속 전체가 보인다
    await page.locator('[data-node="s2"]').click();
    await page.locator("aside.mm-detail").waitFor();
    await expect.poll(overflow).toBe(0);
    await page.getByLabel("Zoom in").click();
    expect(await fit.getAttribute("aria-pressed")).toBe("false");
    await page.close();
  });

  describe("when the graph changes", () => {
    const fan: MapData = { ...serial, pace: "fast", nodes: [node("a", []), node("b", ["a"]), node("c", ["a"], { status: "running" }), node("d", ["b", "c"], { status: "pending" })] };
    const change = async (reducedMotion: "reduce" | "no-preference", next: MapData) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, reducedMotion });
      // 폭을 재기 전의 배치에서는 움직이지 않는다. 그때도 방향은 옆이라, 방향만 보고 바꾸면 느린 컴퓨터에서는 움직임이 없다.
      await page.evaluate(() => {
        window.ResizeObserver = class extends ResizeObserver {
          constructor(ready: ResizeObserverCallback) {
            super((...seen) => { ready(...seen); setTimeout(() => { document.documentElement.dataset.measured = ""; }, 50); });
          }
        };
      });
      await page.setContent(renderMapHtml(fan).replace("mshrMap.mount(", "window.view = mshrMap.mount("));
      await waitForDirection(page, "right");
      await page.locator("html[data-measured]").waitFor();
      // 갱신한 바로 다음의 모습과 멈춘 뒤의 모습
      const seen = await page.evaluate(async (data) => {
        const canvas = document.querySelector(".mm-canvas")!;
        const spot = () => new Map([...document.querySelectorAll("[data-cell]")].map((el) => [el.getAttribute("data-cell")!, el.getBoundingClientRect().top]));
        const moving = () => canvas.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
        const start = spot();
        (window as never as { view: { update(data: unknown): void } }).view.update(data);
        const first = spot();
        const flashed = moving().map((a) => ((a.effect as KeyframeEffect).target as HTMLElement).dataset.node).filter(Boolean);
        const leaving = document.querySelectorAll(".mm-leaving > button").length;
        await Promise.all(moving().map((a) => a.finished));
        await new Promise((done) => setTimeout(done, 400));
        const end = spot();
        const ends = [...document.querySelectorAll<HTMLElement>("[data-cell]")].map((el) => el.style.transform);
        return { start: [...start], first: [...first], end: [...end], ends, flashed, leaving, left: document.querySelectorAll(".mm-leaving > button").length };
      }, next);
      await page.close();
      return { ...seen, start: new Map(seen.start), first: new Map(seen.first), end: new Map(seen.end) };
    };
    const without = { ...fan, nodes: [fan.nodes[0]!, fan.nodes[2]!, node("d", ["c"], { status: "pending" })] };

    it("slides cards from where they were and fades out a removed one", async () => {
      const seen = await change("no-preference", without);
      expect(Math.abs(seen.first.get("c")! - seen.start.get("c")!)).toBeLessThan(2);
      expect(Math.abs(seen.end.get("c")! - seen.start.get("c")!)).toBeGreaterThan(10);
      expect(seen).toMatchObject({ leaving: 1, left: 0 });
      // 움직임이 끝나면 배치가 정한 자리에 정확히 선다
      const still = await change("reduce", without);
      expect(seen.ends).toEqual(still.ends);
      expect(still.first).toEqual(still.end);
      expect(still.leaving).toBe(0);
    });

    it("draws the graph in place when it opens, without moving it there", async () => {
      // 폭을 재기 전에는 옆으로, 재고 나면 아래로 놓이는 그래프
      const chain = { ...fan, nodes: Array.from({ length: 12 }, (_, i) => node(`s${i}`, i ? [`s${i - 1}`] : [])) };
      const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: "no-preference" });
      const watch = `<script>window.drawn = new Set();
        new MutationObserver((all) => all.forEach((m) => m.target.dataset?.edge === "s0>s1" && drawn.add(m.target.getAttribute("d"))))
          .observe(document, { subtree: true, attributes: true, attributeFilter: ["d"] });</script>`;
      await page.setContent(renderMapHtml(chain).replace("<head>", () => `<head>${watch}`));
      await waitForDirection(page, "down");
      await page.waitForTimeout(500);
      const last = await page.locator('[data-edge="s0>s1"]').getAttribute("d");
      expect(await page.evaluate(() => [...(window as never as { drawn: Set<string> }).drawn])).toEqual([last]);
      await page.close();
    });

    it("keeps curves smooth while a line changes shape", async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, reducedMotion: "no-preference" });
      await page.setContent(renderMapHtml(fan).replace("mshrMap.mount(", "window.view = mshrMap.mount("));
      await waitForDirection(page, "right");
      // c와 d 사이에 한 층이 끼어 b → d가 그 층을 지나가게 된다
      const next = { ...fan, nodes: [...fan.nodes.slice(0, 3), node("mid", ["c"], { status: "pending" }), node("d", ["b", "mid"], { status: "pending" })] };
      const shapes = await page.evaluate(async (data) => {
        const line = () => document.querySelector('[data-edge="b>d"]')!.getAttribute("d")!;
        // 시계를 한 장면에 16ms씩만 넘긴다. 진짜 시계면 느린 컴퓨터가 한 번 멈춘 사이에 움직임이 다 지나가 버린다
        let now = performance.now();
        performance.now = () => now;
        (window as never as { view: { update(data: unknown): void } }).view.update(data);
        const seen = [line()];
        for (let frame = 0; frame < 40; frame++, seen.push(line())) {
          now += 16;
          await new Promise(requestAnimationFrame);
        }
        return seen;
      }, next);
      // 움직이는 동안은 점을 이어 그린다. 점 사이가 멀면 도는 곳이 각져 보인다
      const moving = shapes.filter((d) => !d.includes("C")).map((d) => d.slice(1).split(" L").map((p) => p.split(",").map(Number)));
      expect(moving.length).toBeGreaterThan(1);
      const gaps = moving.flatMap((points) => points.slice(1).map(([x, y], i) => Math.hypot(x! - points[i]![0]!, y! - points[i]![1]!)));
      expect(Math.max(...gaps)).toBeLessThan(6);
      await page.close();
    });

    it("flashes only the task whose status changed", async () => {
      const next = { ...fan, nodes: fan.nodes.map((n) => n.id === "c" ? node("c", ["a"]) : n) };
      expect((await change("no-preference", next)).flashed).toEqual(["c"]);
      expect((await change("reduce", next)).flashed).toEqual([]);
    });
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
    expect(await page.locator(".mm-keys").textContent()).toContain("1 waiting for members");
    await page.close();
  });
});

describe("task detail dependencies and timing", () => {
  it("follows direct links by keyboard and totals waits and active work across attempts", async () => {
    const page = await open(390, 650, { ...serial, nodes: [
      node("input", []), node("review", ["input"], {
        kind: "agent", status: "claimed", claimedBy: "reviewer", segments: [
          { kind: "wait", start: 0, end: 2, status: "waiting" },
          { kind: "work", start: 2, end: 5, status: "failed", by: "previous" },
          { kind: "wait", start: 10, end: 12, status: "waiting" },
          { kind: "work", start: 12, status: "running", by: "reviewer" },
        ],
      }), node("publish", ["review"], { status: "pending" }),
    ] });
    await page.locator(".mm-row").filter({ hasText: "Step REVIEW" }).click();
    await page.locator(".mm-preview").click();
    const detail = page.locator("dialog[open]");
    await detail.getByText("Across all attempts · Waiting 4.0s · Active 21.0s").waitFor();
    await detail.getByRole("button", { name: /Step INPUT.*done/ }).press("Enter");
    await detail.getByRole("heading", { name: "Step INPUT", exact: true }).waitFor();
    await detail.getByRole("button", { name: /Step REVIEW.*working/ }).press("Enter");
    await detail.getByRole("button", { name: /Step PUBLISH.*pending/ }).press("Enter");
    await detail.getByRole("heading", { name: "Step PUBLISH", exact: true }).waitFor();
    expect(await detail.locator("h2:focus").count()).toBe(1);
    await page.close();
  });
});

describe("node types in the narrow overview and timeline", () => {
  it("shows an approval with its own icon and says that the user is needed", async () => {
    const page = await open(320, 640, { ...serial, nodes: [
      node("ship", [], { kind: "approval", status: "ready", phase: "user", route: { kind: "user" }, owner: "user" }),
    ] });
    const row = page.locator('[data-task="ship"]');
    const badge = row.locator(".mm-node-kind");
    expect(await badge.getAttribute("aria-label")).toBe("Approval");
    expect(await badge.locator("path").getAttribute("d")).toBeTruthy();
    expect(await row.textContent()).toContain("waiting for your approval");
  });

  it("keeps type and status visible and exposes the full timeline title and ID", async () => {
    const title = "Review deployment configuration and release notes";
    const page = await open(320, 640, { ...serial, nodes: [
      node("check", []),
      node("review", ["check"], { kind: "agent", title }),
    ] });
    for (const [id, kind] of [["check", "Task"], ["review", "Agent"]]) {
      const badge = page.locator(`[data-task="${id}"] .mm-node-kind`);
      expect(await badge.getAttribute("aria-label")).toBe(kind);
      expect(await badge.isVisible()).toBe(true);
    }
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    for (const [name, id, kind] of [["Step CHECK", "check", "Task"], [title, "review", "Agent"]]) {
      const label = `${name} (${id}) · ${kind} · done`;
      const row = page.getByRole("button", { name: label, exact: true });
      expect(await row.getAttribute("title")).toBe(label);
      expect(await row.locator(".mm-node-kind").getAttribute("aria-label")).toBe(kind);
      const state = row.getByText("done", { exact: true });
      expect(await state.isVisible()).toBe(true);
      expect(await state.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    expect(await page.locator(".mm-tl").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.close();
  });
});

describe("finding graph nodes", () => {
  it("cycles through title and ID matches without hiding dependencies or changing zoom", async () => {
    const nodes = [
      node("start", [], { title: "Verify inputs" }),
      node("middle", ["start"]),
      node("verify-output", ["middle"], { title: "Publish results" }),
    ];
    const page = await open(390, 650, { ...serial, nodes });
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    const input = page.getByRole("searchbox", { name: "Find node" });
    const count = page.locator('.mm-find [role="status"]');
    const selected = page.locator(".mm-node.sel");
    await page.getByLabel("Zoom in").click();
    await input.fill("VERIfy");
    expect(await count.innerText()).toBe("2 matches");
    await input.press("Shift+Enter");
    expect(await selected.getAttribute("data-node")).toBe("verify-output");
    await input.press("Enter");
    expect(await selected.getAttribute("data-node")).toBe("start");
    await page.getByRole("button", { name: "Previous match" }).click();
    expect(await count.innerText()).toBe("2 of 2");
    expect(await page.locator(".mm-node").count()).toBe(3);
    expect(await page.locator(".mm-edges path").count()).toBe(2);

    await page.evaluate((data) => {
      const api = (window as unknown as { mshrMap: { mount: (el: Element | null, d: MapData) => void } }).mshrMap;
      api.mount(document.getElementById("app"), data);
    }, { ...serial, nodes: [node("start", [], { title: "Read inputs" }), ...nodes.slice(1)] });
    expect(await count.innerText()).toBe("1 of 1");
    await input.press("Enter");
    expect(await selected.getAttribute("data-node")).toBe("verify-output");
    await input.fill("missing");
    expect(await count.innerText()).toBe("0 matches");
    expect(await page.getByRole("button", { name: "Next match" }).isDisabled()).toBe(true);
    await input.press("Escape");
    expect(await input.inputValue()).toBe("");
    expect(await selected.getAttribute("data-node")).toBe("verify-output");
    expect(await page.getByTitle("Reset zoom").innerText()).toBe("110%");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.close();
  });
});

describe("removed node dependencies", () => {
  it("follows removed edges while shown and hides their links when filtered", async () => {
    const removed = { status: "removed", removed: 1 };
    const page = await open(1060, 650, { ...serial, nodes: [
      node("live", []), node("a", ["live"], removed), node("b", ["a"], removed),
    ] });
    const detail = page.locator(".mm-detail");
    const toggle = page.getByRole("checkbox", { name: "Show removed" });
    await page.locator('[data-node="live"]').press("Enter");
    expect(await detail.getByRole("heading", { name: /Needed by/ }).count()).toBe(0);
    await toggle.check();
    await detail.getByText("Rerun impact · 0 downstream").waitFor();
    await detail.getByRole("button", { name: /Step A.*removed/ }).press("Enter");
    await detail.getByRole("button", { name: /Step B.*removed/ }).press("Enter");
    await detail.getByRole("heading", { name: "Needs · 1" }).waitFor();
    await detail.getByRole("button", { name: /Step A.*removed/ }).press("Enter");
    await detail.getByRole("button", { name: /Step LIVE.*done/ }).press("Enter");
    await toggle.uncheck();
    await detail.getByRole("heading", { name: "Step LIVE" }).waitFor();
    expect(await detail.getByRole("button", { name: /Step A/ }).count()).toBe(0);
    await page.close();
  });
});

describe("overview dependency navigation", () => {
  it.each([390, 1060])("reveals a distant prerequisite inside a collapsed group at %i pixels", async (width) => {
    const page = await open(width, 620, { ...serial, nodes: [
      node("current", ["input"], { status: "running" }),
      ...Array.from({ length: 30 }, (_, i) => node(String(i), [])),
      node("input", []),
    ] });
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await page.locator('[data-task="current"]').click();
    expect(await page.locator(".mm-group[open]").count()).toBe(0);
    for (const [id, link] of [["input", /Step INPUT.*done/], ["current", /Step CURRENT.*working/]] as const) {
      if (width < 900) await page.locator(".mm-preview").click();
      const detail = page.locator(".mm-detail:visible");
      await detail.getByRole("button", { name: link }).press("Enter");
      await detail.getByRole("heading", { name: `Step ${id.toUpperCase()}`, exact: true }).waitFor();
      expect(await detail.locator("h2:focus").count()).toBe(1);
      if (width < 900) await page.keyboard.press("Escape");
      const row = page.locator(`[data-task="${id}"]`);
      expect(await row.getAttribute("aria-pressed")).toBe("true");
      await expect.poll(() => row.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const dock = document.querySelector(".mm-dock")?.getBoundingClientRect();
        return box.height > 0 && box.top >= 0 && box.bottom <= (dock?.top ?? innerHeight);
      })).toBe(true);
    }
    await page.close();
  });
});

describe("graph exploration", () => {
  it("preserves search and manual pan while switching tabs, then follows a new selection", async () => {
    const page = await open(420, 680, { ...serial, nodes: Array.from({ length: 16 }, (_, i) => node(String(i), i ? [String(i - 1)] : [])) });
    const tab = (name: string) => page.getByRole("button", { name, exact: true }).click();
    await tab("Graph");
    const input = page.getByRole("searchbox", { name: "Find node" });
    await input.fill("Step 15");
    await input.press("Enter");
    const canvas = page.locator(".mm-scroll");
    await expect.poll(() => canvas.evaluate(el => el.scrollTop)).toBeGreaterThan(500);
    await canvas.evaluate(el => { el.scrollTop = 110; });
    await tab("Timeline");
    await tab("Graph");
    await expect.poll(() => canvas.evaluate(el => el.scrollTop)).toBe(110);
    expect(await input.inputValue()).toBe("Step 15");
    await input.fill("Step 0");
    await input.press("Enter");
    await expect.poll(() => canvas.evaluate(el => el.scrollTop)).toBeLessThan(30);
    expect(await page.locator(".mm-node.sel").getAttribute("data-node")).toBe("0");
    await page.close();
  });

  it("highlights only paths through the selection", async () => {
    const page = await open(1280, 750, { ...serial, nodes: [
      node("anchor", []), node("selected", ["anchor"]), node("peer", ["anchor"]),
      node("next", ["selected"]), node("end", ["next", "peer", "anchor"]),
    ] });
    const tab = (name: string) => page.getByRole("button", { name, exact: true }).click();
    await page.locator('[data-node="selected"]').click();
    expect(await page.locator(".mm-edges path.hot").count()).toBe(2);
    await tab("Focus path");
    expect(await page.locator(".mm-edges path.hot").count()).toBe(3);
    expect(await page.locator(".mm-node.dim").getAttribute("data-node")).toBe("peer");
    await page.close();
  });
});

describe("who runs an agent", () => {
  it("replaces known client and runner names with their icon and keeps other names as text", async () => {
    const agent = (id: string, extra: Partial<MapNode>) => node(id, [], { kind: "agent", route: { kind: "lead" }, owner: "lead agent", ...extra });
    const work = (by: string, client?: string): Partial<MapNode> => ({
      segments: [{ kind: "work", start: 0, end: 5, status: "succeeded", by, ...(client ? { client } : {}) }],
    });
    const headless = (runner: string): Partial<MapNode> => ({ route: { kind: "headless", runner }, owner: runner });
    const cases: [MapNode, string, string][] = [
      [agent("a", work("claude-code subagent", "claude-code")), "Agent · Claude Code", ""],
      [node("b", ["a"], { ...agent("b", work("codex subagent", "codex")), needs: ["a"] }), "Agent · Codex", ""],
      [node("c", ["b"], { ...agent("c", headless("claude")), needs: ["b"] }), "Agent · Claude", ""],
      [node("d", ["c"], { ...agent("d", headless("in-house")), needs: ["c"] }), "Agent", "in-house"],
      // 기록된 이름이 클라이언트 이름과 달라도 같은 로고면 글자를 덧붙이지 않는다. 멤버 이름은 남긴다.
      [node("f", ["e"], { ...agent("f", work("claude subagent", "claude-code")), needs: ["e"] }), "Agent · Claude Code", ""],
      [node("g", ["f"], { ...agent("g", work("reviewer", "codex")), needs: ["f"] }), "Agent · Codex", "reviewer"],
      // 멤버 이름은 어느 클라이언트인지 말해 주지 않는다
      [node("e", ["d"], { ...agent("e", work("codex")), needs: ["d"] }), "Agent", "codex"],
    ];
    const page = await open(1400, 700, { ...serial, nodes: cases.map(([n]) => n) });
    for (const [n, icon, text] of cases) {
      const card = page.locator(`[data-node="${n.id}"]`);
      expect(await card.locator(".mm-node-kind").getAttribute("aria-label")).toBe(icon);
      if (text) expect(await card.getAttribute("aria-label")).toContain(text);
      const logos = card.locator(".mm-node-kind img");
      expect(await logos.count()).toBe(icon === "Agent" ? 0 : 1);
      if (icon !== "Agent") expect(await logos.evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth > 0))).toBe(true);
    }
    expect(await page.locator('[data-node="a"]').getAttribute("aria-label")).toContain("claude-code subagent");
    await page.close();
  });
});

describe("large graphs that grow while they run", () => {
  const items = ["auth", "cart", "search", "orders"];
  const branches = (names: string[], extra: (name: string, step: string) => Partial<MapNode> = () => ({})) => names.flatMap((name) => [
    node(`move-${name}`, ["start"], { title: `Move ${name}`, ...extra(name, "move") }),
    node(`test-${name}`, [`move-${name}`], { title: `Test ${name}`, ...extra(name, "test") }),
  ]);
  const withEnds = (nodes: MapNode[], last = nodes.filter((n) => n.id.startsWith("test-"))): MapData =>
    ({ ...serial, nodes: [node("start", []), ...nodes, node("end", last.map((n) => n.id))] });
  const refresh = (page: Page, data: MapData) => page.evaluate((next) => {
    const { mshrMap } = window as unknown as { mshrMap: { mount(el: Element, data: MapData): void } };
    mshrMap.mount(document.getElementById("app")!, next);
  }, data);

  it("draws repeated branches as one table that still selects, links and traces each task", async () => {
    const page = await open(1280, 750, withEnds(branches(items, (name, step) =>
      name === "orders" && step === "test" ? { status: "failed", summary: "HTTP 409" } : {})));
    const table = page.getByRole("group", { name: "4 parallel branches" });
    expect(await table.locator(".mm-group-label").allTextContents()).toEqual(items);
    expect(await table.locator(".mm-group-column > span:last-child").allTextContents()).toEqual(["Move", "Test"]);
    expect(await table.locator(".mm-group-column").getByRole("img", { name: "Task" }).count()).toBe(2);
    expect(await table.locator("[data-node]").count()).toBe(8);
    // 갈래마다 두 개씩이던 간선이 표로 들어가고 나오는 하나씩이 된다
    expect(await page.locator(".mm-edges path").count()).toBe(2);
    await page.getByRole("button", { name: /Test orders · failed/ }).click();
    await page.locator(".mm-detail").getByText("HTTP 409").waitFor();
    expect(await table.locator("[data-node]:not(.dim)").evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.node)))
      .toEqual(["move-orders", "test-orders"]);
    expect(await page.locator(".mm-edges path.hot").count()).toBe(1);
    await page.close();
  });

  it("folds finished branches of a long table, keeps the fold across refreshes and shows a folded task when it is opened", async () => {
    const names = Array.from({ length: 14 }, (_, i) => `item${i}`);
    const run = (done: number) => withEnds(branches(names, (name) => Number(name.slice(4)) < done ? {} : { status: "pending", segments: [] }));
    const page = await open(1280, 750, run(5));
    const rows = page.locator(".mm-group-label");
    expect(await rows.count()).toBe(9);
    await page.getByRole("button", { name: "Show 5 finished" }).click();
    expect(await rows.count()).toBe(14);
    await refresh(page, run(6));
    expect(await rows.count()).toBe(14);
    await page.getByRole("button", { name: "Hide finished" }).click();
    expect(await rows.count()).toBe(8);
    await page.getByRole("searchbox", { name: "Find node" }).fill("Test item2");
    await page.getByRole("searchbox", { name: "Find node" }).press("Enter");
    await page.locator('[data-node="test-item2"].sel').waitFor();
    expect(await rows.count()).toBe(9);
    await page.close();
  });

  it("keeps the viewed task in place when tasks are added above it, and marks and highlights the additions", async () => {
    const chain = Array.from({ length: 24 }, (_, i) => node(`c${i}`, i ? [`c${i - 1}`] : []));
    const data = { ...serial, nodes: chain };
    const page = await open(420, 700, data);
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    await waitForDirection(page, "down");
    const canvas = page.locator(".mm-scroll");
    await canvas.evaluate((el) => { el.scrollTop = 900; });
    const top = () => page.locator('[data-node="c14"]').evaluate((el) => Math.round(el.getBoundingClientRect().top));
    const before = await top();
    const added = ["n0", "n1"].map((id, i) => node(id, [i ? "n0" : "c1"], { origin: 1, status: "pending", segments: [] }));
    await refresh(page, {
      ...data,
      nodes: [...chain.map((n) => n.id === "c2" ? { ...n, needs: ["n1"] } : n), ...added],
      patches: [{ t: 12, ops: ["add", "add"], added: ["n0", "n1"], removed: [] }],
    });
    await page.locator('[data-node="n1"] .mm-new').waitFor({ state: "attached" });
    expect(Math.abs(await top() - before)).toBeLessThanOrEqual(1);
    await page.getByRole("combobox", { name: "Graph edits" }).selectOption({ label: "12.0s: +2" });
    expect(await page.locator("[data-node]:not(.dim)").count()).toBe(2);
    await expect.poll(() => inView(page, "n0")).toBe(true);
    await page.locator('[data-node="n0"]').click();
    expect(await page.getByRole("combobox", { name: "Graph edits" }).inputValue()).toBe("");
    await page.close();
  });

  it("keeps the place when an update arrives before the browser reports the last scroll", async () => {
    const chain = Array.from({ length: 24 }, (_, i) => node(`c${i}`, i ? [`c${i - 1}`] : []));
    const page = await openWithLateResize(420, 700, { ...serial, nodes: chain });
    await page.waitForTimeout(400); // 본문 폭을 잰 뒤에 그래프를 처음 연다
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    await waitForDirection(page, "down");
    const next = { ...serial, nodes: [...chain.map((n) => n.id === "c2" ? { ...n, needs: ["n0"] } : n), node("n0", ["c1"], { origin: 1 })] };
    const moved = await page.evaluate(async (data) => {
      const { mshrMap } = window as unknown as { mshrMap: { mount(el: Element, data: MapData): void } };
      const top = () => document.querySelector('[data-node="c14"]')!.getBoundingClientRect().top;
      // scroll 이벤트는 다음 프레임에 온다. 그 전에 새 데이터를 그린다.
      document.querySelector(".mm-scroll")!.scrollTop = 900;
      const before = top();
      mshrMap.mount(document.getElementById("app")!, data);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Math.abs(top() - before);
    }, next);
    expect(moved).toBeLessThanOrEqual(1);
    await page.close();
  });

  it("highlights the tasks of a status across views until they all leave it", async () => {
    const data = withEnds(branches(items, (name) => name === "cart" ? { status: "running" } : {}));
    const page = await open(1280, 750, data);
    const lit = (row: string) => page.locator(`${row}:not(.dim)`).count();
    const key = page.getByRole("button", { name: "2 running" });
    await key.click();
    expect(await lit("[data-node]")).toBe(2);
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    expect(await lit(".mm-tl-row")).toBe(2);
    expect(await key.getAttribute("aria-pressed")).toBe("true");
    await refresh(page, withEnds(branches(items)));
    expect(await lit(".mm-tl-row")).toBe(10);
    await page.close();
  });

  it("moves the map by dragging its background without selecting a task", async () => {
    const page = await open(420, 700, { ...serial, nodes: Array.from({ length: 24 }, (_, i) => node(`c${i}`, i ? [`c${i - 1}`] : [])) });
    await page.getByRole("button", { name: "Graph", exact: true }).click();
    const canvas = page.locator(".mm-scroll");
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + 12, box.y + 250);
    await page.mouse.down();
    await page.mouse.move(box.x + 12, box.y + 100, { steps: 3 });
    await page.mouse.up();
    await expect.poll(() => canvas.evaluate((el) => Math.round(el.scrollTop))).toBe(150);
    await page.mouse.move(box.x + 12, box.y + 200);
    expect(await canvas.evaluate((el) => Math.round(el.scrollTop))).toBe(150);
    expect(await page.locator("[data-node].sel").count()).toBe(0);
    await page.close();
  });
});

describe("returning from task details", () => {
  it.each([1060, 390])("focuses and reveals a distant timeline dependency on close at %ipx", async (width) => {
    const page = await open(width, 650, { ...serial, nodes: [
      ...Array.from({ length: 29 }, (_, i) => node(String(i), [])),
      node("last", ["0"]),
    ] });
    await page.getByRole("button", { name: "Timeline", exact: true }).click();
    const rows = page.locator(".mm-tl-row");
    await rows.first().press("Enter");
    if (width < 900) await page.locator(".mm-preview").press("Enter");
    const detail = page.locator(".mm-detail:visible");
    await detail.getByRole("button", { name: /Step LAST.*done/ }).press("Enter");
    await detail.getByRole("heading", { name: "Step LAST", exact: true }).waitFor();
    if (width < 900) {
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "hidden" });
    }
    await page.keyboard.press("Escape");
    await page.locator(".mm-detail").waitFor({ state: "detached" });
    const result = await rows.last().evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return { focused: document.activeElement === el, visible: top >= 0 && bottom <= innerHeight + 1 };
    });
    expect(result).toEqual({ focused: true, visible: true });
    await page.close();
  });
});

describe("shared task titles", () => {
  it("distinguishes expanded tasks across views and dependency links without repeating their IDs", async () => {
    const title = "Test browser";
    const page = await open(1280, 750, { ...serial, nodes: [
      node("check-chrome", [], { title }), node("check-safari", [], { title }),
      node("report", ["check-chrome", "check-safari"], { title: "Report results" }),
      node("legacy", [], { title: undefined }), node("other", [], { title: "legacy" }),
    ] });
    const pair = ["check-chrome · Test browser", "check-safari · Test browser"];
    const tab = (name: string) => page.getByRole("button", { name, exact: true }).click();
    expect(await page.locator(".mm-node-title").allTextContents()).toEqual([...pair, "Report results", "legacy", "other · legacy"]);
    const find = page.getByRole("searchbox", { name: "Find node" });
    await find.fill(title);
    expect(await page.locator(".mm-find [role=status]").innerText()).toBe("2 matches");
    await find.fill("check-safari");
    expect(await page.locator(".mm-find [role=status]").innerText()).toBe("1 match");
    await page.locator('[data-node="report"]').press("Enter");
    expect(await page.locator(".mm-dependencies .mm-row-text > span").allTextContents()).toEqual(pair);
    await tab("Overview");
    expect(await page.locator(".mm-row strong").allTextContents()).toEqual(expect.arrayContaining(pair));
    await tab("Timeline");
    expect(await page.locator(".mm-tl-label strong").allTextContents()).toEqual(expect.arrayContaining(pair));
    for (const name of pair) expect(await page.getByRole("button", { name: `${name} · Task · done`, exact: true }).count()).toBe(1);
    await page.close();
  });

  describe("agents and messages", () => {
    const agent = (id: string, start: number) => node(id, [], {
      kind: "agent", status: "claimed", claimedBy: "codex subagent", route: { kind: "lead" }, owner: "lead agent",
      segments: [{ kind: "work", start, status: "running", by: "codex subagent", client: "codex" }],
    });
    const party = (id: string) => ({ kind: "agent" as const, node: id });
    const swarm: MapData = { ...serial, pace: "fast", nodes: [agent("x", 1), agent("y", 2), agent("z", 3)], messages: [
      { id: "1", t: 5, from: party("x"), to: [party("y")], text: "Which port?", answer: { t: 6, by: party("y"), text: "8080" } },
      { id: "2", t: 7, from: party("y"), to: [party("x")], text: "Which host?", waitingOn: party("x"), waits: "y" },
      { id: "3", t: 8, from: party("z"), to: [{ kind: "user" }], text: "Ship it today?", waitingOn: { kind: "user" }, waits: "z" },
    ] };

    it("lists working agents beside the graph, those who need the user first, and gives the place to the details", async () => {
      const page = await open(1200, 700, swarm);
      const crew = page.locator(".mm-crew");
      expect(await crew.locator(".mm-row strong").allInnerTexts()).toEqual(["Step Z", "Step Y", "Step X"]);
      expect(await crew.locator(".mm-row").allInnerTexts()).toEqual([
        expect.stringContaining("waiting for your answer"), expect.stringContaining("waiting for Step X"), expect.stringContaining("working"),
      ]);
      expect(await crew.locator(".mm-message-list li > .mm-text").allInnerTexts()).toEqual(["Ship it today?", "Which host?", "Which port?"]);
      expect(await crew.locator(".mm-answer").innerText()).toBe("8080");
      expect(await page.locator('[data-node="y"]').innerText()).toContain("needs answer");
      await crew.locator(".mm-row").first().click();
      await page.locator("aside.mm-detail").getByText("Ship it today?").waitFor();
      expect(await crew.count()).toBe(0);
      await page.keyboard.press("Escape");
      await crew.waitFor();
      await page.close();
    });

    it("closes the details with Escape right after an agent opened them, before the graph hears of its new width", async () => {
      const page = await openWithLateResize(1200, 700, swarm);
      await page.waitForTimeout(400);
      await page.locator(".mm-crew .mm-row").first().click();
      await page.locator("aside.mm-detail").waitFor();
      expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.node)).toBe("z");
      await page.keyboard.press("Escape");
      await page.locator(".mm-crew").waitFor();
      await page.close();
    });

    it("tells the user to answer the lead from every view, also on a narrow screen", async () => {
      const page = await open(400, 700, swarm);
      for (const view of ["Overview", "Graph", "Timeline"]) {
        await page.getByRole("button", { name: view, exact: true }).click();
        expect(await page.locator(".mm-todo-ask").innerText()).toMatch(/Ship it today\?\s+Reply to the lead/);
      }
      await page.getByRole("button", { name: "Overview", exact: true }).click();
      expect(await page.locator(".mm-message-list li").count()).toBe(2);
      await page.locator(".mm-messages .mm-more").click();
      expect(await page.locator(".mm-message-list li").count()).toBe(3);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.close();
    });

    describe("answering on the screen", () => {
      const asking: MapData = { ...swarm, planId: "p", nodes: [...swarm.nodes, node("up", [], { summary: "Built v2" }), node("ok", ["up"], { kind: "approval", text: "Publish?", status: "ready", ask: "ask-1", segments: [] })],
        messages: [...swarm.messages!.slice(0, 2), { ...swarm.messages![2]!, context: "The build is ready.", options: ["Today", "Tomorrow"], recommended: 1 }] };
      /** reply: 서버의 답. 보낸 답은 window.sent에 쌓인다. */
      async function answering(width: number, height: number, reply: object = { ok: true, note: "Sent." }, data = asking) {
        const page = await browser.newPage({ viewport: { width, height } });
        await page.setContent(renderMapHtml(data).replace(".textContent));</script>", `.textContent), window.controls = { onReply: async (r) => { (window.sent ??= []).push(r); return ${JSON.stringify(reply)}; } });</script>`));
        return page;
      }
      const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent?: object[] }).sent ?? []);

      it("shows what the agent wrote, keeps the rest folded, and sends the picked option", async () => {
        const page = await answering(1200, 900);
        const item = page.locator('.mm-for-you [data-for="z"]');
        expect(await item.locator(".mm-context").innerText()).toBe("The build is ready.");
        expect(await item.locator("details").getAttribute("open")).toBeNull();
        expect(await item.getByRole("button", { name: "Send" }).isDisabled()).toBe(true);
        await item.getByRole("button", { name: /Tomorrow/ }).click();
        await page.locator('[data-node="x"]').click();
        await page.keyboard.press("Escape");
        expect(await item.locator("textarea").inputValue()).toBe("Tomorrow");
        await item.locator("textarea").press("Control+Enter");
        await page.locator(".mm-reply-note").getByText("Sent.").waitFor();
        expect(await sent(page)).toEqual([{ kind: "answer", message: "3", text: "Tomorrow" }]);
        await page.close();
      });

      it("shows the results before an approval and asks why before a rejection", async () => {
        const page = await answering(1200, 900);
        const item = page.locator('.mm-for-you [data-for="ok"]');
        expect(await item.innerText()).toContain("Built v2");
        await item.getByRole("button", { name: "Reject" }).click();
        await item.getByRole("alert").waitFor();
        expect(await sent(page)).toEqual([]);
        await item.locator("textarea").fill("not yet");
        await item.getByRole("button", { name: "Reject" }).click();
        expect(await sent(page)).toEqual([{ kind: "reject", node: "ok", ask: "ask-1", text: "not yet" }]);
        await page.close();
      });

      it("approves only with a choice, and sends it apart from the comment", async () => {
        const page = await answering(1200, 900, undefined, {
          ...asking, nodes: asking.nodes.map((n) => (n.id === "ok" ? { ...n, text: "Which?", options: [{ value: "side", text: "**Sidebar** on the left" }, { value: "tabs", text: "Tabs on top" }], recommend: "tabs" } : n)),
        });
        const item = page.locator('.mm-for-you [data-for="ok"]');
        const approve = item.getByRole("button", { name: "Approve" });
        expect(await approve.isDisabled()).toBe(true);
        expect(await item.getByRole("button", { name: /Recommended/ }).innerText()).toContain("Tabs on top");
        await item.getByRole("button", { name: "Sidebar on the left" }).click();
        await page.locator('[data-node="ok"]').click();
        expect(await page.locator(".mm-detail-approval").getByRole("button", { name: "Sidebar on the left" }).getAttribute("aria-pressed")).toBe("true");
        await page.keyboard.press("Escape");
        await item.locator("textarea").fill("but narrow");
        await approve.click();
        expect(await sent(page)).toEqual([{ kind: "approve", node: "ok", ask: "ask-1", text: "but narrow", choice: "side" }]);
        await page.close();
      });

      it("keeps the text when sending fails", async () => {
        const page = await answering(1200, 900, { ok: false, note: "Could not send this. Try again." });
        const item = page.locator('.mm-for-you [data-for="z"]');
        await item.locator("textarea").fill("Friday");
        await item.getByRole("button", { name: "Send" }).click();
        expect(await item.getByRole("alert").innerText()).toContain("Could not send");
        expect(await item.locator("textarea").inputValue()).toBe("Friday");
        await page.close();
      });

      it.each([
        { message: {}, note: "Sent." },
        { message: undefined, note: "Recorded. If the lead agent has stopped, tell it to continue." },
      ])("tells the lead in an app that can ($note)", async ({ message, note }) => {
        const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
        await page.setContent("<!doctype html><body>");
        await page.evaluate(({ html, map, message }) => {
          const calls: { method: string; params: { name?: string } }[] = ((window as unknown as { calls: unknown }).calls = []) as never;
          const frame = document.createElement("iframe");
          frame.style.cssText = "width:400px;height:780px";
          window.addEventListener("message", (e) => {
            const { id, method, params } = e.data;
            if (id === undefined) return;
            calls.push({ method, params });
            const shown = { cwd: "/p", graph: "", live: true, map };
            const result = method === "ui/initialize" ? { hostContext: {}, hostCapabilities: { message } }
              : params?.name === "mshr_map_reply" ? { structuredContent: { reply: "recorded" } } : { structuredContent: shown };
            frame.contentWindow!.postMessage({ jsonrpc: "2.0", id, result }, "*");
            if (method === "ui/initialize") frame.contentWindow!.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { cwd: "/p", graph: "" } } }, "*");
          });
          frame.srcdoc = html;
          document.body.append(frame);
        }, { html: mapViewHtml("test"), map: asking, message });
        const panel = page.frameLocator("iframe");
        await panel.locator('[data-for="ok"]').getByRole("button", { name: "Approve" }).click();
        await panel.getByRole("status").getByText(note, { exact: true }).waitFor();
        const calls = await page.evaluate(() => (window as unknown as { calls: { method: string; params: any }[] }).calls);
        expect(calls.find((c) => c.params?.name === "mshr_map_reply")!.params.arguments)
          .toEqual({ cwd: "/p", graph: "", plan: "p", reply: { kind: "approve", node: "ok", ask: "ask-1", text: "" } });
        expect(calls.filter((c) => c.method === "ui/message").map((c) => c.params.content[0].text))
          .toEqual(message ? [expect.stringContaining('I approved "Publish?".')] : []);
        await page.close();
      });

      it("shows formatted text and pictures to choose from, and never runs what the text contains", async () => {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        const requests: string[] = [];
        page.on("request", (r) => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
        const written: MapData = { ...asking, messages: [{ ...asking.messages![2]!, text: "Which **card**?",
          context: "| a | b |\n|---|---|\n| 1 | `2` |\n\n<img src=x onerror='window.hacked=1'> [docs](https://example.com/d) [bad](javascript:alert(1)) ![far](https://example.com/far.png)\n\n![gone](gone.png)",
          options: ["![](a.png) **Compact**", "Wide"], recommended: 0 }] };
        const svg = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"/>').toString("base64");
        await page.setContent(renderMapHtml(written, { "a.png": svg })
          .replace("mshrMap.embedded(", "window.controls = Object.assign({ onReply: async (r) => { (window.sent ??= []).push(r); return { ok: true, note: 'Sent.' }; } }, mshrMap.embedded(").replace("));</script>", ")));</script>"));
        const item = page.locator('.mm-for-you [data-for="z"]');
        expect(await item.locator(".mm-question strong").innerText()).toBe("card");
        // 답장 칸이 옆에 있는 동안에는 할 일 줄에 같은 물음을 다시 적지 않는다.
        expect(await page.locator(".mm-todo-ask").count()).toBe(0);
        await page.locator('[data-node="x"]').click();
        expect(await page.locator(".mm-todo-ask .mm-todo-name").innerText()).toBe("Which card?");
        await page.keyboard.press("Escape");
        expect(await item.locator("td").allInnerTexts()).toEqual(["1", "2"]);
        expect(await item.locator("a").evaluateAll((els) => els.map((el) => el.getAttribute("href")))).toEqual(["https://example.com/d", "https://example.com/far.png"]);
        await item.getByText("Image not available · gone").waitFor();
        expect(await item.innerText()).toContain("<img src=x");
        expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();

        const picture = item.locator(".mm-option .mm-image");
        await picture.click();
        await page.locator("dialog.mm-zoom[open] img").waitFor();
        await page.keyboard.press("Escape");
        await page.locator("dialog.mm-zoom").waitFor({ state: "detached" });
        expect(await item.locator("textarea").inputValue()).toBe("");
        await item.getByRole("button", { name: /Compact/ }).click();
        await item.getByRole("button", { name: "Send" }).click();
        await page.locator(".mm-reply-note").waitFor();
        expect(await sent(page)).toEqual([{ kind: "answer", message: "3", text: "a.png Compact" }]);
        expect(requests).toEqual([]);
        await page.close();
      });

      it("jumps to the box from any view on a narrow screen", async () => {
        const page = await answering(400, 700);
        await page.getByRole("button", { name: "Graph", exact: true }).click();
        await page.locator(".mm-todo-ask").click();
        const box = page.locator('.mm-for-you [data-for="z"] textarea');
        await box.waitFor();
        expect(await box.evaluate((el) => el === document.activeElement)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.close();
      });
    });

    it("counts the receivers of a message sent to everyone instead of squeezing in every name", async () => {
      const page = await open(1200, 700, { ...swarm, messages: [
        { id: "1", t: 5, from: { kind: "lead" }, to: [party("x"), party("y"), party("z")], text: "Freeze the API" },
      ] });
      const head = page.locator(".mm-crew .mm-message-head");
      expect(await head.innerText()).toMatch(/Lead\s*→\s*3 agents/);
      expect(await head.locator("[title]").last().getAttribute("title")).toBe("Step X, Step Y, Step Z");
      await page.close();
    });

    it("leaves the graph its full width when no agent has worked", async () => {
      const page = await open(1200, 700);
      expect(await page.locator(".mm-crew").count()).toBe(0);
      await page.close();
    });
  });
});
