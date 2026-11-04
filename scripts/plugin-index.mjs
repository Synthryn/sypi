#!/usr/bin/env node
// Generates the static hosted plugin metadata index (index.json) from declared sources.
//
//   node scripts/plugin-index.mjs --sources catalog/index-sources.json --out <dir>
//        [--previous <index.json>] [--no-verify-artifacts] [--strict]
//
// The crawl reads publisher metadata over bounded, SSRF-checked HTTPS and stores references
// only: nothing fetched is executed, unpacked or mirrored. Output: <dir>/index.json and
// <dir>/report.json. Rejected sources are reported; --strict turns any rejection into exit 1.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crawlIndex, parseIndexSources } from "../packages/runtime/src/plugins/index/crawler.ts";
import { createSafeFetcher } from "../packages/runtime/src/plugins/index/safe-fetch.ts";
import { parseHostedIndex } from "../packages/runtime/src/plugins/index/schema.ts";

const args = process.argv.slice(2);
const options = { verify: true, strict: false };
let sources;
let out;
let previousPath;
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === "--sources" && sources === undefined) sources = args[++index];
  else if (arg === "--out" && out === undefined) out = args[++index];
  else if (arg === "--previous" && previousPath === undefined) previousPath = args[++index];
  else if (arg === "--no-verify-artifacts") options.verify = false;
  else if (arg === "--strict") options.strict = true;
  else usage();
}
if (!sources || !out) usage();
function usage() {
  process.stderr.write(
    "Usage: node scripts/plugin-index.mjs --sources <file> --out <dir> [--previous <index.json>] [--no-verify-artifacts] [--strict]\n",
  );
  process.exit(2);
}

let previous;
if (previousPath) {
  try {
    previous = parseHostedIndex(JSON.parse(readFileSync(resolve(previousPath), "utf8")));
  } catch (error) {
    // A missing file is a first run; a present but invalid one must not be silently replaced.
    if (error?.code !== "ENOENT")
      throw new Error(`Previous index is invalid: ${previousPath}`, { cause: error });
  }
}
const result = await crawlIndex({
  sources: parseIndexSources(JSON.parse(readFileSync(resolve(sources), "utf8"))),
  fetcher: createSafeFetcher({ userAgent: "sypi-plugin-index-crawler" }),
  verifyArtifacts: options.verify,
  ...(previous ? { previous } : {}),
});
mkdirSync(resolve(out), { recursive: true });
writeFileSync(join(resolve(out), "index.json"), `${JSON.stringify(result.index, null, 2)}\n`);
writeFileSync(join(resolve(out), "report.json"), `${JSON.stringify(result.report, null, 2)}\n`);
process.stdout.write(
  `plugin index revision ${result.index.revision}: ${result.report.accepted.length} listed, ${result.report.rejected.length} rejected\n`,
);
for (const item of result.report.rejected)
  process.stdout.write(`rejected ${item.subject}: ${item.reason}\n`);
if (options.strict && result.report.rejected.length > 0) process.exit(1);
