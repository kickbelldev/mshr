import { product, TAX } from "./catalog.mjs";

/** Half cents are rounded up. */
export const percentOf = (cents, percent) => Math.floor((cents * percent) / 100 + 0.5);

/** Totals of an order in cents. Tax is worked out and rounded for each line. */
export function totals(order) {
  const lines = order.lines.map(({ sku, quantity }) => {
    const { price, tax } = product(sku);
    const net = price * quantity;
    return { sku, quantity, price, net, tax: percentOf(net, TAX[tax]) };
  });
  const net = lines.reduce((sum, line) => sum + line.net, 0);
  const tax = lines.reduce((sum, line) => sum + line.tax, 0);
  return { lines, net, tax, total: net + tax };
}
