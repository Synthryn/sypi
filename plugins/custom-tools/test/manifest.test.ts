import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest the host accepts, and custom.run asks for consent while the nested command is its approval", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
  const run = manifest.tools.find((tool) => tool.contributionId === "custom.run");
  expect(run?.consent).toEqual({ family: "plugin", capability: "tool.invoke" });
});
