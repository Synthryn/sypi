import { expect, it } from "vitest";
import { describeCommand } from "../../../../packages/runtime/src/plugins/backends/command.ts";

it("an approval names every word of the command and its folder", () => {
  expect(describeCommand(["node", "--test", "a b.js", "x\ny"], "packages/a")).toBe(
    'Run node --test "a b.js" "x\\ny" in packages/a',
  );
});
