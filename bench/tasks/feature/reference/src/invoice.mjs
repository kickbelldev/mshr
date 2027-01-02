import { product } from "./catalog.mjs";
import { totals } from "./pricing.mjs";

export const money = (cents) => `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

const WIDTH = 44;
const row = (left, right) => left + right.padStart(WIDTH - left.length);

/** An invoice as plain text, 44 characters wide. */
export function invoice(order, orders) {
  const { lines, coupon, net, tax, total } = totals(order, orders);
  const isReturn = order.returns !== undefined;
  return [
    row(isReturn ? `Return ${order.id} for order ${order.returns}` : `Invoice ${order.id}`, order.date),
    "-".repeat(WIDTH),
    ...lines.flatMap((line, i) => [
      row(`${line.quantity} x ${product(line.sku).name}`, money(line.price * line.quantity * (isReturn ? -1 : 1))),
      ...(order.lines[i].discount ? [row(`  less ${order.lines[i].discount}%`, money(-line.discount))] : []),
    ]),
    "-".repeat(WIDTH),
    ...(coupon ? [row("Coupon", money(-coupon))] : []),
    row("Net", money(net)),
    row("Tax", money(tax)),
    row("Total", money(total)),
  ].join("\n");
}
