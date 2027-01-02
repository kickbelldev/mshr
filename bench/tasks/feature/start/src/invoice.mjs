import { product } from "./catalog.mjs";
import { totals } from "./pricing.mjs";

export const money = (cents) => `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

const WIDTH = 44;
const row = (left, right) => left + right.padStart(WIDTH - left.length);

/** An invoice as plain text, 44 characters wide. */
export function invoice(order) {
  const { lines, net, tax, total } = totals(order);
  return [
    row(`Invoice ${order.id}`, order.date),
    "-".repeat(WIDTH),
    ...lines.map((line) => row(`${line.quantity} x ${product(line.sku).name}`, money(line.net))),
    "-".repeat(WIDTH),
    row("Net", money(net)),
    row("Tax", money(tax)),
    row("Total", money(total)),
  ].join("\n");
}
