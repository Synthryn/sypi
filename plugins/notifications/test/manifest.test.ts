import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations } from "../host/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});
