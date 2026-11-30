import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations, observerId, PHASES } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});

it("declares a hook for every phase it observes and asks only for the network and the panel", () => {
  expect(manifest.hooks.map((hook) => hook.event).toSorted()).toEqual([...PHASES].toSorted());
  expect(declarations.filter((d) => d.kind === "observer").map((d) => d.contributionId)).toEqual(
    PHASES.map(observerId),
  );
  expect(manifest.requestedCapabilities.toSorted()).toEqual([
    "network.request",
    "presentation.publish",
  ]);
  expect(manifest.guidedSetup).toBe("http-api");
});
