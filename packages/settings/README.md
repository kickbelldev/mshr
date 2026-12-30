# @mshr/settings

The settings a person chooses, in one place: which settings there are, what they are when nobody chose, where a choice is written, and which layer wins. It is used inside this repository and is not published.

A layer is a folder with a `settings.json` in it. This package does not know what the folder belongs to: the desktop app passes the state folder first and the project's folder after it, and the later one wins.

- `settingsOf(...layers)`: every setting with the value to use
- `chosenIn(layer)`: only what was chosen in that layer
- `choose(layer, name, value)`: write a choice, or take it back with `null`

To add a setting, add one line to `ITEMS` in [src/settings.ts](src/settings.ts).
