# template

`src/template.mjs` exports `render(text, data)`, which returns text.

## Values

- `{{name}}` inserts a value with `&`, `<`, `>`, `"` and `'` written as `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`. `{{{name}}}` inserts it unchanged.
- Spaces inside the braces are ignored: `{{ name }}`.
- A path goes into objects and lists with dots: `user.name`, `items.0`. Only own properties count: `{{name.constructor}}` is empty.
- `null`, `undefined` and anything that isn't there insert nothing. Other values use `String()`.

## Blocks

- `{{#if path}}…{{else}}…{{/if}}`. The `{{else}}` part is optional. These count as false: `false`, `0`, `""`, `null`, `undefined`, and an empty list.
- `{{#each path}}…{{else}}…{{/each}}` repeats for every item of a list. The `{{else}}` part is used when the list is empty or isn't a list.
- Inside `each`, names are looked up in the item first. If the item has no such name, the surrounding data is used, step by step outwards. For a path only the first part is looked up this way. `{{this}}` is the item and `{{this.name}}` looks only in the item. `{{@index}}` counts from 0, and `{{@first}}` and `{{@last}}` are `true` or `false`; they also work in `if`.
- `../` in front of a path skips one `each`: `{{../name}}` starts looking outside the current item. It can be repeated.
- Outside of any `each`, `{{this}}` is the data itself.
- Blocks can be nested. An `{{else}}` belongs to the innermost open block.

## Lines that hold only a block tag

When `{{#…}}`, `{{else}}` or `{{/…}}` is alone on its line, with nothing but spaces and tabs around it, the whole line goes away, line ending included. Tags that insert values never remove anything.

## Errors

These are a `SyntaxError` with a `line` property that counts from 1:

- A closing tag that doesn't match the innermost open block, or an `{{else}}` with no open block or a second one in the same block: the line of that tag.
- A block that is never closed: the line of its opening tag.
- An unknown block such as `{{#unless x}}`, or an empty tag `{{}}`: the line of that tag.
