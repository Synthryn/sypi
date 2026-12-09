import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations, declarationsFor, OBSERVER, READ_HOOK } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});

const phases = (outlineOnRead: boolean) =>
  declarationsFor(outlineOnRead).flatMap((item) =>
    "phase" in item ? [`${item.kind}:${item.phase}`] : [],
  );

it("registers a hook before tool calls only while outlineOnRead is on, and always the finished-call observer", () => {
  // Any hook before a tool call stops parallel reads and refuses a write or edit with a large hook input.
  expect(phases(false)).not.toContain("transforming-hook:tool.before_effect");
  expect(phases(false)).toContain("observer:tool.finished");
  expect(declarationsFor(false).map((item) => item.contributionId)).toContain(OBSERVER);
  expect(declarationsFor(false).map((item) => item.contributionId)).not.toContain(READ_HOOK);
  expect(phases(true)).toContain("transforming-hook:tool.before_effect");
  expect(() => checkManifest(manifest as never, declarationsFor(true, true))).not.toThrow();
});
