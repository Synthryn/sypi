/**
 * Another process on the ledger of a test: `<folder> <project> <times>`. It opens the ledger, writes
 * "ready", and counts that many requests once it is given a line, so several can start together.
 */
import { readSync, writeSync } from "node:fs";
import { DEFAULTS } from "../src/config.ts";
import { Recorder } from "../src/observe.ts";
import { Store } from "../src/store.ts";

const [, , directory = "", project = "", times = "1"] = process.argv;
const at = new Date(2026, 10, 28, 12, 0, 0).getTime();
const recorder = new Recorder(new Store(directory), project, () => at);
writeSync(1, "ready\n");
readSync(0, Buffer.alloc(1));
for (let call = 0; call < Number(times); call++)
  recorder.record(
    {
      phase: "compaction.waiting",
      context: { kind: "operation", scope: { sessionId: project, runId: "run" } },
      eventId: `${project}-${call}`,
      revision: "1",
      outcome: "pending",
      relatedId: null,
      subject: { kind: "none" },
    } as never,
    DEFAULTS,
  );
