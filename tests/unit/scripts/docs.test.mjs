import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { FLAGS } from "../../../apps/sypi/src/cli/table.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const read = (file) => readFileSync(join(ROOT, file), "utf8");
const prose = (text) => text.replace(/^ *(```|~~~)[\s\S]*?^ *\1/gmu, "");

/** The anchors GitHub gives a page's headings. */
function anchors(file) {
  const seen = new Map();
  const found = new Set();
  for (const [, heading] of prose(read(file)).matchAll(/^#{1,6} +(.*)$/gmu)) {
    const slug = heading
      .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, "")
      .replaceAll(" ", "-");
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    found.add(n === 0 ? slug : `${slug}-${n}`);
  }
  return found;
}

void test("every relative link to a Markdown section names a heading that is there", () => {
  const files = execFileSync("git", ["ls-files", "*.md"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => file !== "" && !file.startsWith("tests/") && existsSync(join(ROOT, file)));
  const broken = [];
  for (const file of files) {
    for (const [, path, anchor] of prose(read(file)).matchAll(
      /\]\((?![a-z]+:)([^)#\s]*\.md)?#([^)\s]+)\)/gu,
    )) {
      const target = path ? join(dirname(file), path) : file;
      if (!existsSync(join(ROOT, target)) || !anchors(target).has(anchor))
        broken.push(`${file}: ${path ?? ""}#${anchor}`);
    }
  }
  assert.deepEqual(broken, []);
});

void test("docs/cli.md names every flag that --help shows", () => {
  const page = read("docs/cli.md");
  const missing = FLAGS.filter((spec) => spec.hidden !== true)
    .flatMap((spec) => [spec, ...(spec.mode?.flags ?? [])])
    .filter(
      ({ flag }) =>
        !new RegExp(`(?:${flag}|--\\[no-\\]${flag.slice(2)})(?![\\w-])`, "u").test(page),
    )
    .map(({ flag }) => flag);
  assert.deepEqual(missing, []);
});
