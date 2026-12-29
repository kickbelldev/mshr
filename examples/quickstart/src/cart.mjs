/** Cart total in dollars. Shipping is free from $50. */
export function total(items) {
  const sum = items.reduce((acc, item) => acc + item.price, 0);
  return sum >= 50 ? sum : sum + 5;
}
