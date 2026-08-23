import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

export function sha256Json(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function writeEvidence(output, filename, evidence) {
  mkdirSync(output, { recursive: true });
  const path = join(output, filename);
  const temporary = mkdtempSync(join(output, `.${basename(path)}.tmp-`));
  const temporaryPath = join(temporary, basename(path));
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporary, { force: true, recursive: true });
  }
  return path;
}
