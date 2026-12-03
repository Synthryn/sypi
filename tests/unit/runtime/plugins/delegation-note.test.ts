import { afterEach, expect, it } from "vitest";
import {
  setDelegationStrength,
  withDelegationNote,
} from "../../../../packages/runtime/src/plugins/delegation-note.ts";

const delegate = { packageId: "subagents", contributionId: "delegate-tool" };
afterEach(() => setDelegationStrength("balanced"));

it("the delegation setting changes one sentence of the delegate tool only", () => {
  expect(withDelegationNote(delegate, "Spawn.")).toBe("Spawn.");
  setDelegationStrength("low");
  expect(withDelegationNote(delegate, "Spawn.")).toContain("only work that is large");
  setDelegationStrength("high");
  expect(withDelegationNote(delegate, "Spawn.")).toContain("every separable piece");
  expect(
    withDelegationNote({ packageId: "other", contributionId: "delegate-tool" }, "Spawn."),
  ).toBe("Spawn.");
});
