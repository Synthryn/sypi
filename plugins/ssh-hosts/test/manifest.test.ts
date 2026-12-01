import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});

it("offers its address as a read-only tool, so the host reads it through the package's consent", () => {
  expect(manifest.tools.find((tool) => tool.contributionId === "address")?.consent).toEqual({
    family: "plugin",
    capability: "tool.invoke",
    readOnly: true,
  });
});
