// What the transcript and dock show when a turn does not go well, on the real runtime and a scripted
// model: a provider failure (card with Retry and the empty queue below it), the request limit
// (card with Continue), and a turn held on a file approval with a message queued behind it and the
// quit dialog that appears while work runs.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  sendMessage,
  sleep,
  startMessage,
  transcript,
  until,
  useFakeModel,
} from "./lib.mjs";

const read = { tool: "read", args: { path: "notes.txt", range: null } };
export const scripts = {
  "break the provider": { error: 500, message: "upstream exploded: model overloaded" },
  "loop forever": { steps: [read], loop: true },
  "read and wait": { steps: [read], final: "Finished." },
};

export async function failureCards({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model.provider);
  writeFileSync(join(run.workspace, "notes.txt"), "alpha\nbeta\n");
  const shot = (name, options) =>
    log(capture(run, join(out, name), { settle: 4, cellsOnly: true, ...options }));

  // 1. The provider fails: a card with the reason, Retry and Copy details; the queue is empty.
  await sendMessage(client, "please break the provider");
  check(
    "the failed turn is a failed assistant row",
    (await transcript(client)).some(
      (entry) => entry.kind === "assistant" && entry.status === "failed",
    ),
  );
  shot("failure-150.png", { cols: 150, rows: 44 });
  shot("failure-80.png", { cols: 80, rows: 36 });

  // 2. The turn makes more model requests than the profile allows: the limit card offers Continue.
  await client.peer.setContextSettings(client.profileId, {
    updates: { maxModelRequestsPerTurn: 2 },
  });
  const stop = autoApprove(client);
  await sendMessage(client, "loop forever please");
  stop();
  shot("limit-150.png", { cols: 150, rows: 44 });
  shot("limit-80.png", { cols: 80, rows: 36 });

  // 3. A turn held on a file approval, a message typed behind it (queued), then Ctrl+Q.
  // A spinner keeps the screen moving, and a capture waits for it to be still before it types.
  appendFileSync(join(run.home, "config", "settings.toml"), '\n[intent]\nspinner = ""\n');
  await startMessage(client, "read and wait please");
  await sleep(2500);
  shot("queued-150.png", { cols: 150, rows: 44, keys: ["second thing to do\r"] });
  shot("queued-80.png", { cols: 80, rows: 36 });
  shot("quit-150.png", { cols: 150, rows: 44, keys: ["\x11"] });
  shot("quit-80.png", { cols: 80, rows: 36, keys: ["\x11"] });
  const finish = autoApprove(client);
  await until("the held turn to finish", async () =>
    (await transcript(client)).some((entry) => entry.content === "Finished."),
  );
  finish();
}
