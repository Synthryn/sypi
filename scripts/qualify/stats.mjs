// /stats over real history: the runtime answers a few turns, the receipts it saved are moved to
// earlier days (as if the history had built up over a week), and a fresh client with an empty ledger
// opens /stats. The days come from the finish times the runtime recorded, not from watching.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  installPlugin,
  sendMessage,
  sleep,
  useFakeModel,
} from "./lib.mjs";

const DAY = 86_400_000;
export const scripts = {};

/** Every usage receipt file below `dir`. */
function receiptFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return receiptFiles(path);
    return /^[0-9a-f]{64}\.json$/u.test(entry.name) ? [path] : [];
  });
}

export async function stats({ run, out, model, log }) {
  const client = await connect(run.state);
  // The /stats page is the stats package's.
  await installPlugin(client, "stats");
  await useFakeModel(client, model);
  for (const text of ["first question", "second question", "third question", "fourth question"])
    await sendMessage(client, text);
  await sleep(500);
  const files = receiptFiles(run.state)
    .filter((path) => JSON.parse(readFileSync(path, "utf8")).kind === "provider-usage")
    .toSorted((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
  check(
    "each turn saved a receipt that carries a finish time",
    files.length >= 4 &&
      files.every((path) =>
        Number.isSafeInteger(JSON.parse(readFileSync(path, "utf8")).call.finishedAtMs),
      ),
  );
  const now = Date.now();
  files.forEach((path, index) => {
    const receipt = JSON.parse(readFileSync(path, "utf8"));
    receipt.call.finishedAtMs = now - (files.length - 1 - index) * 2 * DAY;
    writeFileSync(path, JSON.stringify(receipt));
  });
  log(
    capture(run, join(out, "stats-backfilled.png"), {
      settle: 4,
      rows: 44,
      cols: 150,
      cellsOnly: true,
      keys: ["/stats", "\r"],
    }),
  );
}
