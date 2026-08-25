import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const INHERITED_PRODUCT_IDENTITY =
  /\bpi\b|\.pi\b|pi\.dev|pi-mono|badlogic|earendil-works|mariozechner/iu;

describe("coding-agent README identity", () => {
  test("keeps the complete published overview SyPi-only", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(readme).not.toMatch(INHERITED_PRODUCT_IDENTITY);
  });
});
