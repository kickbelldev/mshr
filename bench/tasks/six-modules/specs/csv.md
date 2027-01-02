# csv

`src/csv.mjs` exports `parse(text, options)` and `stringify(rows, options)`. Both take `{ delimiter = "," }`.

## parse(text, { delimiter, header = false })

Returns a list of rows, each a list of strings.

- A byte order mark at the start of the text is dropped.
- Rows end with `\n`, `\r\n` or a lone `\r`. A line ending at the end of the text does not start another row.
- A line with nothing in it is skipped. A line that holds only `""` is a row with one empty field.
- A field that starts with `"` is quoted: it runs to the next single `"`, may contain delimiters and line endings (kept as they are), and `""` inside it means one `"`.
- A `"` that is not the first character of a field is an ordinary character. Spaces are never trimmed, so in `a, "b"` the second field is ` "b"`.
- After a closing quote only a delimiter, a line ending or the end of the text may follow. Anything else is a `SyntaxError`.
- A quoted field that never closes is a `SyntaxError`.
- Errors have a `line` property, counting lines of the text from 1: the line of the unexpected character, or the line where the field that never closes starts.

With `header: true` the first row gives the names and the result is a list of objects.

- A row with fewer fields than names gets `""` for the rest. A row with more is a `SyntaxError` whose `line` is the line where that row starts.
- If a name repeats, the second one becomes `name_2`, the third `name_3`, and so on.

## stringify(rows, { delimiter })

Takes a list of lists and returns text.

- `null` and `undefined` are written as an empty field, everything else with `String()`.
- A field is quoted only if it contains the delimiter, a `"`, `\r` or `\n`, or starts or ends with a space. `"` inside is doubled.
- A row that is one empty field is written as `""`, so that reading it back gives the same row.
- Rows are joined with `\r\n`. There is no line ending at the end.
