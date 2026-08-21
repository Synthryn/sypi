import { createShellDemo } from "./shell.js";

const app = createShellDemo();
for (const columns of [20, 40, 80, 120]) {
  const rendered = app.render({ columns, rows: 18 });
  if (!rendered.ok) {
    process.stderr.write(`sytui shell demo failed: ${rendered.error.code}\n`);
    process.exitCode = 1;
    break;
  }
  process.stdout.write(`\n=== ${columns} columns (${rendered.value.mode}) ===\n`);
  process.stdout.write(`${rendered.value.lines.join("\n")}\n`);
}

const opened = await app.openModal();
if (!opened.ok) {
  process.stderr.write(`sytui shell interaction failed: ${opened.error.code}\n`);
  process.exitCode = 1;
} else {
  const typed = app.dispatchText("dialog", "n");
  if (!typed.ok) {
    process.stderr.write(`sytui shell input failed: ${typed.error.code}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`\n=== interaction: ${app.snapshot().modalValue} ===\n`);
  }
}
