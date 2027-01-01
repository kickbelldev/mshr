# cron

`src/cron.mjs` exports `next(expression, from)`. `from` is a `Date`. It returns a `Date`: the first time after `from` that matches the expression, or `null` if there is none. All times are UTC. Seconds and milliseconds of the result are zero. A time equal to `from` doesn't count.

## Expression

Five fields separated by spaces or tabs: minute (0-59), hour (0-23), day of month (1-31), month (1-12), day of week (0-7, where both 0 and 7 are Sunday).

Each field is one or more items joined with commas:

- `*`: every value.
- `5`: that value.
- `1-5`: a range. The start may not be larger than the end.
- `*/15`, `10-40/10`: every n-th value, counting from the start of the range.
- `5/15`: from 5 to the largest value of the field, every 15th. In the day of week field the largest value is 6 here.
- Months can be written `JAN` to `DEC` and days of the week `SUN` to `SAT`, in upper or lower case, also in ranges. `SUN` is 0, so `SAT-SUN` is an error, but `6-7` is Saturday and Sunday.

## Day of month and day of week

- If neither field starts with `*`, a day matches when either of the two matches.
- Otherwise a day has to match both. A field such as `*/2` starts with `*`.

## Errors and impossible dates

- A wrong number of fields, a value outside its field, a step of zero and anything else that can't be read is a `RangeError`.
- An expression that can be read but never happens, such as `0 0 30 2 *`, returns `null`. February 29 must be found even when the next one is eight years away.
- The answer should come in well under a second, also for a date that is years away.
