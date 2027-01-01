/** Products. Prices are whole cents before tax. */
export const PRODUCTS = {
  apple: { name: "Apples, 1 kg", price: 349, tax: "food" },
  bread: { name: "Sourdough bread", price: 525, tax: "food" },
  candle: { name: "Beeswax candle", price: 1299, tax: "standard" },
  mug: { name: "Stoneware mug", price: 1850, tax: "standard" },
  stamp: { name: "Postage stamp", price: 120, tax: "none" },
};

/** Tax rates in percent. */
export const TAX = { standard: 19, food: 7, none: 0 };

export function product(sku) {
  if (!Object.hasOwn(PRODUCTS, sku)) throw new Error(`unknown product: ${sku}`);
  return PRODUCTS[sku];
}
