import { readFileSync, statSync } from "node:fs";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { MapData } from "@mshr/core";
import { mapImages } from "@mshr/ui";

/** 그림 하나의 크기 한도. MCP 호스트를 거쳐 한 메시지로 간다. */
export const IMAGE_LIMIT = 5 * 1024 * 1024;
/** 한 장짜리 HTML에 싣는 그림을 모두 합친 한도. */
const EMBED_LIMIT = 30 * 1024 * 1024;

/** 확장자가 아니라 내용으로 정한다: 그림이 아닌 파일은 어떤 이름이어도 내주지 않는다. */
function imageType(bytes: Buffer, path: string): string | undefined {
  const head = bytes.subarray(0, 12).toString("latin1");
  if (head.startsWith("\x89PNG\r\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
  // <img>로만 보이므로 SVG 안의 스크립트는 돌지 않는다.
  if (extname(path).toLowerCase() === ".svg" && /^\uFEFF?\s*(?:<\?xml|<!--|<!doctype svg|<svg)/i.test(bytes.subarray(0, 200).toString("utf8"))) return "image/svg+xml";
  return undefined;
}

function pathOf(root: string, src: string): string {
  if (/^file:\/\//i.test(src)) return fileURLToPath(src);
  const path = resolve(root, src);
  return src.includes("%") && !statSync(path, { throwIfNoEntry: false }) ? resolve(root, decodeURIComponent(src)) : path;
}

/**
 * 지도의 글에 든 그림을 data: 주소로 읽는다. 상대 경로는 프로젝트 루트가 기준이다.
 * 글이 가리키지 않는 파일, 그림이 아닌 파일, 너무 큰 파일이면 undefined.
 */
export function readMapImage(root: string, map: MapData, src: string): string | undefined {
  if (!mapImages(map).has(src)) return undefined;
  return readImage(root, src);
}

function readImage(root: string, src: string): string | undefined {
  try {
    const path = pathOf(root, src);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > IMAGE_LIMIT) return undefined;
    const bytes = readFileSync(path);
    const type = imageType(bytes, path);
    return type && `data:${type};base64,${bytes.toString("base64")}`;
  } catch {
    return undefined;
  }
}

/** msh map의 HTML에 함께 실을 그림. */
export function embedImages(root: string, map: MapData): Record<string, string> {
  const images: Record<string, string> = {};
  let size = 0;
  for (const src of mapImages(map)) {
    const url = readImage(root, src);
    if (!url || size + url.length > EMBED_LIMIT) continue;
    size += url.length;
    images[src] = url;
  }
  return images;
}
