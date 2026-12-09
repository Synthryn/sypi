import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with the results opt-in shown in both", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
  expect(manifest.hooks[0]).toMatchObject({
    event: "message.before_request",
    includeResults: true,
  });
});
