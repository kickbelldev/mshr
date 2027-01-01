import { closeSync, openSync, readSync, statSync } from "node:fs";

/** 파일의 크기. 아직 없거나 읽을 수 없으면 0. */
export function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** 마지막으로 쓴 시각. 없으면 0. */
export function changedAt(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** 계속 늘어나는 글을 이어서 읽는다. 쓰는 쪽이 줄을 다 쓰기 전이면 남겨 뒀다가 다음에 읽는다. */
export class Lines {
  private rest = "";
  /** 줄의 가운데에서 시작했으면 그 줄은 버린다. */
  private torn: boolean;
  /** at: 여기서부터 읽는다. */
  constructor(private path: string, private at = 0) {
    this.torn = at > 0;
  }

  /** 지난번 뒤로 새로 생긴 줄. 파일이 아직 없으면 빈 목록. */
  read(): string[] {
    // 멈춘 일의 기록까지 몇 초마다 묻는다. 늘지 않았으면 열지 않는다.
    if (sizeOf(this.path) <= this.at) return [];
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
    if (this.torn && lines.length) {
      lines.shift();
      this.torn = false;
    }
    // 여러 바이트 글자가 읽은 자리에서 끊길 수 있어 줄이 다 모인 뒤에 푼다.
    return lines.map((line) => Buffer.from(line, "latin1").toString("utf8"));
  }
}
