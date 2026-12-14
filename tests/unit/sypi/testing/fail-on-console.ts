import { format } from "node:util";
import { afterEach } from "vitest";

// React reports duplicate keys, hook-order changes and bad updates only through console.error, so a
// test that triggers one would otherwise pass. The original is still called so the output stays readable.
const reports: string[] = [];
for (const level of ["error", "warn"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    reports.push(`console.${level}: ${format(...args)}`);
    original(...args);
  };
}

afterEach(() => {
  const found = reports.splice(0);
  if (found.length > 0) {
    throw new Error(`The test wrote ${found.length} console warning(s):\n${found.join("\n")}`);
  }
});
