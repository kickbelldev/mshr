import { product } from "./catalog.mjs";
import { invoice, money } from "./invoice.mjs";
import { returnedBefore, totals } from "./pricing.mjs";
import { byMonth, byProduct } from "./report.mjs";
import { add, load, save } from "./store.mjs";

const USAGE = `Usage: orders <file> <command>
  add <date> <sku>:<quantity>[:<percent>%]... [--coupon <amount>]
                                   add an order
  return <id> <date> <sku>:<quantity>...
                                   record that goods of an order came back
  show <id>                        print the invoice of an order or a return
  months                           sales per month
  products                         sales per product`;

function readDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) throw new Error("the date must look like 2027-01-31");
  return date;
}

function readLines(items, pattern) {
  if (!items.length) throw new Error("an order needs at least one product");
  const seen = new Set();
  return items.map((item) => {
    const [, sku, quantity, percent] = pattern.exec(item) ?? [];
    if (!sku || Number(quantity) < 1 || (percent && (Number(percent) < 1 || Number(percent) > 100))) throw new Error(`can't read ${item}`);
    if (seen.has(sku)) throw new Error(`${sku} is listed twice`);
    seen.add(sku);
    return { sku, quantity: Number(quantity), ...(percent ? { discount: Number(percent) } : {}) };
  });
}

function takeCoupon(args) {
  const at = args.indexOf("--coupon");
  if (at < 0) return { items: args };
  const m = /^(\d+)(?:\.(\d{2}))?$/.exec(args[at + 1] ?? "");
  const coupon = m ? Number(m[1]) * 100 + Number(m[2] ?? 0) : 0;
  if (!coupon || args.indexOf("--coupon", at + 1) >= 0) throw new Error("can't read the coupon");
  return { items: args.toSpliced(at, 2), coupon };
}

const find = (data, id) => {
  const order = data.orders.find((o) => o.id === Number(id));
  if (!order) throw new Error(`no order ${id}`);
  return order;
};

/** Returns what to print. Throws an Error with a message for the user. */
export function run([file, command, ...args]) {
  const data = file ? load(file) : undefined;
  switch (data && command) {
    case "add": {
      const [date, ...rest] = args;
      readDate(date);
      const { items, coupon } = takeCoupon(rest);
      const lines = readLines(items, /^([a-z]+):(\d+)(?::(\d+)%)?$/);
      for (const { sku } of lines) product(sku);
      const added = add(data, { date, lines, ...(coupon ? { coupon } : {}) });
      totals(added.order);
      save(file, added.data);
      return `added order ${added.order.id}`;
    }
    case "return": {
      const [id, date, ...items] = args;
      const order = find(data, id);
      if (order.returns !== undefined) throw new Error(`order ${order.id} is a return`);
      readDate(date);
      const before = returnedBefore(order.id, data.orders);
      const lines = readLines(items, /^([a-z]+):(\d+)$/).map((line) => {
        const sold = order.lines.find((l) => l.sku === line.sku);
        if (!sold) throw new Error(`order ${order.id} has no ${line.sku}`);
        const left = sold.quantity - (before.get(line.sku) ?? []).reduce((a, b) => a + b, 0);
        if (line.quantity > left) throw new Error(`only ${left} of ${line.sku} can be returned`);
        return { ...line, ...(sold.discount ? { discount: sold.discount } : {}) };
      });
      const added = add(data, { date, returns: order.id, lines });
      save(file, added.data);
      return `added return ${added.order.id} for order ${order.id}`;
    }
    case "show":
      return invoice(find(data, args[0]), data.orders);
    case "months":
      return byMonth(data.orders).map((m) => `${m.month}  ${m.orders} orders  ${money(m.net)} net  ${money(m.tax)} tax`).join("\n");
    case "products":
      return byProduct(data.orders).map((p) => `${p.sku}  ${p.quantity}  ${money(p.net)}`).join("\n");
    default:
      throw new Error(USAGE);
  }
}
