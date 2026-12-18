import { describe, expect, it } from "vitest";
import { zenTags } from "../../../../apps/sypi/src/features/models/zen-tags.ts";

const config = {
  deprecatedBadge: "deprecated",
  favouriteBadge: "★",
  badgeSeparator: " · ",
  noCapabilities: "none",
} as never;
const source = (description: string) => [
  { id: "p", rowPrefix: "r", title: "", items: () => [{ id: "m", label: "m", description }] },
];
const row = (zen: boolean, description: string) => {
  const items = zenTags(zen, config, source(description))[0]?.items;
  return typeof items === "function" ? items("")[0] : undefined;
};

describe("zenTags", () => {
  it("moves the deprecated tag to the end of a zen row", () => {
    expect(row(true, "deprecated · 200k context · $$")).toMatchObject({
      description: "200k context · $$",
      shortcut: "deprecated",
    });
  });
  it("leaves other layouts and untagged rows alone", () => {
    expect(row(false, "deprecated · 200k context")?.shortcut).toBeUndefined();
    expect(row(true, "200k context")?.shortcut).toBeUndefined();
  });
});
