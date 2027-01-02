const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const own = (o, k) => o !== null && o !== undefined && Object.hasOwn(Object(o), k);

function parse(text) {
  const root = { body: [] };
  const open = [];
  let into = root.body;
  let at = 0;
  const lineAt = (i) => text.slice(0, i).split("\n").length;
  const tags = /\{\{\{([^{}]*)\}\}\}|\{\{([^{}]*)\}\}/g;
  for (let m; (m = tags.exec(text)); ) {
    const fail = (why, line = lineAt(m.index)) => Object.assign(new SyntaxError(`${why} (line ${line})`), { line });
    const inner = (m[1] ?? m[2]).trim();
    if (!inner) throw fail("empty tag");
    const block = m[2] !== undefined && (/^[#/]/.test(inner) || inner === "else");
    let end = tags.lastIndex;
    let before = text.slice(at, m.index);
    if (block) {
      const start = text.lastIndexOf("\n", m.index - 1) + 1;
      const after = /^[ \t]*(?:\r?\n|$)/.exec(text.slice(end));
      if ((m.index === 0 || /^[ \t]*$/.test(text.slice(start, m.index))) && start >= at && after) {
        before = text.slice(at, start);
        end += after[0].length;
      }
    }
    if (before) into.push(before);
    at = tags.lastIndex = end;
    if (!block) into.push({ path: inner, raw: m[1] !== undefined });
    else if (inner === "else") {
      const top = open.at(-1);
      if (!top || top.node.otherwise) throw fail("unexpected else");
      into = top.node.otherwise = [];
    } else if (inner[0] === "#") {
      const b = /^#(if|each)\s+(\S+)$/.exec(inner);
      if (!b) throw fail("unknown block");
      const node = { kind: b[1], path: b[2], body: [] };
      into.push(node);
      open.push({ node, into, line: lineAt(m.index) });
      into = node.body;
    } else {
      const top = open.pop();
      if (!top || inner.slice(1).trim() !== top.node.kind) throw fail("closing tag doesn't match");
      into = top.into;
    }
  }
  if (open.length) {
    const { line } = open.at(-1);
    throw Object.assign(new SyntaxError(`block never closed (line ${line})`), { line });
  }
  if (at < text.length) into.push(text.slice(at));
  return root.body;
}

function look(path, scopes) {
  let level = scopes.length - 1;
  while (path.startsWith("../")) {
    path = path.slice(3);
    level--;
  }
  if (level < 0) return undefined;
  if (path === "@index" || path === "@first" || path === "@last") return scopes[level].info?.[path];
  const [first, ...rest] = path.split(".");
  let value;
  if (first === "this") value = scopes[level].value;
  else {
    while (level >= 0 && !own(scopes[level].value, first)) level--;
    if (level < 0) return undefined;
    value = Object(scopes[level].value)[first];
  }
  for (const key of rest) {
    if (!own(value, key)) return undefined;
    value = Object(value)[key];
  }
  return value;
}

const truthy = (v) => !(v === false || v === 0 || v === "" || v === null || v === undefined || (Array.isArray(v) && !v.length));

function write(body, scopes) {
  return body.map((node) => {
    if (typeof node === "string") return node;
    const value = look(node.path, scopes);
    if (!node.kind) {
      const text = value === null || value === undefined ? "" : String(value);
      return node.raw ? text : text.replace(/[&<>"']/g, (c) => ESCAPES[c]);
    }
    if (node.kind === "if") return write(truthy(value) ? node.body : node.otherwise ?? [], scopes);
    if (!Array.isArray(value) || !value.length) return write(node.otherwise ?? [], scopes);
    return value.map((item, i) => write(node.body, [...scopes, { value: item, info: { "@index": i, "@first": i === 0, "@last": i === value.length - 1 } }])).join("");
  }).join("");
}

export const render = (text, data) => write(parse(text), [{ value: data }]);
