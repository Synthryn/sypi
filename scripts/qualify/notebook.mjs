// notebook end to end: the model reads a notebook (cells, outputs and a saved plot as In/Out cards),
// edits one cell (the call is approved, the file changes and the card shows the diff) and asks for a
// cell to run. The cards are captured.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  installPlugin,
  sendMessage,
  sleep,
  transcript,
  useFakeModel,
} from "./lib.mjs";

// A 1x1 PNG, enough to be saved and listed.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const BROKEN = "scores = [3, 5, 8]\ntotal = sum(scorez)\ntotal";
const FIXED = "scores = [3, 5, 8]\ntotal = sum(scores)\ntotal";
const NOTEBOOK = `${JSON.stringify(
  {
    cells: [
      {
        cell_type: "markdown",
        id: "intro",
        metadata: {},
        source: ["# Season scores\n", "Totals per team, then a plot."],
      },
      {
        cell_type: "code",
        execution_count: 1,
        id: "total",
        metadata: {},
        outputs: [
          {
            ename: "NameError",
            evalue: "name 'scorez' is not defined",
            output_type: "error",
            traceback: ["NameError: name 'scorez' is not defined"],
          },
        ],
        source: BROKEN,
      },
      {
        cell_type: "code",
        execution_count: 2,
        id: "plot",
        metadata: {},
        outputs: [
          { name: "stdout", output_type: "stream", text: ["3 teams\n"] },
          {
            data: { "image/png": PNG, "text/plain": ["<Figure size 640x480>"] },
            metadata: {},
            output_type: "display_data",
          },
        ],
        source: "print('3 teams')\nplt.bar(['a', 'b', 'c'], scores)",
      },
    ],
    metadata: { kernelspec: { display_name: "Python 3", language: "python", name: "python3" } },
    nbformat: 4,
    nbformat_minor: 5,
  },
  null,
  1,
)}\n`;
// The revision a read reports: the first 16 hex digits of the file's SHA-256.
const REVISION = `sha256:${createHash("sha256").update(NOTEBOOK).digest("hex").slice(0, 16)}`;

/** What the scripted model does for each prompt. */
export const scripts = {
  "show the notebook": { tool: "notebook.read", args: { path: "season.ipynb" } },
  "fix the typo": {
    tool: "notebook.edit",
    args: {
      path: "season.ipynb",
      action: "replace",
      id: "total",
      oldText: BROKEN,
      newText: FIXED,
      expectedRevision: REVISION,
    },
  },
  "run the cell": { tool: "notebook.run", args: { path: "season.ipynb", id: "total" } },
};

export async function notebook({ run, out, model, log }) {
  writeFileSync(join(run.workspace, "season.ipynb"), NOTEBOOK);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "notebook");
  await sleep(1500);
  await sendMessage(client, "show the notebook");
  await sleep(1500);
  log(capture(run, join(out, "notebook-1-read.png"), { settle: 4, rows: 60, cellsOnly: true }));
  await sendMessage(client, "fix the typo in the total cell");
  await sleep(1500);
  log(capture(run, join(out, "notebook-2-edit.png"), { settle: 4, rows: 60, cellsOnly: true }));
  await sendMessage(client, "run the cell");
  await sleep(1500);
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "the read listed the cells",
    tools.some(
      (entry) => /Season scores/u.test(entry.content) && /executionCount/u.test(entry.content),
    ),
  );
  const saved = join(run.workspace, ".sypi", "notebook");
  check(
    "the plot of the output was saved in the workspace",
    existsSync(saved) && readdirSync(saved).some((name) => name.endsWith(".png")),
  );
  const edited = JSON.parse(readFileSync(join(run.workspace, "season.ipynb"), "utf8"));
  check(
    "the edit replaced the cell's source and cleared its stale output",
    edited.cells[1].source.join("") === FIXED && edited.cells[1].outputs.length === 0,
  );
  check("the other cells kept their outputs", edited.cells[2].outputs.length === 2);
  check(
    "run named the code kernels package's tool",
    tools.some((entry) => /eval\.run/u.test(entry.content)),
  );
}
