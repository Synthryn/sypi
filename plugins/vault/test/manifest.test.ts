import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest the host accepts; the read is read-only and the write asks on every call", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
  expect(manifest.tools.map((tool) => [tool.contributionId, tool.consent])).toEqual([
    ["address", { family: "plugin", capability: "tool.invoke", readOnly: true }],
    ["address-list", { family: "plugin", capability: "tool.invoke", readOnly: true }],
    ["address-write", { family: "plugin", capability: "tool.invoke", everyCall: true }],
  ]);
});
