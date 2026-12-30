/** 표 파일(csv, tsv)의 칸들. 따옴표 안의 쉼표와 줄바꿈은 글자다 (RFC 4180). */
export function rowsOf(text: string, tabs: boolean): string[][] {
  const by = tabs ? "\t" : separatorOf(text);
  const rows: string[][] = [];
  let [row, cell, quoted]: [string[], string, boolean] = [[], "", false];
  const end = () => {
    row.push(cell);
    // 빈 줄은 칸이 하나도 없는 것이다.
    if (row.length > 1 || cell) rows.push(row);
    [row, cell] = [[], ""];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === by) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") end();
    else if (c !== "\r" || text[i + 1] !== "\n") cell += c;
  }
  if (cell || row.length) end();
  const wide = rows.reduce((most, { length }) => Math.max(most, length), 0);
  return rows.map((row) => [...row, ...Array<string>(wide - row.length).fill("")]);
}

/** 쉼표를 소수점으로 쓰는 나라의 표는 쌍반점으로 나눈다. */
function separatorOf(text: string): string {
  const first = text.split("\n", 1)[0]!.replace(/"[^"]*"/g, "");
  const count = (by: string) => first.split(by).length;
  return [",", ";", "\t"].reduce((best, by) => (count(by) > count(best) ? by : best));
}
