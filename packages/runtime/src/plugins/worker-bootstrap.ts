// Runs inside a plugin's worker thread before the plugin's own entry (see thread-placement.ts), so
// a plugin written for a process of its own runs unchanged.
import childProcess, { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

if (!parentPort) throw new Error("the plugin bootstrap runs only in a worker thread");
const port = parentPort;
const { cwd } = workerData as { readonly cwd: string };

// A process sees its own script as argv[1]; dropping this bootstrap's path lets self-respawning
// plugins re-run their entry.
process.argv.splice(1, 1);
// A thread shares the runtime's working directory and cannot change it.
process.cwd = () => cwd;

// The synchronous variants bypass ChildProcess; they block until done, so need only the cwd.
for (const name of ["spawnSync", "execSync", "execFileSync"] as const) {
  const run = childProcess[name] as (...args: unknown[]) => unknown;
  (childProcess as Record<string, unknown>)[name] = (...args: unknown[]) => {
    const at = args.findIndex(
      (arg, index) => index > 0 && typeof arg === "object" && arg !== null && !Array.isArray(arg),
    );
    if (at < 0) args.push({ cwd });
    else {
      const options = args[at] as { cwd?: string };
      args[at] = { ...options, cwd: options.cwd ?? cwd };
    }
    return run(...args);
  };
}
syncBuiltinESMExports();

const children = new Set<ChildProcess>();
// spawn, exec, execFile and fork all start their child through this method.
const prototype = ChildProcess.prototype as unknown as {
  spawn(this: ChildProcess, options: { detached?: boolean; cwd?: string }): unknown;
};

const spawn: (typeof prototype)["spawn"] = Reflect.get(prototype, "spawn");
prototype.spawn = function (options) {
  // A child otherwise starts in the runtime's real working directory.
  options.cwd ??= cwd;
  // A child the plugin detaches itself leaves the plugin's process group today too, so it stays
  // untracked and may outlive the plugin.
  if (options.detached) return Reflect.apply(spawn, this, [options]);
  // Its own process group, as the session anchor gave every child, so one group signal reaches
  // its descendants too.
  options.detached = true;
  const started = Reflect.apply(spawn, this, [options]);
  const pid = this.pid;
  if (pid !== undefined) {
    children.add(this);
    port.postMessage({ sypiChild: pid });
    // Sent after this thread reaped it: from then on the pid may belong to another process.
    this.once("exit", () => {
      children.delete(this);
      port.postMessage({ sypiChildExit: pid });
    });
  }
  return started;
};

// Signals reach only the main thread, so the host forwards SIGTERM to the plugin's handlers.
// Children are signalled from here, with the plugin, as one group signal reached both before; a
// child this thread has not reaped when it ends stays a zombie until the runtime exits.
port.on("message", (message) => {
  if (message === "SIGTERM") void terminate();
});
async function terminate() {
  for (const child of children) {
    try {
      process.kill(-(child.pid ?? 0), "SIGTERM");
    } catch {
      // Already gone.
    }
  }
  if (process.listenerCount("SIGTERM") > 0) {
    process.emit("SIGTERM", "SIGTERM");
    return;
  }
  // Without a handler SIGTERM ends the plugin, once its children are reaped (within the host's grace).
  await Promise.race([Promise.all([...children].map((child) => once(child, "exit"))), delay(100)]);
  process.exit(143);
}
// Listening must not keep a plugin alive that would otherwise exit.
port.unref();

const entry = process.argv[1];
if (!entry) throw new Error("plugin entry required");
// The entry is the installed plugin's, known only at run time.
await import(pathToFileURL(entry).href);
