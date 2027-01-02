import { totals } from "./pricing.mjs";

/** Sales per month, oldest first: [{ month, orders, net, tax }] */
export function byMonth(orders) {
  const months = new Map();
  for (const order of orders) {
    const month = order.date.slice(0, 7);
    const sum = months.get(month) ?? { month, orders: 0, net: 0, tax: 0 };
    const { net, tax } = totals(order);
    months.set(month, { month, orders: sum.orders + 1, net: sum.net + net, tax: sum.tax + tax });
  }
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Sales per product, largest net first: [{ sku, quantity, net }] */
export function byProduct(orders) {
  const products = new Map();
  for (const order of orders) for (const { sku, quantity, net } of totals(order).lines) {
    const sum = products.get(sku) ?? { sku, quantity: 0, net: 0 };
    products.set(sku, { sku, quantity: sum.quantity + quantity, net: sum.net + net });
  }
  return [...products.values()].sort((a, b) => b.net - a.net || a.sku.localeCompare(b.sku));
}
