/**
 * The bug form's extension dropdown is `required: true`, so a name missing from
 * it forces a reporter to file against the wrong component. The tier
 * directories are the only roster of extensions, so they are what it is checked
 * against.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Options that name something other than an extension, in the order the form lists them. */
const NON_EXTENSION_OPTIONS = ["core", "other / not sure"] as const;

function shippedExtensionNames(): string[] {
  const names: string[] = [];
  for (const tier of ["core", "optional"]) {
    for (const entry of readdirSync(join(ROOT, "packages/extensions", tier), {
      withFileTypes: true,
    })) {
      if (entry.isDirectory() && entry.name.startsWith("sypi-")) names.push(entry.name.slice(5));
    }
  }
  return names.toSorted();
}

function extensionDropdownOptions(): string[] {
  const form: unknown = parse(readFileSync(join(ROOT, ".github/ISSUE_TEMPLATE/bug.yml"), "utf8"));
  if (typeof form !== "object" || form === null || !("body" in form)) {
    throw new Error("bug.yml has no body");
  }
  const body = (form as { body: unknown }).body;
  if (!Array.isArray(body)) throw new Error("bug.yml body is not a list");
  for (const field of body) {
    if (typeof field !== "object" || field === null) continue;
    const record = field as Record<string, unknown>;
    if (record["id"] !== "extension") continue;
    const attributes = record["attributes"];
    if (typeof attributes !== "object" || attributes === null) break;
    const options = (attributes as Record<string, unknown>)["options"];
    if (!Array.isArray(options) || !options.every((option) => typeof option === "string")) break;
    return options;
  }
  throw new Error("bug.yml has no extension dropdown with a string option list");
}

describe("bug report template", () => {
  it("offers every shipped extension and nothing else", () => {
    const options = extensionDropdownOptions();
    expect(options.slice(0, 1)).toEqual([NON_EXTENSION_OPTIONS[0]]);
    expect(options.slice(-1)).toEqual([NON_EXTENSION_OPTIONS[1]]);
    expect(options.slice(1, -1)).toEqual(shippedExtensionNames());
  });
});
