# Discounts and returns

The shop wants to give discounts and take goods back. Amounts are whole cents everywhere, and half cents round up as they do today. What the program prints for orders without discounts and returns stays exactly the same.

## 1. Discount on a line

- `add` takes `<sku>:<quantity>:<percent>%`, for example `mug:2:10%`. The percent is a whole number from 1 to 100.
- The line's net amount is its price times quantity, less the discount. The discount is that percent of price times quantity, rounded.
- In the data file the line gets `"discount": 10`. Lines without a discount have no such field.

## 2. Coupon for a whole order

- `add` takes `--coupon <amount>`, anywhere after the date, for example `--coupon 5.00` or `--coupon 5`. It lowers the net amount of the order. In the data file the order gets `"coupon": 500`.
- A coupon that is larger than what the lines cost after their own discounts is refused with the message `the coupon is larger than the order`, and nothing is saved. Zero, and anything that isn't an amount, is refused with `can't read the coupon`.
- The coupon is shared among the lines in proportion to their net amounts after line discounts. Give each line its share rounded down, then hand out the cents that are left, one each, to the lines with the largest fraction cut off; the earlier line goes first when they are equal.
- Tax is worked out for each line from what is left after its share.

## 3. Totals

`totals(order)` keeps its fields. Each line also gets `discount` (cents taken off by its own discount) and `coupon` (its share), both 0 when there is none, and `net` is the amount after both. The result also gets `discount` and `coupon`, the sums over the lines.

## 4. Invoice

- A line of the invoice shows the amount before any discount. If it has its own discount, a line follows: two spaces, `less 10%`, and the negative amount on the right, for example `-3.70`.
- If the order has a coupon, a line `Coupon` with the negative amount comes right before `Net`, after the second rule.

## 5. Returns

- `orders <file> return <id> <date> <sku>:<quantity>...` records that goods of an order came back. It prints `added return 7 for order 3`; returns and orders share one series of numbers.
- In the data file a return is an entry in `orders` with `"returns": 3` and its lines. A line of a return carries the original line's discount.
- The same product can't come back more often than it was bought, counting earlier returns of that order: `only 1 of mug can be returned`. A product that wasn't in the order: `order 3 has no pear`, also for products that don't exist. A return of a return: `order 7 is a return`. If anything is wrong nothing is saved.
- An order never holds the same product twice: `add` and `return` refuse it with `mug is listed twice`.
- All amounts of a return are negative: each line's `net`, `tax`, `discount` and `coupon` are the negative of what this quantity stands for. `discount`, `coupon`, `net` and `tax` of a returned line are the original line's amount times returned quantity divided by bought quantity, rounded half up before the sign is changed. If a line comes back in several parts, the last part gets what is left, so that the parts add up to the original line exactly.
- `totals` needs the original order for this, so its second argument is the list of all orders: `totals(order, orders)`. For an order that isn't a return it can be left out.
- The invoice of a return starts with `Return 7 for order 3` instead of `Invoice 7`. Its lines look like `2 x Stoneware mug` with the negative of price times quantity, the `less 10%` line has a positive amount, and so has `Coupon`, which is there only if it isn't zero.

## 6. Reports

- Both reports use the net amounts after discounts. A return counts in the month of its own date. It lowers net, tax and the quantity of the product, but doesn't count as an order.
- A product or a month whose numbers are all zero is still listed.

## 7. Data files

- New files are written as version 2. Files of version 1 can still be read, and become version 2 the next time something is saved.
- A version 1 file may hold the same product twice in one order. Such orders are read as if the quantities were added up on the first of these lines.

The usage text lists the new options and the new command.
