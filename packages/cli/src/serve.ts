import type { Store } from "@mshr/core";
import { MAP_DATA_TOOL, MAP_IMAGE_TOOL, MAP_REPLY_TOOL, mapServedHtml } from "@mshr/ui";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Replier } from "./map-reply.js";
import { createInProcessMapReader, mcpHandler } from "./mcp.js";

/**
 * msh map --serve: 브라우저에서 여는, 답할 수 있는 지도.
 *
 * 화면의 답은 사용자가 직접 한 것으로 기록되므로 다른 사람이나 다른 웹페이지가 부르지 못하게 한다.
 * - 이 컴퓨터(127.0.0.1)에서만 듣는다.
 * - 주소의 # 뒤에 있는 열쇠가 있어야 읽고 답할 수 있다. 브라우저는 # 뒤를 서버나 다른 사이트에 보내지 않는다.
 * - Host가 이 컴퓨터가 아니면(DNS 바꿔치기), Origin이 이 페이지가 아니면 거절하고, 다른 페이지의 틀 안에서 열리지 않게 한다.
 * 같은 사용자로 도는 프로그램까지 막지는 못한다. 그런 프로그램은 기록 파일도 직접 쓸 수 있다.
 *
 * 프로젝트와 그래프는 열 때 정한 것 하나뿐이고, 요청이 바꿀 수 없다.
 */
const SCREEN_TOOLS: unknown[] = [MAP_DATA_TOOL, MAP_IMAGE_TOOL, MAP_REPLY_TOOL];
const MAX_BODY = 64 * 1024;

const digest = (text: string) => createHash("sha256").update(text).digest();

export interface ServedMap { url: string; server: Server; close(): Promise<void> }

export async function serveMap(store: Store, version: string, reply: Replier, idle?: { ms: number; stop: () => void }): Promise<ServedMap> {
  const key = randomBytes(24).toString("base64url");
  const expected = digest(`Bearer ${key}`);
  const fixed = { cwd: store.root, graph: store.graph ?? "" };
  const handler = mcpHandler({
    version, reply, readMap: createInProcessMapReader(),
    run: async () => ({ code: 1, stdout: "", stderr: "not available here" }),
  });
  const page = mapServedHtml(version);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    clearTimeout(timer);
    if (idle) timer = setTimeout(idle.stop, idle.ms).unref();
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, {
        "content-type": type,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
        "cross-origin-resource-policy": "same-origin",
        "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
      res.end(body);
    };
    const refuse = (status: number, why: string) => send(status, "text/plain; charset=utf-8", why);
    const host = req.headers.host ?? "";
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)) return refuse(403, "unknown host");
    if (req.method === "GET" && req.url === "/") return send(200, "text/html; charset=utf-8", page);
    if (req.url !== "/call") return refuse(404, "not found");
    if (req.method !== "POST") return refuse(405, "POST only");
    if (req.headers.origin !== `http://${host}`) return refuse(403, "unknown origin");
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), expected)) return refuse(401, "open the address msh map --serve printed");
    touch();

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      if ((size += chunk.length) > MAX_BODY) return refuse(413, "too large");
      chunks.push(chunk);
    }
    let body: { name?: unknown; arguments?: object } | null;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body;
    } catch {
      return refuse(400, "not JSON");
    }
    if (!SCREEN_TOOLS.includes(body?.name)) return refuse(404, "unknown tool");
    const answer = await handler({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: body!.name, arguments: { ...body!.arguments, ...fixed } } });
    const result = answer!.result as { structuredContent?: { projects?: string[] } };
    // 다른 프로젝트로 옮겨 갈 수 없으므로 고르는 목록도 주지 않는다.
    if (result.structuredContent) delete result.structuredContent.projects;
    send(200, "application/json", JSON.stringify(result));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((ready, failed) => server.once("error", failed).listen(0, "127.0.0.1", ready));
  touch();
  return {
    server,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/#${key}`,
    close: () => new Promise((done) => {
      clearTimeout(timer);
      server.close(() => done());
      server.closeAllConnections();
    }),
  };
}
