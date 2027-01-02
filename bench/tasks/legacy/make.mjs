/** 옛 프로그램의 입력들. 절반은 한두 가지만 평범하지 않아 규칙을 하나씩 떼어 볼 수 있고, 나머지는 여럿이 겹친다. */
import { random } from "../../lib/random.mjs";

export function parcels(seed, count) {
  const r = random(seed);
  const date = (month) => `2026-${String(month).padStart(2, "0")}-${String(r.int(1, 28)).padStart(2, "0")}`;
  const small = () => ({ length: r.int(5, 20), width: r.int(5, 12), height: r.int(1, 6) });
  const special = {
    heavy: () => ({ weight: r.int(8000, 42000) }),
    bulky: () => ({ length: r.int(30, 90), width: r.int(20, 60), height: r.int(10, 50) }),
    long: () => ({ [r.pick(["length", "width", "height"])]: r.int(112, 180) }),
    express: () => ({ service: "express" }),
    insured: () => ({ value: r.chance(0.3) ? r.int(90, 240) : r.int(101, 3000) }),
    member: () => ({ member: r.pick(["silver", "gold"]) }),
    winter: () => ({ date: date(r.pick([1, 11, 12])) }),
  };
  return Array.from({ length: count }, (_, i) => {
    const plain = { weight: r.int(50, 6000), ...small(), zone: r.pick(["A", "B", "C", "D"]), service: "standard", value: r.int(5, 100), member: "none", date: date(r.int(2, 10)) };
    const names = r.shuffle(Object.keys(special)).slice(0, i % 2 ? r.int(0, 1) : r.int(2, 5));
    return Object.assign(plain, ...names.map((name) => special[name]()));
  });
}
