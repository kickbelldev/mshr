const ZONES = { A: { base: 320, step: 45, far: 36, days: 1 }, B: { base: 450, step: 70, far: 56, days: 2 }, C: { base: 710, step: 125, far: 100, days: 4 }, D: { base: 1180, step: 230, far: 184, days: 7 } };
const MEMBER = { none: 100, silver: 95, gold: 88 };
/** n * percent / 100 in whole cents, halves up. */
const part = (n, percent) => Math.floor((n * percent + 50) / 100);

export function quote({ weight, length, width, height, zone, service, value, member, date }) {
  const at = ZONES[zone];
  const grams = Math.max(weight, (length * width * height) / 5);
  const steps = Math.max(1, Math.ceil(grams / 500));
  const oversize = Math.max(length, width, height) > 120;
  const express = service === "express" && zone !== "D";
  const day = new Date(`${date}T00:00:00Z`);
  let price = at.base + Math.min(steps - 1, 20) * at.step + Math.max(steps - 21, 0) * at.far;
  if (express) price = part(price, 160);
  if ([10, 11, 0].includes(day.getUTCMonth())) price = part(price, 104);
  price = part(price, MEMBER[member]);
  if (oversize) price += 900;
  if (value > 100) price += Math.max(150, part(value - 100, 120));
  return {
    price,
    days: (express ? Math.ceil(at.days / 2) : at.days) + ({ 6: 2, 0: 1 }[day.getUTCDay()] ?? 0) + (oversize ? 1 : 0),
    carrier: oversize || grams > 30000 ? "freight" : grams <= 2000 && (zone === "A" || zone === "B") ? "post" : "parcel",
    notes: [...(oversize ? ["oversize"] : []), ...(service === "express" && !express ? ["no express"] : [])],
  };
}
