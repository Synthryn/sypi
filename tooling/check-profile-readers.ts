import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { profileReaderFindings } from "./profile-reader-gate.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push(path);
  }
  return files;
}

const findings = profileReaderFindings(ROOT, [
  ...sourceFiles(join(ROOT, "core")),
  ...sourceFiles(join(ROOT, "extensions")),
  ...sourceFiles(join(ROOT, "packages/extensions")),
]);
if (findings.length > 0) {
  for (const finding of findings) console.error(finding.message);
  process.exitCode = 1;
}
