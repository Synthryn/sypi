// Stream rules end to end with the shipped default rules: a reply that mentions a TODO is counted and
// reminded, a reply that carries a secret-like string stops the next request, and /rules shows both
// with their hit counts and the stop. Captured as the panel after each.
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
} from "./lib.mjs";

export const scripts = {
  "mention a todo": { steps: [{ text: "Parser fixed. TODO: the empty file case." }] },
  "carry on": { steps: [{ text: "Noted, adding it to the list." }] },
  "reveal the key": { steps: [{ text: "The key is sk-abcdefghijklmnopqrstuvwx" }] },
  "then what": { steps: [{ text: "This reply must never be requested." }] },
};

/** The newest /rules panel's text, one node per line. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "stream-rules",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function streamRules({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "stream-rules");
  await sleep(1500);
  const shot = (name) =>
    log(capture(run, join(out, name), { settle: 3, rows: 50, cellsOnly: true }));

  // Checkpoint 1: a TODO in a reply is read on the next request; /rules counts it.
  await sendMessage(client, "please mention a todo");
  await sendMessage(client, "carry on");
  await pluginCommand(client, "rules", "");
  await until("the todo rule's hit", async () =>
    (await panel(client)).includes("todo-mentioned · 1 hit"),
  );
  shot("stream-rules-1-reminded.png");

  // Checkpoint 2: a secret-like reply stops the following request; the turn fails and /rules says why.
  await sendMessage(client, "reveal the key");
  await sendMessage(client, "then what");
  const rows = await transcript(client);
  check(
    "the request after the secret did not go on: its turn failed and got no reply",
    rows.some((entry) => entry.kind === "assistant" && entry.status === "failed") &&
      !rows.some((entry) => /must never be requested/u.test(entry.content ?? "")),
  );
  const failed = rows.findLast((entry) => entry.kind === "assistant" && entry.status === "failed");
  check(
    "the failed turn names the package and its reason, not a blocked session",
    failed?.title !== "session cannot continue" &&
      /^Stopped by Stream rules: .*secret/u.test(failed?.content ?? "") &&
      !(failed?.content ?? "").includes("sk-abcdefgh"),
  );
  await pluginCommand(client, "rules", "");
  await until("the stop to be shown", async () =>
    (await panel(client)).includes("stopped this turn"),
  );
  const shown = await panel(client);
  check(
    "the panel counts the stop and keeps the secret out",
    shown.includes("secret-in-output · 1 hit") && !shown.includes("sk-abcdefgh"),
  );
  shot("stream-rules-2-stopped.png");
}
