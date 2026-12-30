/** 그림 파일의 크기. 앱이 그림을 읽기 전에 자리를 잡아 둘 수 있게 머리만 보고 안다. 모르면 undefined. */
export function sizeOf(data: Buffer): [width: number, height: number] | undefined {
  try {
    if (data.readUInt32BE(0) === 0x89504e47) return [data.readUInt32BE(16), data.readUInt32BE(20)];
    const head = data.toString("latin1", 0, 16);
    if (head.startsWith("GIF8")) return [data.readUInt16LE(6), data.readUInt16LE(8)];
    if (head.startsWith("BM")) return [data.readInt32LE(18), Math.abs(data.readInt32LE(22))];
    if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return webp(data, head.slice(12));
    if (data.readUInt16BE(0) === 0xffd8) return jpeg(data);
    return svg(data.toString("utf8", 0, 4096));
  } catch {
    return undefined;
  }
}

function webp(data: Buffer, kind: string): [number, number] | undefined {
  if (kind === "VP8X") return [data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1];
  if (kind === "VP8L") {
    const bits = data.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
  }
  return kind === "VP8 " ? [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff] : undefined;
}

function jpeg(data: Buffer): [number, number] | undefined {
  for (let at = 2; at < data.length;) {
    const mark = data.readUInt16BE(at);
    // 그림의 크기는 SOF에 있다. C4, C8, CC는 다른 표다.
    if (mark >= 0xffc0 && mark <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(mark)) return [data.readUInt16BE(at + 7), data.readUInt16BE(at + 5)];
    at += 2 + data.readUInt16BE(at + 2);
  }
  return undefined;
}

function svg(text: string): [number, number] | undefined {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return undefined;
  const side = (name: string) => Number(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`).exec(tag)?.[1]);
  const [width, height] = [side("width"), side("height")];
  if (width && height) return [width, height];
  const box = /\sviewBox\s*=\s*["']([^"']+)["']/.exec(tag)?.[1]?.trim().split(/[\s,]+/).map(Number);
  return box?.[2] && box[3] ? [box[2], box[3]] : undefined;
}
