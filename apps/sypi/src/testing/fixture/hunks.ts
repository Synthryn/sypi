import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { FixtureScript } from "./runtime.ts";

const before = Array.from({ length: 30 }, (_, i) => `export const step${i} = ${i};`);
const after = before.map((line, i) =>
  i === 2 ? "export const step2 = compute(2);" : i === 14 ? "export const step14 = 140;" : line,
);
after.splice(27, 1);

/** An edit of three separate places waiting for a change-by-change review. */
export const hunks: FixtureScript = {
  async run(turn) {
    turn.begin("Tidy src/steps.ts: compute step 2, raise step 14 and drop step 27.");
    await turn.say("assistant-1", "assistant", "Three small changes in src/steps.ts. ");
    const diff = changePreview("src/steps.ts", `${before.join("\n")}\n`, `${after.join("\n")}\n`);
    const decision = await turn.approve("approval-1", {
      tool: "edit",
      arguments: "path: src/steps.ts",
      scope: "edits to src/steps.ts in this workspace",
      ...(diff === undefined ? {} : { diff }),
    });
    await turn.say("assistant-2", "assistant", `The edit was ${decision}.`);
  },
};
