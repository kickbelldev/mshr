# duration

`src/duration.mjs` exports `parse(text)` and `format(ms, options)`.

## parse(text)

Returns a number of milliseconds.

- Units: `w` (7 days), `d`, `h`, `m`, `s`, `ms`. They are case-sensitive.
- A duration is one or more parts, each a number followed by a unit: `1h30m`, `2d 4h`, `1.5h`. A number is digits, optionally followed by `.` and more digits.
- Spaces are allowed between parts, between a number and its unit, and around the whole text.
- Units must go from larger to smaller and each may appear only once. `30m1h` and `1h2h` are errors.
- A single `-` in front negates the whole duration: `-1h30m` is minus ninety minutes.
- `0` without a unit is allowed and means 0. Any other number without a unit is an error.
- The sum is rounded to a whole millisecond, halves away from zero. The result is never `-0`.
- Every error, including empty text and a value that is not a string, is a `TypeError`.

## format(ms, { parts = 2 } = {})

Returns text such as `1h 30m`.

- Units used: `d`, `h`, `m`, `s`, `ms`. Weeks are never used: 14 days is `14d`.
- Take the absolute value. The first unit is the largest one that is not larger than the value. Show that unit and the next smaller ones, `parts` units in all (fewer if `ms` is reached).
- Round the value to a whole number of the last of those units, halves up. If that makes the value reach a larger unit, start again with the rounded value: `3599999` is `1h`, not `60m`.
- Leave out units whose count is zero. Join the rest with one space.
- `0` is `0ms`. A negative value starts with `-`: `-5400000` is `-1h 30m`.
- A value that is not a finite number is a `TypeError`.
