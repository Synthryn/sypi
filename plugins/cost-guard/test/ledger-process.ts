/**
 * Another process on the ledger of a test: `<folder> record|raise|hold <session> <times>`. It opens the
 * ledger, writes "ready", and starts once it is given a line, so several can be made to start together.
 */
import { readSync, writeSync } from "node:fs";
import { Ledger } from "../src/ledger.ts";

const [, , directory = "", action = "", session = "", times = "1"] = process.argv;
const ledger = new Ledger(directory);
writeSync(1, "ready\n");
readSync(0, Buffer.alloc(1));
if (action === "raise") ledger.raise(session, 5, 100, Date.now());
else if (action === "record")
  for (let call = 0; call < Number(times); call++) {
    const usage = { input: 2, output: 1, cached: null, costUsd: 1 };
    ledger.record(
      {
        sessionId: session,
        model: "model",
        effectId: `${session}/${call}`,
        at: call,
        day: "2026-11-28",
      },
      usage,
      1,
      62,
    );
  }
else {
  const { locked } = await import("../src/lock.ts");
  locked(ledger.file, () => {
    writeSync(1, "held\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  });
}
