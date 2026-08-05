/**
 * check-color-literals — fails when shipped source outside a theme file
 * hardcodes a colour: a hex literal, a CSS colour function, or a raw SGR
 * escape. Every colour belongs in a theme file or this domain's own data
 * (see sypi-theme/literals.ts) — one hex in a component and every other
 * theme becomes a hack.
 */
import { fileURLToPath } from "node:url";
import { colorLiteralFindings } from "../packages/extensions/core/sypi-theme/literals.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const findings = colorLiteralFindings(ROOT);
if (findings.length > 0) {
  for (const finding of findings) {
    console.error(`${finding.file}:${String(finding.line)}: ${finding.reason} (${finding.text})`);
  }
  process.exitCode = 1;
}
