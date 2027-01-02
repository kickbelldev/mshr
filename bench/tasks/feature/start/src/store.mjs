import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** The data file: { version: 1, orders: [{ id, date, lines: [{ sku, quantity }] }] } */
const VERSION = 1;

export function load(path) {
  if (!existsSync(path)) return { version: VERSION, orders: [] };
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (data.version !== VERSION) throw new Error(`unsupported data version: ${data.version}`);
  return data;
}

export function save(path, data) {
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

export function add(data, { date, lines }) {
  const order = { id: data.orders.length + 1, date, lines };
  return { order, data: { ...data, orders: [...data.orders, order] } };
}
