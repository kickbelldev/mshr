export function parse(text, { delimiter = ",", header = false } = {}) {
  if (text.startsWith("\uFEFF")) text = text.slice(1);
  const fail = (message, line) => Object.assign(new SyntaxError(`${message} (line ${line})`), { line });
  const rows = [];
  const starts = [];
  let i = 0;
  let line = 1;
  const eol = () => (text[i] === "\r" ? (text[i + 1] === "\n" ? 2 : 1) : text[i] === "\n" ? 1 : 0);
  while (i < text.length) {
    if (eol()) {
      i += eol();
      line++;
      continue;
    }
    const row = [];
    starts.push(line);
    for (;;) {
      let field = "";
      if (text[i] === '"') {
        const opened = line;
        i++;
        for (;;) {
          if (i >= text.length) throw fail("quoted field never closes", opened);
          if (text[i] === '"') {
            if (text[i + 1] !== '"') break;
            field += '"';
            i += 2;
          } else if (eol()) {
            field += text.slice(i, i + eol());
            i += eol();
            line++;
          } else field += text[i++];
        }
        i++;
        if (i < text.length && !text.startsWith(delimiter, i) && !eol()) throw fail("unexpected character after a quoted field", line);
      } else {
        while (i < text.length && !text.startsWith(delimiter, i) && !eol()) field += text[i++];
      }
      row.push(field);
      if (i < text.length && text.startsWith(delimiter, i)) {
        i += delimiter.length;
        continue;
      }
      if (i < text.length) {
        i += eol();
        line++;
      }
      break;
    }
    rows.push(row);
  }
  if (!header) return rows;
  const seen = new Map();
  const names = (rows[0] ?? []).map((name) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name}_${n}`;
  });
  return rows.slice(1).map((row, k) => {
    if (row.length > names.length) throw fail("more fields than names", starts[k + 1]);
    return Object.fromEntries(names.map((name, c) => [name, row[c] ?? ""]));
  });
}

export function stringify(rows, { delimiter = "," } = {}) {
  const write = (value) => {
    const text = value === null || value === undefined ? "" : String(value);
    return text.includes(delimiter) || /["\r\n]|^ | $/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return rows.map((row) => (row.length === 1 && write(row[0]) === "" ? '""' : row.map(write).join(delimiter))).join("\r\n");
}
