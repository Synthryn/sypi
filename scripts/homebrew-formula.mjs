#!/usr/bin/env node
// Writes Formula/sypi.rb (for the tap Synthryn/homebrew-tap) under the current directory.
//
//   node scripts/homebrew-formula.mjs <version> <sha256 of the npm tarball>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const [version, sha256, ...extra] = process.argv.slice(2);
if (
  !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version ?? "") ||
  !/^[a-f0-9]{64}$/u.test(sha256 ?? "") ||
  extra.length > 0
) {
  console.error("usage: node scripts/homebrew-formula.mjs <version> <sha256>");
  process.exit(2);
}
const template = readFileSync(
  new URL("../packaging/homebrew/sypi.rb.tmpl", import.meta.url),
  "utf8",
);
mkdirSync("Formula", { recursive: true });
writeFileSync(
  "Formula/sypi.rb",
  template.replace("@VERSION@", version).replace("@SHA256@", sha256),
);
console.log(`Formula/sypi.rb: ${version}`);
