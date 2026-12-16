import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";

/** The buffer is reused. Consume each chunk before requesting the next one. */
export function* fileChunks(path: string): Generator<Buffer> {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let n: number;
    while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0) yield buffer.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function sha256File(path: string, prefix?: string | Buffer): string {
  const hash = createHash("sha256");
  if (prefix !== undefined) hash.update(prefix);
  for (const chunk of fileChunks(path)) hash.update(chunk);
  return hash.digest("hex");
}
