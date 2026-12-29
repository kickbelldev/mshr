# Examples

English · [한국어](README.ko.md)

Copy one into your project, or check it where it is with `msh plan <file>`.

| Example | What it shows | What you need |
| --- | --- | --- |
| [quickstart/](quickstart), in Korean [quickstart-ko/](quickstart-ko) | The first example to try. An agent makes a fix → checks run side by side → the user approves. If a check fails, the fix is handed out again | Node.js |
| [basic.yaml](basic.yaml), in Korean [basic-ko.yaml](basic-ko.yaml) | Install → tests and type check side by side → explain any failures. Change the commands to fit your project | A pnpm project with `test` and `typecheck` scripts |
| [review-files.yaml](review-files.yaml), in Korean [review-files-ko.yaml](review-files-ko.yaml) | Expanding during a run. Finds the files in `src/`, creates one review per file, and collects them at the end | Node.js, and `.js`, `.mjs` or `.ts` files in `src/` |

To walk through quickstart, see [Try it](../README.md#try-it) in the README.
