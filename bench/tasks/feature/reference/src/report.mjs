import { totals } from "./pricing.mjs";

/** Sales per month, oldest first: [{ month, orders, net, tax }] */
export function byMonth(all) {
  const months = new Map();
  for (const order of all) {
    const month = order.date.slice(0, 7);
    const sum = months.get(month) ?? { month, orders: 0, net: 0, tax: 0 };
    const { net, tax } = totals(order, all);
    months.set(month, { month, orders: sum.orders + (order.returns === undefined ? 1 : 0), net: sum.net + net, tax: sum.tax + tax });
  }
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Sales per product, largest net first: [{ sku, quantity, net }] */
export function byProduct(all) {
  const products = new Map();
  for (const order of all) for (const { sku, quantity, net } of totals(order, all).lines) {
    const sum = products.get(sku) ?? { sku, quantity: 0, net: 0 };
    products.set(sku, { sku, quantity: sum.quantity + (order.returns === undefined ? quantity : -quantity), net: sum.net + net });
  }
  return [...products.values()].sort((a, b) => b.net - a.net || a.sku.localeCompare(b.sku));
}
