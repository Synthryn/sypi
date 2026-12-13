import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  reapStaleSessions,
  sessionRegistryDirectory,
} from "../../../../packages/runtime/src/commands/session-registry.ts";
import type { PlacedSession } from "../../../../packages/runtime/src/plugins/placement.ts";
import {
  threadPlacement,
  type ThreadPlacementOptions,
} from "../../../../packages/runtime/src/plugins/thread-placement.ts";

// Plugins here are real threads and OS processes, so waits poll real state; fake timers cannot drive them.
const node = realpathSync(process.execPath);
let root: string;
const sessions: PlacedSession[] = [];

beforeEach(async () => {
  root = realpathSync(await mkdtemp(join(tmpdir(), "sypi-thread-")));
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.stop()));
  await rm(root, { recursive: true, force: true });
});

/** Starts `source` as a plugin entry in a thread; `output` collects what it writes to stdout. */
function plugin(source: string, options: ThreadPlacementOptions = {}) {
  const entry = join(root, `plugin-${sessions.length}.mjs`);
  writeFileSync(entry, source);
  const output: Buffer[] = [];
  const session = threadPlacement(options).start({
    executable: node,
    argv: ["--v8-pool-size=1", entry, "extra"],
    cwd: root,
    env: { PLUGIN_ROOT: root },
    stateRoot: root,
    onStdout: (chunk) => output.push(chunk),
  });
  sessions.push(session);
  const text = () => Buffer.concat(output).toString();
  const line = async (pattern: RegExp) => {
    for (let i = 0; i < 200 && !pattern.test(text()); i++) await delay(10);
    return pattern.exec(text())?.[1];
  };
  return { session, text, line };
}

const groupGone = (pgid: number) => {
  try {
    process.kill(-pgid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
};

const echo = `
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (l) => process.stdout.write("echo:" + l + "\\n"))
  .on("close", () => process.exit(0));
`;

it("frames round-trip and a drained plugin ends on stdin close without being killed", async () => {
  const { session, line } = plugin(echo);
  await session.write(Buffer.from("hello\n"));
  expect(await line(/echo:(\w+)/)).toBe("hello");
  session.closeInput();
  const result = await session.completed;
  expect(result).toMatchObject({ status: "exited", exitCode: 0 });
  expect(result.cleanup).toMatchObject({ status: "complete", signalSent: null });
});

it("a plugin sees its own entry, arguments, working directory and environment", async () => {
  const { session, text } = plugin(`
    import { execFile, execFileSync } from "node:child_process";
    const sync = execFileSync("pwd", { encoding: "utf8" }).trim();
    execFile("pwd", (error, async) => {
      const seen = [process.argv.slice(1), process.cwd(), sync, async.trim(), process.env];
      process.stdout.write(JSON.stringify(seen));
      process.exit(0);
    });
  `);
  await session.completed;
  const [argv, cwd, sync, async, env] = JSON.parse(text()) as [
    string[],
    string,
    string,
    string,
    object,
  ];
  expect(argv).toEqual([join(root, "plugin-0.mjs"), "extra"]);
  expect([cwd, realpathSync(sync), realpathSync(async)]).toEqual([root, root, root]);
  expect(env).toEqual({ PLUGIN_ROOT: root });
});

it("a plugin's frames reach only the host, never the runtime's own stdout", async () => {
  // The runtime's stdout is the terminal the client draws on.
  const write = vi.spyOn(process.stdout, "write");
  try {
    const { session, text } = plugin(`process.stdout.write("frame-7f3a\\n"); process.exit(0);`);
    await session.completed;
    expect(text()).toBe("frame-7f3a\n");
    expect(write.mock.calls.filter(([chunk]) => String(chunk).includes("frame-7f3a"))).toEqual([]);
  } finally {
    write.mockRestore();
  }
});

it("a frame written right before process.exit still arrives", async () => {
  const { session, text } = plugin(`
    process.stdout.write("x".repeat(200000) + "\\nlast\\n");
    process.exit(3);
  `);
  expect((await session.completed).exitCode).toBe(3);
  expect(text().endsWith("\nlast\n")).toBe(true);
});

it("stop runs the plugin's SIGTERM cleanup before ending the thread", async () => {
  const marker = join(root, "cleaned");
  const { session, line } = plugin(`
    import { writeFileSync } from "node:fs";
    process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(marker)}, "clean"); process.exit(0); });
    setInterval(() => {}, 1000);
    process.stdout.write("ready:1\\n");
  `);
  await line(/ready:(1)/);
  const result = await session.stop();
  expect(readFileSync(marker, "utf8")).toBe("clean");
  expect(result).toMatchObject({ status: "cancelled", exitCode: 0 });
  expect(result.cleanup.status).toBe("complete");
});

it("what an owner chained on completed has run by the time stop returns", async () => {
  // The host releases its state lease on `completed`; removal checks leases right after stop.
  const { session } = plugin(echo);
  const order: string[] = [];
  void session.completed.then(() => order.push("completed"));
  await session.stop();
  order.push("stopped");
  expect(order).toEqual(["completed", "stopped"]);
});

it("a busy loop is terminated within the cleanup budget while the runtime keeps running", async () => {
  const { session, line } = plugin(`process.stdout.write("spinning:1\\n"); for (;;) {}`);
  await line(/spinning:(1)/);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  const started = Date.now();
  const result = await session.stop();
  clearInterval(timer);
  // The default budget is 1000 ms from stop, grace included.
  expect(Date.now() - started).toBeLessThan(1200);
  expect(ticks).toBeGreaterThan(3);
  expect(result.cleanup).toMatchObject({ status: "complete", signalSent: "SIGKILL" });
});

it("a throw, a rejection or an out-of-memory heap ends only that plugin's thread", async () => {
  const thrown = plugin(`setTimeout(() => { throw new Error("boom"); }, 0);`);
  const rejected = plugin(`Promise.reject(new Error("nope"));`);
  const oom = plugin(`const keep = []; for (;;) keep.push(new Array(100000).fill({}));`, {
    maxOldGenerationSizeMb: 16,
  });
  const healthy = plugin(echo);
  expect(await thrown.session.completed).toMatchObject({
    exitCode: 1,
    error: expect.stringContaining("boom"),
  });
  expect(await rejected.session.completed).toMatchObject({
    exitCode: 1,
    error: expect.stringContaining("nope"),
  });
  expect(await oom.session.completed).toMatchObject({
    exitCode: 1,
    error: expect.stringContaining("ERR_WORKER_OUT_OF_MEMORY"),
  });
  await healthy.session.write(Buffer.from("alive\n"));
  expect(await healthy.line(/echo:(\w+)/)).toBe("alive");
}, 20000);

const sleeper = `
  import { spawn } from "node:child_process";
  const child = spawn("sleep", ["1000"], { stdio: "ignore" });
  process.stdout.write("child:" + child.pid + "\\n");
  setInterval(() => {}, 1000);
`;

it("a child the plugin started is gone, with its group, after stop", async () => {
  const { session, line } = plugin(sleeper);
  const pid = Number(await line(/child:(\d+)/));
  expect(groupGone(pid)).toBe(false);
  expect((await session.stop()).cleanup.status).toBe("complete");
  expect(groupGone(pid)).toBe(true);
});

it("a child that ignores SIGTERM is killed with its group once the grace runs out", async () => {
  const { session, line } = plugin(`
    import { spawn } from "node:child_process";
    const child = spawn("sh", ["-c", 'trap "" TERM; echo up; while :; do sleep 1; done'], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    child.stdout.once("data", () => process.stdout.write("child:" + child.pid + "\\n"));
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);
  `);
  const pid = Number(await line(/child:(\d+)/));
  const result = await session.stop();
  expect(result.cleanup).toMatchObject({ status: "complete", signalSent: "SIGKILL" });
  // Killed while the thread still ran, the child was reaped by it: no zombie is left behind.
  expect(() => process.kill(-pid, 0)).toThrow(/ESRCH/);
});

/** Whether `pid` can no longer run: gone, or a zombie (EPERM to its group on macOS, Z on Linux). */
const cannotRun = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
  } catch {
    return true;
  }
  return process.platform === "linux" && /\) Z /u.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
};

it("a stuck thread's SIGTERM-ignoring child is killed and cleanup completes within the budget", async () => {
  const { session, line } = plugin(`
    import { spawn } from "node:child_process";
    const child = spawn("sh", ["-c", 'trap "" TERM; echo up; while :; do sleep 1; done'], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    child.stdout.once("data", () => process.stdout.write("child:" + child.pid + "\\n"));
    // Never yields again, so the thread cannot reap the child.
    process.on("SIGTERM", () => { for (;;) {} });
    setInterval(() => {}, 1000);
  `);
  const pid = Number(await line(/child:(\d+)/));
  const started = Date.now();
  const result = await session.stop();
  expect(result.cleanup).toMatchObject({ status: "complete", signalSent: "SIGKILL" });
  expect(Date.now() - started).toBeLessThan(1000);
  expect(cannotRun(pid)).toBe(true);
});

it("after a runtime crash the next runtime's census reaps a registered child", async () => {
  const { line } = plugin(sleeper, { registerAfterMs: 0 });
  const pid = Number(await line(/child:(\d+)/));
  const registry = sessionRegistryDirectory(root);
  for (let i = 0; i < 100 && !existsSync(join(registry, String(pid))); i++) await delay(10);
  const file = join(registry, String(pid));
  const [, started] = readFileSync(file, "utf8").split("\n");
  // The owning runtime is now a pid that has exited.
  writeFileSync(file, `${spawnSync("true").pid}\n${started}`);
  expect(await reapStaleSessions(registry)).toBe(1);
  for (let i = 0; i < 100 && !groupGone(pid); i++) await delay(10);
  expect(readdirSync(registry)).toEqual([]);
});

it("a thread reports its own heap and CPU time and its children's groups, and nothing once stopped", async () => {
  const started = performance.now();
  const { session, line } = plugin(`
    import { spawn } from "node:child_process";
    globalThis.kept = Buffer.alloc(32 * 1024 * 1024, 1).toString("latin1");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    process.stdout.write("child:" + child.pid + "\\n");
    setInterval(() => {}, 1000);
  `);
  const pid = Number(await line(/child:(\d+)/));
  let usage = await session.usage?.();
  for (let i = 0; i < 200; i++) {
    if (usage?.groups.includes(pid)) break;
    await delay(10);
    usage = await session.usage?.();
  }
  expect(usage?.groups).toEqual([pid]);
  // The 32 MB string lives on the thread's heap.
  expect(usage?.thread?.heapBytes).toBeGreaterThan(32 * 1_048_576);
  expect(usage?.thread?.cpuSeconds).toBeGreaterThan(0);
  // One thread cannot use more CPU time than the wall time it has run.
  expect(usage?.thread?.cpuSeconds).toBeLessThan((performance.now() - started) / 1000 + 0.1);
  await session.stop();
  expect(await session.usage?.()).toBeUndefined();
});

/** Exited children of this runtime that nobody reaped. */
const zombies = () =>
  spawnSync("ps", ["-axo", "ppid=,stat="], { encoding: "utf8" })
    .stdout.split("\n")
    .filter((row) => {
      const [ppid, stat] = row.trim().split(/\s+/u);
      return Number(ppid) === process.pid && stat?.startsWith("Z");
    }).length;

it("repeated enable and disable of a plugin with children leaves no zombies", async () => {
  const before = zombies();
  const child = `spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })`;
  const sources = [
    // Kills its child and exits at once, as plugins do on shutdown.
    `import { spawn } from "node:child_process";
     const child = ${child};
     process.stdout.write("ready\\n");
     process.stdin.on("end", () => { child.kill(); process.exit(0); }).resume();`,
    // Leaves its child running and exits.
    `import { spawn } from "node:child_process";
     ${child};
     process.stdout.write("ready\\n");
     process.stdin.on("end", () => process.exit(0)).resume();`,
    // Never exits by itself: disabled through stop.
    `import { spawn } from "node:child_process";
     ${child};
     process.stdout.write("ready\\n");
     setInterval(() => {}, 1000);`,
  ];
  for (let cycle = 0; cycle < 3; cycle++)
    for (const [index, source] of sources.entries()) {
      const { session, line } = plugin(source);
      await line(/(ready)/);
      if (index < 2) session.closeInput();
      expect((await (index < 2 ? session.completed : session.stop())).cleanup.status).toBe(
        "complete",
      );
    }
  expect(zombies()).toBe(before);
});

it("a thread whose exit outlasts the grace still reaps a child that ignores SIGTERM", async () => {
  const before = zombies();
  const { session, line } = plugin(
    `import { spawn } from "node:child_process";
     spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], {
       stdio: "ignore",
     });
     // Gives the child time to trap SIGTERM.
     setTimeout(() => process.stdout.write("ready\\n"), 300);
     setInterval(() => {}, 1000);`,
    { terminationGraceMs: 20 },
  );
  await line(/(ready)/);
  expect((await session.stop()).cleanup.status).toBe("complete");
  expect(zombies()).toBe(before);
});

it("a plugin exiting by itself kills and reaps a child that ignores SIGTERM", async () => {
  const before = zombies();
  const { session, line } = plugin(
    `import { spawn } from "node:child_process";
     spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], {
       stdio: "ignore",
     });
     // Gives the child time to trap SIGTERM.
     setTimeout(() => process.stdout.write("ready\\n"), 300);
     process.stdin.on("end", () => process.exit(0)).resume();`,
  );
  await line(/(ready)/);
  session.closeInput();
  expect((await session.completed).cleanup.status).toBe("complete");
  expect(zombies()).toBe(before);
});

it("a plugin exiting by itself lets its children handle SIGTERM before they are killed", async () => {
  const marker = join(root, "terminated");
  const { session, line } = plugin(
    `import { spawn } from "node:child_process";
     import { writeFileSync } from "node:fs";
     spawn(process.execPath, ["-e", ${JSON.stringify(
       `process.on("SIGTERM", () => { require("node:fs").writeFileSync(${JSON.stringify(marker)}, ""); process.exit(0); }); setInterval(() => {}, 1000)`,
     )}], { stdio: "ignore" });
     setTimeout(() => process.stdout.write("ready\\n"), 300);
     process.stdin.on("end", () => process.exit(0)).resume();`,
  );
  await line(/(ready)/);
  session.closeInput();
  expect((await session.completed).cleanup.status).toBe("complete");
  expect(existsSync(marker)).toBe(true);
});

const detached: number[] = [];
afterEach(() => {
  for (const pid of detached.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});

it("a child the plugin detached itself outlives the plugin's exit", async () => {
  const { session, line } = plugin(
    `import { spawn } from "node:child_process";
     const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
     child.unref();
     process.stdout.write(\`pid \${child.pid}\\n\`);
     process.stdin.on("end", () => process.exit(0)).resume();`,
  );
  const pid = Number(await line(/pid (\d+)/));
  detached.push(pid);
  session.closeInput();
  expect((await session.completed).cleanup.status).toBe("complete");
  expect(() => process.kill(pid, 0)).not.toThrow();
});

it("a second exit while the first reaps still leaves no zombie", async () => {
  const before = zombies();
  const { session, line } = plugin(
    `import { spawn } from "node:child_process";
     spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], {
       stdio: "ignore",
     });
     setTimeout(() => process.stdout.write("ready\\n"), 300);
     process.stdin.on("end", () => {
       setTimeout(() => process.exit(1), 20);
       process.exit(0);
     }).resume();`,
  );
  await line(/(ready)/);
  session.closeInput();
  expect((await session.completed).cleanup.status).toBe("complete");
  expect(zombies()).toBe(before);
});
