import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PROFILE_FIELDS } from "@synthryn/sypi-coding-agent";
import { describe, expect, it } from "vitest";

const REFERENCE = fileURLToPath(
  new URL("../site/docs/reference/profile-config.md", import.meta.url),
);

function documentedFields(markdown: string): string[] {
  return [
    ...markdown.matchAll(/^\|\s*`([^`]+)`\s*\|\s*(\S[^|]*\S)\s*\|\s*(\S[^|]*\S)\s*\|$/gmu),
  ].map((match) => match[1] ?? "");
}

describe("profile configuration reference", () => {
  it("has one complete reference row for every declared profile field", () => {
    const rows = documentedFields(readFileSync(REFERENCE, "utf8"));
    expect(rows).toEqual(Object.keys(PROFILE_FIELDS));
  });
});
