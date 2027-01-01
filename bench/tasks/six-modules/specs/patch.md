# patch

`src/patch.mjs` exports `apply(text, patch)`. It applies a unified diff of one file to `text` and returns the new text.

## Format

- Lines before the first `@@` are ignored.
- A hunk starts with `@@ -START,COUNT +START,COUNT @@`, optionally followed by more text. `,COUNT` may be left out and then means 1.
- Its lines start with a space (kept), `-` (removed) or `+` (added). A completely empty line inside a hunk counts as a kept empty line, except at the very end of the patch, where it is only the final line ending.
- `\ No newline at end of file` says that the line before it has no line ending.
- The hunk ends when both counts are used up. If the lines don't add up to the counts, throw a `SyntaxError`. Lines between hunks that don't start with `@@` are ignored, except for a line that starts with a space, `-` or `+` straight after a finished hunk, which is a `SyntaxError`.
- A patch without any hunk returns the text unchanged.

## Applying

- The kept and removed lines of a hunk, in order, are its old lines. They have to be found in the text exactly.
- The expected place is the old START, moved by the same distance that the previous hunk was found away from its own old START. When the old COUNT is 0, START is the line after which the new lines go (0 means at the very beginning).
- If the old lines aren't there, look 1 line away, then 2, and so on up to the whole text. At the same distance, try the earlier place first. A hunk can't be placed before the end of the previous one.
- A hunk with an old COUNT of 0 is never searched for. If its expected place lies outside the text or before the end of the previous hunk, it doesn't fit.
- If a hunk can't be placed, throw an `Error` with a `hunk` property that counts hunks from 1. It is not a `SyntaxError`.

## Line endings

- Text is a list of lines ended by `\n`. The last line may have no line ending, and then only matches a hunk line that is followed by `\ No newline at end of file`. Likewise a hunk line followed by that marker only matches a last line without a line ending.
- New lines keep or lack their line ending in the same way.
- The result of removing every line is the empty text.
