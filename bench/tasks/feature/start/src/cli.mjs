import { product } from "./catalog.mjs";
import { invoice, money } from "./invoice.mjs";
import { byMonth, byProduct } from "./report.mjs";
import { add, load, save } from "./store.mjs";

const USAGE = `Usage: orders <file> <command>
  add <date> <sku>:<quantity>...   add an order
  show <id>                        print the invoice of an order
  months                           sales per month
  products                         sales per product`;

/** Returns what to print. Throws an Error with a message for the user. */
export function run([file, command, ...args]) {
  const data = file ? load(file) : undefined;
  switch (data && command) {
    case "add": {
      const [date, ...items] = args;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) throw new Error("the date must look like 2027-01-31");
      if (!items.length) throw new Error("an order needs at least one product");
      const lines = items.map((item) => {
        const m = /^([a-z]+):(\d+)$/.exec(item);
        if (!m || Number(m[2]) < 1) throw new Error(`can't read ${item}`);
        product(m[1]);
        return { sku: m[1], quantity: Number(m[2]) };
      });
      const added = add(data, { date, lines });
      save(file, added.data);
      return `added order ${added.order.id}`;
    }
    case "show": {
      const order = data.orders.find((o) => o.id === Number(args[0]));
      if (!order) throw new Error(`no order ${args[0]}`);
      return invoice(order);
    }
    case "months":
      return byMonth(data.orders).map((m) => `${m.month}  ${m.orders} orders  ${money(m.net)} net  ${money(m.tax)} tax`).join("\n");
    case "products":
      return byProduct(data.orders).map((p) => `${p.sku}  ${p.quantity}  ${money(p.net)}`).join("\n");
    default:
      throw new Error(USAGE);
  }
}
