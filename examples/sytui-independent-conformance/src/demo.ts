import { createShellDemo } from "./shell.js";

const WIDTHS = [20, 40, 80] as const;
const HEIGHT = 18;
const app = createShellDemo();

for (const columns of WIDTHS) {
  const rendered = app.render({ columns, rows: HEIGHT });
  if (!rendered.ok) {
    process.stderr.write(`sytui shell demo failed: ${rendered.error.code}\n`);
    process.exitCode = 1;
    break;
  }
  process.stdout.write(`\n=== ${columns} columns (${rendered.value.mode}) ===\n`);
  process.stdout.write(`${rendered.value.lines.join("\n")}\n`);
}

const opened = app.openModal();
if (opened.ok) {
  const typed = app.dispatch("dialog", { kind: "keyboard", key: "n" });
  if (typed.ok)
    process.stdout.write(
      `\n=== interaction: modal note "${app.snapshot().modalInput.value}" ===\n`,
    );
}
