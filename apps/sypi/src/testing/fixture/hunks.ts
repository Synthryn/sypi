import { files } from "./files.ts";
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

const LONG = `const message = "${"a very long line that must end in an ellipsis or wrap, never run off the edge ".repeat(4)}";`;

/** A finished edit with a long three-hunk diff, long lines included: the card shows the large-diff summary. */
export const bigdiff: FixtureScript = {
  async run(turn) {
    turn.begin("Rework src/steps.ts.");
    const hunk = (start: number, tag: string) => [
      `@@ -${start},11 +${start},12 @@`,
      ...Array.from({ length: 4 }, (_, i) => ` export const keep${start + i} = ${i};`),
      ...Array.from({ length: 3 }, (_, i) => `-export const ${tag}${i} = ${i};`),
      `-${LONG}`,
      ...Array.from({ length: 4 }, (_, i) => `+export const ${tag}${i} = compute(${i});`),
      `+${LONG.replace("very long", "much longer")}`,
      ...Array.from({ length: 3 }, (_, i) => ` export const tail${start + i} = ${i};`),
    ];
    const diff = [
      "--- a/src/steps.ts",
      "+++ b/src/steps.ts",
      ...hunk(3, "a"),
      ...hunk(40, "b"),
      ...hunk(90, "c"),
    ].join("\n");
    await turn.tool("tool-edit-1", "edit", JSON.stringify({ path: "src/steps.ts", diff }), [
      "Applied 3 hunks to src/steps.ts\n",
    ]);
    await turn.say("assistant-1", "assistant", "Three hunks landed in src/steps.ts.");
  },
};

/** The scenes of file tool cards: edits as diffs, and what the file tools return. */
export const fileScenes = { hunks, bigdiff, files } as const;
