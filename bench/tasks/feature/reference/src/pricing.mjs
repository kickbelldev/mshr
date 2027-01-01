import { product, TAX } from "./catalog.mjs";

/** Half cents are rounded up. */
export const percentOf = (cents, percent) => Math.floor((cents * percent) / 100 + 0.5);
const partOf = (cents, part, whole) => Math.floor((2 * cents * part + whole) / (2 * whole));
const AMOUNTS = ["discount", "coupon", "net", "tax"];
const sum = (lines, key) => lines.reduce((total, line) => total + line[key], 0);

/** Totals of an order in cents. A return needs the list of all orders to find what it takes back. */
export function totals(order, orders = []) {
  const lines = order.returns === undefined ? soldLines(order) : returnedLines(order, orders);
  const net = sum(lines, "net");
  const tax = sum(lines, "tax");
  return { lines, discount: sum(lines, "discount"), coupon: sum(lines, "coupon"), net, tax, total: net + tax };
}

function soldLines(order) {
  const priced = order.lines.map(({ sku, quantity, discount: percent = 0 }) => {
    const { price, tax } = product(sku);
    const discount = percentOf(price * quantity, percent);
    return { sku, quantity, price, discount, net: price * quantity - discount, rate: TAX[tax] };
  });
  const shares = share(order.coupon ?? 0, priced.map((line) => line.net));
  return priced.map(({ rate, ...line }, i) => {
    const net = line.net - shares[i];
    return { ...line, coupon: shares[i], net, tax: percentOf(net, rate) };
  });
}

/** Shares rounded down, then one cent each to the largest fractions, the earlier first. */
function share(amount, weights) {
  const whole = weights.reduce((a, b) => a + b, 0);
  if (!amount) return weights.map(() => 0);
  if (amount > whole) throw new Error("the coupon is larger than the order");
  const shares = weights.map((w) => Math.floor((amount * w) / whole));
  const left = amount - shares.reduce((a, b) => a + b, 0);
  const byFraction = weights.map((w, i) => ({ i, rest: (amount * w) % whole })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of byFraction.slice(0, left)) shares[i] += 1;
  return shares;
}

/** What came back of an order before this return: sku → quantity */
export function returnedBefore(id, orders, until) {
  const counts = new Map();
  for (const o of orders) {
    if (o.returns !== id || (until !== undefined && o.id >= until)) continue;
    for (const { sku, quantity } of o.lines) (counts.get(sku) ?? counts.set(sku, []).get(sku)).push(quantity);
  }
  return counts;
}

function returnedLines(order, orders) {
  const original = orders.find((o) => o.id === order.returns);
  if (!original) throw new Error(`no order ${order.returns}`);
  const sold = new Map(soldLines(original).map((line) => [line.sku, line]));
  const before = returnedBefore(order.returns, orders, order.id);
  return order.lines.map(({ sku, quantity }) => {
    const line = sold.get(sku);
    const earlier = before.get(sku) ?? [];
    const last = earlier.reduce((a, b) => a + b, 0) + quantity === line.quantity;
    const amount = (key) => 0 - (last
      ? line[key] - earlier.reduce((total, q) => total + partOf(line[key], q, line.quantity), 0)
      : partOf(line[key], quantity, line.quantity));
    return { sku, quantity, price: line.price, ...Object.fromEntries(AMOUNTS.map((key) => [key, amount(key)])) };
  });
}
