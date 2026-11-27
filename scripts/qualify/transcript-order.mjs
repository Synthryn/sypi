// Two turns that each say something before every tool call, with a client restart between and after:
// the saved transcript keeps every text segment and tool card in the order they happened, turn by turn.
import { writeFileSync } from "node:fs";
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
const turn = (tag) => ({
  steps: [
    { text: `${tag}: first I read the notes.`, ...read("notes.txt") },
    { text: `${tag}: now the todo list.`, ...read("todo.txt") },
  ],
  final: `${tag}: all done.`,
});
export const scripts = { "first errand": turn("one"), "second errand": turn("two") };

/** One line per row: who spoke, or which tool ran. */
const shape = (rows) =>
  rows.map((row) =>
    row.kind === "tool" ? `tool ${row.tool ?? ""}` : `${row.kind}:${row.content}`,
  );

function same(what, got, want) {
  const ok = got.join("|") === want.join("|");
  check(what, ok);
  if (!ok) console.log(got.join("\n"));
}

const EXPECTED = (tag, prompt) => [
  `user:${prompt}`,
  `assistant:${tag}: first I read the notes.`,
  "tool read",
  `assistant:${tag}: now the todo list.`,
  "tool read",
  `assistant:${tag}: all done.`,
];

export async function transcriptOrder({ run, out, model, log }) {
  let client = await connect(run.state);
  await useFakeModel(client, model);
  writeFileSync(join(run.workspace, "notes.txt"), "alpha\nbeta\n");
  writeFileSync(join(run.workspace, "todo.txt"), "one\ntwo\n");
  let stop = autoApprove(client);
  await sendMessage(client, "first errand");
  stop();
  const live = shape(await transcript(client));
  same(
    "one turn lists text, tool, text, tool, reply in order",
    live,
    EXPECTED("one", "first errand"),
  );
  await run.restart();
  client = await connect(run.state);
  stop = autoApprove(client);
  await sendMessage(client, "second errand");
  stop();
  const want = [...EXPECTED("one", "first errand"), ...EXPECTED("two", "second errand")];
  const second = shape(await transcript(client));
  same("a second turn lands below the first, in order", second, want);
  log(
    capture(run, join(out, "before-restart.png"), {
      settle: 4,
      cols: 120,
      rows: 60,
      cellsOnly: true,
    }),
  );
  await run.restart();
  client = await connect(run.state);
  const after = shape(await transcript(client));
  same("a reattached client shows the same order", after, want);
  log(
    capture(run, join(out, "after-restart.png"), {
      settle: 4,
      cols: 120,
      rows: 60,
      cellsOnly: true,
    }),
  );
}
