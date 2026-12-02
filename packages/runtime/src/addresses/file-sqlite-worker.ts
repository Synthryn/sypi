import { parentPort, workerData } from "node:worker_threads";
import { silenceSqliteExperimentalWarning } from "../sqlite-warning.ts";
import { runSqlite, type SqliteRequest } from "./file-sqlite.ts";

silenceSqliteExperimentalWarning();
const port = parentPort;
const send = port?.postMessage.bind(port);
try {
  send?.({ ok: await runSqlite(workerData as SqliteRequest) });
} catch (error) {
  send?.({ error: error instanceof Error ? error.message : String(error) });
}
