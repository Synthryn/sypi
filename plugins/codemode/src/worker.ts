import { parentPort, workerData } from "node:worker_threads";
import type { ToolEntry } from "./catalog.ts";
import { runProgram } from "./execute.ts";
import type { ToolOutcome } from "./outcome.ts";
import type { Plain } from "./values.ts";

interface Job {
  readonly code: string;
  readonly tools: readonly ToolEntry[];
  readonly deadline: number;
  readonly maxToolCalls: number;
  readonly maxOutputBytes: number;
  readonly concurrency: number;
}
const port = parentPort;
if (!port) throw new Error("worker has no parent");
const job = workerData as Job;
const pending = new Map<number, (outcome: ToolOutcome) => void>();
let serial = 0;
port.on("message", (message: { id: number; outcome: ToolOutcome }) => {
  pending.get(message.id)?.(message.outcome);
  pending.delete(message.id);
});
const outcome = await runProgram({
  ...job,
  cancelled: () => false,
  callTool: (name: string, input: Plain) =>
    new Promise<ToolOutcome>((resolve) => {
      const id = ++serial;
      pending.set(id, resolve);
      port.postMessage({ kind: "call", id, name, input });
    }),
});
port.postMessage({ kind: "done", outcome });
