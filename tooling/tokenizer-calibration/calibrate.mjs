/**
 * Regenerate the recorded tokenizations the preflight estimator's error bound
 * is measured against, and print the measurement.
 *
 * The reference tokenizers are NOT repository dependencies: they are pulled on
 * demand so a calibration run stays reproducible without adding weight to every
 * install. Run from the repository root:
 *
 *   npx --yes --package=gpt-tokenizer --package=@anthropic-ai/tokenizer \
 *     node tooling/tokenizer-calibration/calibrate.mjs
 *
 * Pass --write to rewrite packages/extensions/core/sypi-budget/fixtures.ts in place;
 * without it the script only reports.
 *
 * Coverage note: `@anthropic-ai/tokenizer` is Anthropic's PUBLISHED tokenizer
 * for legacy Claude models. No tokenizer is published for current Claude
 * models, so it stands in as the closest public reference and the live drift
 * monitor is what keeps the claude-family bound honest against real traffic.
 * The o200k/cl100k rows are exact for the OpenAI-family models that use them.
 */
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURES = join(ROOT, "packages", "extensions", "core", "sypi-budget", "fixtures.ts");

let o200k;
let cl100k;
let claude;
try {
  o200k = require("gpt-tokenizer/encoding/o200k_base");
  cl100k = require("gpt-tokenizer/encoding/cl100k_base");
  claude = require("@anthropic-ai/tokenizer");
} catch {
  console.error(
    "calibrate: reference tokenizers unavailable - rerun with\n" +
      "  npx --yes --package=gpt-tokenizer --package=@anthropic-ai/tokenizer node tooling/tokenizer-calibration/calibrate.mjs",
  );
  process.exit(1);
}

const count = (text) => ({
  claude: claude.countTokens(text),
  o200k: o200k.encode(text).length,
  cl100k: cl100k.encode(text).length,
});

/**
 * Read the checked-in corpus without importing TypeScript. Fields are matched
 * one at a time rather than as one entry-shaped pattern, because the formatter
 * is free to rewrap the file and a whole-entry pattern silently drops the
 * samples it stops matching. That behavior loses corpus with no error.
 */
function fieldPattern(name) {
  return new RegExp(`\\n\\s*${name}:\\s*('(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*"),`, "gu");
}

/** Decode either quote style. The formatter re-quotes strings containing `"`. */
function decodeLiteral(literal) {
  if (literal.startsWith('"')) return JSON.parse(literal);
  const body = literal.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (char === "\\") {
      const next = body[i + 1];
      out += next === "'" ? "'" : char + next;
      i += 1;
      continue;
    }
    out += char === '"' ? '\\"' : char;
  }
  return JSON.parse(`"${out}"`);
}

function readSamples() {
  const source = readFileSync(FIXTURES, "utf8");
  const read = (name) =>
    [...source.matchAll(fieldPattern(name))].map((match) => decodeLiteral(match[1]));

  const ids = read("id");
  const roles = read("role");
  const kinds = read("kind");
  const texts = read("text");
  const counts = [...source.matchAll(/\n\s*counts:\s*\{([^}]*)\}/gu)].map((match) =>
    Object.fromEntries(
      match[1]
        .split(",")
        .map((pair) => pair.split(":").map((part) => part.trim()))
        .filter((pair) => pair.length === 2)
        .map(([family, tokens]) => [family, Number(tokens)]),
    ),
  );

  if (ids.length === 0) throw new Error("calibrate: no samples parsed from fixtures.ts");
  const lengths = [roles.length, kinds.length, texts.length, counts.length];
  if (lengths.some((length) => length !== ids.length)) {
    throw new Error(
      `calibrate: field counts disagree (${ids.length} id vs ${lengths.join("/")}) - refusing to rewrite`,
    );
  }
  return ids.map((id, index) => ({
    id,
    role: roles[index],
    kind: kinds[index],
    text: texts[index],
    counts: counts[index],
  }));
}

/**
 * JSON string literal with the box-drawing block escaped. Those bytes are real
 * corpus content, but a literal glyph trips the repository's box-drawing gate.
 */
function jsonLiteral(text) {
  return JSON.stringify(text).replace(/[\u2500-\u257f]/gu, (char) => {
    const code = char.codePointAt(0);
    return `\\u${(code ?? 0).toString(16).padStart(4, "0")}`;
  });
}

function formatCounts(counts) {
  const body = Object.entries(counts)
    .map(([family, tokens]) => `${family}: ${tokens}`)
    .join(", ");
  return `{ ${body} }`;
}

const samples = readSamples();

const rewritten = samples
  .map(
    (sample) =>
      `  {\n    id: ${JSON.stringify(sample.id)},\n    role: ${JSON.stringify(sample.role)},\n` +
      `    kind: ${JSON.stringify(sample.kind)},\n    text: ${jsonLiteral(sample.text)},\n` +
      `    counts: ${formatCounts(count(sample.text))},\n  },`,
  )
  .join("\n");

const header = readFileSync(FIXTURES, "utf8").split("export const REFERENCE_SAMPLES")[0];
const output = `${header}export const REFERENCE_SAMPLES: readonly ReferenceSample[] = [\n${rewritten}\n];\n`;

// Staleness is about the recorded numbers, not the file's formatting — the
// formatter rewrites quoting freely and a byte comparison would cry wolf.
const stale = samples.filter((sample) => {
  const fresh = count(sample.text);
  return Object.entries(fresh).some(([family, tokens]) => sample.counts[family] !== tokens);
});

if (process.argv.includes("--write")) {
  writeFileSync(FIXTURES, output);
  console.log(`calibrate: wrote ${samples.length} samples to fixtures.ts`);
} else if (stale.length > 0) {
  console.log(
    `calibrate: ${stale.length} of ${samples.length} recorded counts are STALE (${stale.map((s) => s.id).join(", ")}) - rerun with --write`,
  );
} else {
  console.log(`calibrate: ${samples.length} samples, recorded counts are current`);
}
console.log(
  "calibrate: run `npx vitest run packages/extensions/core/sypi-budget` to re-measure the bound against these counts",
);
