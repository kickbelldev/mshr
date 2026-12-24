/** 장바구니 합계. 5만 원 이상이면 배송비가 없다. */
export function total(items) {
  const sum = items.reduce((acc, item) => acc + item.price, 0);
  return sum >= 50_000 ? sum : sum + 3_000;
}
