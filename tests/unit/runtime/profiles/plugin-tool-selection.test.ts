import { expect, it } from "vitest";
import {
  MAX_SELECTED_PLUGIN_TOOLS,
  withPackageTools,
} from "../../../../packages/runtime/src/profiles/plugin-tool-selection.ts";

const sel = (packageId: string, contributionId: string) => ({
  origin: "o",
  packageId,
  contributionId,
});

it("turning a package on offers its tools next to the ones already chosen, once", () => {
  const stored = {
    loop: { kind: "extension", selector: sel("loop", "l") },
    tools: [sel("a", "x")],
  };
  const first = withPackageTools(stored, "o", "b", ["t1", "t2"]);
  expect(first.loop).toEqual(stored.loop);
  expect(first.tools).toEqual([sel("a", "x"), sel("b", "t1"), sel("b", "t2")]);
  expect(withPackageTools(first, "o", "b", ["t1", "t2"]).tools).toEqual(first.tools);
});

it("keeps a tool the person withdrew out when the same package is enabled again later", () => {
  const withdrawn = { loop: { kind: "core" }, tools: [sel("b", "t1")] };
  // The caller only joins tools when the package was off; a re-join adds what is missing.
  expect(withPackageTools(withdrawn, "o", "b", ["t1", "t2"]).tools).toEqual([
    sel("b", "t1"),
    sel("b", "t2"),
  ]);
});

it("turning a package off withdraws only its tools, and a profile with none gets core defaults", () => {
  const stored = { loop: { kind: "core" }, tools: [sel("a", "x"), sel("b", "t1")] };
  expect(withPackageTools(stored, "o", "b", undefined).tools).toEqual([sel("a", "x")]);
  expect(withPackageTools(undefined, "o", "b", ["t"])).toEqual({
    loop: { kind: "core" },
    tools: [sel("b", "t")],
  });
});

it("never offers more tools than a profile may select", () => {
  const many = Array.from({ length: MAX_SELECTED_PLUGIN_TOOLS + 5 }, (_, index) => `t${index}`);
  expect(withPackageTools(undefined, "o", "b", many).tools).toHaveLength(MAX_SELECTED_PLUGIN_TOOLS);
});
