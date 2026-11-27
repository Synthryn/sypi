// A turn that thinks aloud between tool calls, on the real runtime: the transcript draws it as one
// assistant bubble with a single label (grouping is the `transcript.groupReplies` setting).
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  sendMessage,
  transcript,
  useFakeModel,
} from "./lib.mjs";

const read = (path) => ({ tool: "read", args: { path, range: null } });
export const scripts = {
  "tidy the project": {
    steps: [
      { text: "First I will look at what is here.", ...read("notes.txt") },
      { text: "Now the todo list.", ...read("todo.txt") },
      { ...read("notes.txt") },
    ],
    final: "All tidy.",
  },
};

export async function transcriptGroup({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model.provider);
  writeFileSync(join(run.workspace, "notes.txt"), "alpha\nbeta\n");
  writeFileSync(join(run.workspace, "todo.txt"), "one\ntwo\n");
  const stop = autoApprove(client);
  await sendMessage(client, "please tidy the project");
  stop();
  const rows = await transcript(client);
  check(
    "the runtime saved the turn as three tool rows and the closing reply",
    rows.filter((entry) => entry.kind === "tool").length === 3 &&
      rows.some((entry) => entry.kind === "assistant" && entry.content === "All tidy."),
  );
  log(
    capture(run, join(out, "group-150.png"), { settle: 4, cols: 150, rows: 50, cellsOnly: true }),
  );
  log(capture(run, join(out, "group-80.png"), { settle: 4, cols: 80, rows: 40, cellsOnly: true }));
  // The setting that keeps one bubble per row (what the client drew before grouping).
  appendFileSync(
    join(run.home, "config", "settings.toml"),
    "\n[transcript]\ngroupReplies = false\n",
  );
  log(
    capture(run, join(out, "separate-150.png"), {
      settle: 4,
      cols: 150,
      rows: 50,
      cellsOnly: true,
    }),
  );
}
