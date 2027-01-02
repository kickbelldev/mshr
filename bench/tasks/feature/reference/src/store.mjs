import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * The data file: { version: 2, orders: [{ id, date, lines: [{ sku, quantity, discount? }], coupon?, returns? }] }
 * discount is a percent, coupon is in cents, returns is the id of the order that a return belongs to.
 */
const VERSION = 2;

export function load(path) {
  if (!existsSync(path)) return { version: VERSION, orders: [] };
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (data.version === 1) return { ...data, version: VERSION, orders: data.orders.map((o) => ({ ...o, lines: merged(o.lines) })) };
  if (data.version !== VERSION) throw new Error(`unsupported data version: ${data.version}`);
  return data;
}

/** Version 1 could hold a product twice in one order. */
function merged(lines) {
  const bySku = new Map();
  for (const line of lines) {
    const first = bySku.get(line.sku);
    bySku.set(line.sku, first ? { ...first, quantity: first.quantity + line.quantity } : line);
  }
  return [...bySku.values()];
}

export function save(path, data) {
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

export function add(data, entry) {
  const order = { id: data.orders.length + 1, ...entry };
  return { order, data: { ...data, orders: [...data.orders, order] } };
}
