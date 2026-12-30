import { closeSync, openSync, readSync } from "node:fs";

/** 계속 늘어나는 글을 이어서 읽는다. 쓰는 쪽이 줄을 다 쓰기 전이면 남겨 뒀다가 다음에 읽는다. */
export class Lines {
  private at = 0;
  private rest = "";
  constructor(private path: string) {}

  /** 지난번 뒤로 새로 생긴 줄. 파일이 아직 없으면 빈 목록. */
  read(): string[] {
    let file: number;
    try {
      file = openSync(this.path, "r");
    } catch {
      return [];
    }
    const chunk = Buffer.alloc(1 << 16);
    const parts: Buffer[] = [];
    for (let n; (n = readSync(file, chunk, 0, chunk.length, this.at)) > 0; this.at += n) parts.push(Buffer.from(chunk.subarray(0, n)));
    closeSync(file);
    const lines = (this.rest + Buffer.concat(parts).toString("latin1")).split("\n");
    this.rest = lines.pop()!;
    // 여러 바이트 글자가 읽은 자리에서 끊길 수 있어 줄이 다 모인 뒤에 푼다.
    return lines.map((line) => Buffer.from(line, "latin1").toString("utf8"));
  }
}
