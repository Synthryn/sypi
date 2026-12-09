import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import type * as ChildProcesses from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import {
  runOwnedCommand,
  startOwnedSession,
} from "../../../../packages/runtime/src/commands/process-runner.ts";

const bootstrapFailure = vi.hoisted(() => ({ mode: "none" as "none" | "sync" | "async" }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcesses>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args);
      if (bootstrapFailure.mode !== "none") {
        child.send = (...sendArgs) => {
          const error = new Error("bootstrap delivery failed");
          if (bootstrapFailure.mode === "sync") throw error;
          const callback = sendArgs.at(-1);
          if (typeof callback !== "function") throw new Error("missing send callback");
          queueMicrotask(() => callback(error));
          return false;
        };
      }
      return child;
    },
  };
});

const node = realpathSync(process.execPath);
const cwd = realpathSync(tmpdir());
const fixture = fileURLToPath(new URL("../../../fixtures/command-process.mjs", import.meta.url));
const env = { SYPI_COMMAND_FIXTURE: "owned-test" };
const outputLimit = 4_096;
const READINESS_TIMEOUT_MS = 1_000;
const PEER_CLEANUP_TIMEOUT_MS = 1_000;

function waitForOutput(
  child: ChildProcess,
  stream: "stdout" | "stderr",
  marker: string,
): Promise<void> {
  return new Promise((resolveReady, rejectReady) => {
    let output = "";
    const source = child[stream];
    if (!source) {
      rejectReady(new Error(`${stream} pipe is unavailable`));
      return;
    }
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      source.removeListener("data", onData);
      child.removeListener("error", onError);
      child.removeListener("close", onClose);
      if (error) rejectReady(error);
      else resolveReady();
    };
    const onData = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
      if (output.includes(marker)) finish();
    };
    const onError = (error: Error): void => finish(error);
    const onClose = (): void => finish(new Error(`${marker} was not emitted`));
    const timer = setTimeout(
      () => finish(new Error(`${marker} was not emitted within ${READINESS_TIMEOUT_MS}ms`)),
      READINESS_TIMEOUT_MS,
    );
    source.on("data", onData);
    child.once("error", onError);
    child.once("close", onClose);
  });
}

function waitForClose(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolveClosed, rejectClosed) => {
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("close", onClose);
      child.removeListener("error", onError);
      if (error) rejectClosed(error);
      else resolveClosed();
    };
    const onClose = (): void => finish();
    const onError = (error: Error): void => finish(error);
    const timer = setTimeout(
      () => finish(new Error(`child did not close within ${timeoutMs}ms`)),
      timeoutMs,
    );
    child.once("close", onClose);
    child.once("error", onError);
  });
}

it("owned command cancellation preserves output and unrelated processes", async () => {
  const peer = spawn(node, [fixture, "peer"], {
    cwd,
    env,
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let peerClosed = false;
  peer.once("close", () => {
    peerClosed = true;
  });
  const peerReady = waitForOutput(peer, "stdout", "peer-ready");

  try {
    await peerReady;
    const invalid = await runOwnedCommand({
      executable: "",
      argv: [fixture, "normal"],
      cwd,
      env,
      deadlineMs: 4_000,
      maxStdoutBytes: outputLimit,
      maxStderrBytes: outputLimit,
    });
    expect(invalid.status).toBe("rejected");
    expect(invalid.cleanup.status).toBe("not_started");

    const normal = await runOwnedCommand({
      executable: node,
      argv: [fixture, "normal"],
      cwd,
      env,
      deadlineMs: 1_500,
      cleanupBudgetMs: 300,
      terminationGraceMs: 80,
      maxStdoutBytes: outputLimit,
      maxStderrBytes: outputLimit,
    });
    expect(normal.status).toBe("exited");
    expect(normal.exitCode).toBe(0);
    expect(normal.cleanup).toMatchObject({
      status: "complete",
      groupEmpty: true,
      stdioClosed: true,
    });
    expect(normal.stdout.toString("utf8")).toBe(`normal:${cwd}:owned-test\n`);
    expect(normal.stderr.toString("utf8")).toBe("normal stderr\n");

    const capped = await runOwnedCommand({
      executable: node,
      argv: [fixture, "flood"],
      cwd,
      env,
      deadlineMs: 1_500,
      cleanupBudgetMs: 300,
      terminationGraceMs: 80,
      maxStdoutBytes: 8,
      maxStderrBytes: 9,
    });
    expect(capped.status).toBe("exited");
    expect(capped.stdout.toString("utf8")).toMatch(
      /^OOOO\n\[output truncated: \d+ bytes omitted\]\nOOOO$/u,
    );
    expect(capped.stderr.toString("utf8")).toMatch(
      /^EEEEE\n\[output truncated: \d+ bytes omitted\]\nEEEE$/u,
    );
    expect(capped.stdoutTruncated).toBe(true);
    expect(capped.stderrTruncated).toBe(true);

    const controller = new AbortController();
    let observedStdout = "";
    let observedStderr = "";
    let fixturePgid: number | undefined;
    let groupPresentAtReadiness = false;
    const cancelWhenReady = (): void => {
      if (
        observedStdout.includes("parent-ready") &&
        observedStdout.includes("child-ready") &&
        observedStderr.includes("parent-error-ready") &&
        observedStderr.includes("child-error-ready")
      ) {
        const match = /parent-pgid:(\d+)/u.exec(observedStdout);
        fixturePgid = match ? Number(match[1]) : undefined;
        if (fixturePgid !== undefined) {
          process.stderr.write(`fixture-owned-pgid:${fixturePgid}\n`);
          try {
            process.kill(-fixturePgid, 0);
            groupPresentAtReadiness = true;
          } catch {
            groupPresentAtReadiness = false;
          }
        }
        controller.abort();
        controller.abort();
      }
    };
    const cancelled = await runOwnedCommand({
      executable: node,
      argv: [fixture, "tree"],
      cwd,
      env,
      signal: controller.signal,
      deadlineMs: 3_000,
      cleanupBudgetMs: 750,
      terminationGraceMs: 150,
      maxStdoutBytes: outputLimit,
      maxStderrBytes: outputLimit,
      onStdout: (chunk) => {
        observedStdout += chunk.toString("utf8");
        cancelWhenReady();
      },
      onStderr: (chunk) => {
        observedStderr += chunk.toString("utf8");
        cancelWhenReady();
      },
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.stdout.toString("utf8")).toContain("parent-ready");
    expect(cancelled.stdout.toString("utf8")).toContain("child-ready");
    expect(cancelled.stderr.toString("utf8")).toContain("parent-error-ready");
    expect(cancelled.stderr.toString("utf8")).toContain("child-error-ready");
    expect(fixturePgid).toBeGreaterThan(0);
    expect(groupPresentAtReadiness).toBe(true);
    expect(cancelled.cleanup).toMatchObject({
      status: "complete",
      scope: "posix-process-group-only",
      groupEmpty: true,
      stdioClosed: true,
      detachedDescendants: "not_certified",
      signalSent: "SIGTERM",
    });

    const peerPong = waitForOutput(peer, "stdout", "peer-pong");
    if (!peer.stdin) throw new Error("unrelated peer stdin is unavailable");
    peer.stdin.write("ping\n");
    await peerPong;
    const peerPid = peer.pid;
    if (peerPid === undefined) throw new Error("unrelated peer did not start");
    expect(() => process.kill(peerPid, 0)).not.toThrow();
    expect(peer.exitCode).toBeNull();
    expect(peer.signalCode).toBeNull();
  } finally {
    if (!peerClosed) {
      const closed = waitForClose(peer, PEER_CLEANUP_TIMEOUT_MS);
      if (peer.exitCode === null && peer.signalCode === null) peer.kill("SIGTERM");
      await closed;
    }
  }
}, 10_000);

it("owned command cancellation escalates ignored SIGTERM to SIGKILL", async () => {
  const permitted = await runOwnedCommand({
    executable: node,
    argv: [fixture, "normal"],
    cwd,
    env,
    deadlineMs: 1_500,
    cleanupBudgetMs: 300,
    terminationGraceMs: 80,
    maxStdoutBytes: outputLimit,
    maxStderrBytes: outputLimit,
  });
  expect(permitted.status).toBe("exited");
  expect(permitted.exitCode).toBe(0);
  expect(permitted.stdout.toString("utf8")).toBe(`normal:${cwd}:owned-test\n`);

  const controller = new AbortController();
  const marker = "owned-sigterm-ignore-ready:";
  let observedStdout = "";
  let ownedPid: number | undefined;
  const running = runOwnedCommand({
    executable: node,
    argv: [
      "-e",
      [
        'process.on("SIGTERM", () => {});',
        `process.stdout.write(${JSON.stringify(marker)} + process.pid + "\\n");`,
        // A real child needs its own watchdog; parent fake timers cannot terminate it.
        "setTimeout(() => process.exit(2), 4_000);",
      ].join(" "),
    ],
    cwd,
    env,
    signal: controller.signal,
    deadlineMs: 3_000,
    cleanupBudgetMs: 750,
    terminationGraceMs: 150,
    maxStdoutBytes: outputLimit,
    maxStderrBytes: outputLimit,
    onStdout: (chunk) => {
      observedStdout = `${observedStdout}${chunk.toString("utf8")}`.slice(-128);
      const ready = /owned-sigterm-ignore-ready:(\d+)\n/u.exec(observedStdout);
      if (ready?.[1] && ownedPid === undefined) {
        ownedPid = Number(ready[1]);
        controller.abort();
      }
    },
  });
  try {
    const cancelled = await running;
    expect(ownedPid).toBeGreaterThan(0);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.signal).toBe("SIGKILL");
    expect(cancelled.cleanup).toMatchObject({
      status: "complete",
      scope: "posix-process-group-only",
      groupEmpty: true,
      stdioClosed: true,
      detachedDescendants: "not_certified",
      signalSent: "SIGKILL",
    });
  } finally {
    controller.abort();
    await running;
    expect(ownedPid, "owned readiness PID was not captured").toBeDefined();
    const groups = execFileSync("/bin/ps", ["-axo", "pgid="], { encoding: "utf8" });
    expect(groups.split("\n").map((pgid) => Number(pgid.trim()))).not.toContain(ownedPid);
  }
}, 8_000);

it("owned session pipes stdin and reports exit promptly", async () => {
  const liveFixture = fileURLToPath(
    new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
  );
  const session = startOwnedSession({
    executable: node,
    argv: [liveFixture, "runner-echo"],
    cwd,
    env,
    deadlineMs: 4000,
    maxStdoutBytes: 4096,
    maxStderrBytes: 4096,
    maxPendingStdinBytes: 16,
  });
  try {
    await expect(session.write(Buffer.alloc(17))).rejects.toThrow("capacity");
    await session.write(Buffer.from("hello"));
    expect((await session.exited).code).toBe(0);
    const result = await session.completed;
    expect(result.status).toBe("exited");
    expect(result.stdout.toString()).toBe("hello");
    expect(result.cleanup.status).toBe("complete");
  } finally {
    await session.stop();
  }
}, 5000);

async function reconcileDescendant(pid: number | undefined): Promise<void> {
  expect(pid, "descendant readiness must identify cleanup ownership").toBeDefined();
  const until = performance.now() + 3000;
  for (;;) {
    const census = execFileSync("/bin/ps", ["-axo", "pid="], { encoding: "utf8" });
    if (!census.split("\n").some((line) => Number(line.trim()) === pid)) return;
    if (performance.now() >= until) throw new Error("owned descendant cleanup incomplete");
    await delay(20);
  }
}

it("descendant surviving leader exit retains a live anchor through escalation", async () => {
  const liveFixture = fileURLToPath(
    new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
  );
  let descendant: number | undefined;
  const signals: string[] = [];
  const anchorStates: string[] = [];
  const kill = process.kill.bind(process);
  const observer = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid < 0) {
      const census = execFileSync("/bin/ps", ["-p", String(-pid), "-o", "stat="], {
        encoding: "utf8",
      });
      anchorStates.push(census.trim());
      signals.push(String(signal));
    }
    return kill(pid, signal);
  });
  const session = startOwnedSession({
    executable: node,
    argv: [liveFixture, "orphan"],
    cwd,
    env,
    deadlineMs: 4000,
    cleanupBudgetMs: 1000,
    maxStdoutBytes: 4096,
    maxStderrBytes: 4096,
    maxPendingStdinBytes: 16,
    onStdout: (chunk) => {
      const match = /descendant-ready:(\d+)/.exec(chunk.toString());
      if (match) descendant = Number(match[1]);
    },
  });
  try {
    expect((await session.exited).code).toBe(0);
    const result = await session.completed;
    expect(descendant).toBeGreaterThan(0);
    expect(result.cleanup.status).toBe("complete");
    expect(result.cleanup.signalSent).toBe("SIGKILL");
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(anchorStates).toHaveLength(2);
    expect(anchorStates.every((state) => state.length > 0 && !state.startsWith("Z"))).toBe(true);
    const census = execFileSync("/bin/ps", ["-axo", "pid="], { encoding: "utf8" });
    expect(census.split("\n").map((pid) => Number(pid.trim()))).not.toContain(descendant);
  } finally {
    await session.stop();
    observer.mockRestore();
    await reconcileDescendant(descendant);
  }
}, 5000);

it("closed stdio does not shorten owned-group termination grace", async () => {
  let descendant: number | undefined;
  const sent = new Map<string, number>();
  const kill = process.kill.bind(process);
  const observer = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid < 0) sent.set(String(signal), performance.now());
    return kill(pid, signal);
  });
  const session = startOwnedSession({
    executable: node,
    argv: [
      fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
      "orphan-grace",
    ],
    cwd,
    env,
    deadlineMs: 4000,
    cleanupBudgetMs: 1000,
    terminationGraceMs: 300,
    maxStdoutBytes: 4096,
    maxStderrBytes: 4096,
    maxPendingStdinBytes: 16,
    onStdout: (chunk) => {
      const match = /descendant-ready:(\d+)/.exec(chunk.toString());
      if (match) descendant = Number(match[1]);
    },
  });
  try {
    expect((await session.exited).code).toBe(0);
    const result = await session.completed;
    expect(result.cleanup.status).toBe("complete");
    expect(sent.get("SIGKILL")).toBeGreaterThanOrEqual((sent.get("SIGTERM") ?? Infinity) + 300);
  } finally {
    await session.stop();
    observer.mockRestore();
    await reconcileDescendant(descendant);
  }
}, 5000);

it("pending stdin bytes are bounded and recover before EOF", async () => {
  let ready!: (pid: number) => void;
  const readiness = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const session = startOwnedSession({
    executable: node,
    argv: [
      fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
      "runner-blocked",
    ],
    cwd,
    env,
    deadlineMs: 4000,
    maxStdoutBytes: 4096,
    maxStderrBytes: 4096,
    maxPendingStdinBytes: 3 * 65536,
    onStdout: (chunk) => {
      const match = /blocked:(\d+)/.exec(chunk.toString());
      if (match) ready(Number(match[1]));
    },
  });
  try {
    const pid = await readiness;
    const writes = [1, 2, 3].map(() => session.write(Buffer.alloc(65536)));
    const writing = Promise.all(writes);
    void writing.catch(() => {});
    await expect(session.write(Buffer.alloc(65536))).rejects.toThrow("capacity");
    process.kill(pid, "SIGUSR1");
    await writing;
    await session.write(Buffer.from("recovered"));
    session.closeInput();
    const result = await session.completed;
    expect(result.stdout.toString()).toContain(`eof:${3 * 65536 + 9}\n`);
    expect(result.cleanup.status).toBe("complete");
  } finally {
    await session.stop();
  }
}, 5000);

it("anchor exits after runtime death despite plugin Node startup options", async () => {
  const runtime = spawn(
    node,
    [
      fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
      "runtime-parent",
    ],
    { cwd, env: {}, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  runtime.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  let anchor: number | undefined;
  const members = (): number[] =>
    execFileSync("/bin/ps", ["-axo", "pid=,pgid="], {
      encoding: "utf8",
    })
      .split("\n")
      .map((row) => row.trim().split(/\s+/).map(Number))
      .filter(([, group]) => group === anchor)
      .map(([pid]) => Number(pid));
  const failures: unknown[] = [];
  try {
    await waitForOutput(runtime, "stdout", "runtime-ready:");
    anchor = Number(/runtime-ready:(\d+)/.exec(output)?.[1]);
    expect(anchor).toBeGreaterThan(0);
    expect(members()).toContain(anchor);
    runtime.kill("SIGKILL");
    const until = performance.now() + 800;
    while (members().includes(anchor) && performance.now() < until) await delay(20);
    expect(members()).not.toContain(anchor);
  } catch (error) {
    failures.push(error);
  } finally {
    if (anchor === undefined || !Number.isSafeInteger(anchor)) {
      const children = execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
      anchor = children
        .split("\n")
        .map((row) => row.trim().split(/\s+/).map(Number))
        .find(([, parent]) => parent === runtime.pid)?.[0];
    }
    runtime.kill("SIGKILL");
    if (anchor !== undefined) {
      for (const pid of members()) {
        try {
          process.kill(pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") failures.push(error);
        }
      }
      const until = performance.now() + 1000;
      while (members().length && performance.now() < until) await delay(20);
    }
    if (runtime.exitCode === null && runtime.signalCode === null) await waitForClose(runtime, 1000);
    runtime.stdout?.destroy();
    runtime.stderr?.destroy();
  }
  expect(members(), "independent process-group reconciliation").toEqual([]);
  if (failures.length) throw new AggregateError(failures, "parent-death regression failed");
}, 5000);

it("anchor-mediated spawn failure preserves diagnostic without anchor signal", async () => {
  const root = await mkdtemp(join(cwd, "sypi-spawn-"));
  const executable = join(root, "missing-interpreter");
  await writeFile(executable, "#!/unavailable/sypi-interpreter\n", { mode: 0o700 });
  const session = startOwnedSession({
    executable,
    argv: [],
    cwd,
    env,
    deadlineMs: 2000,
    cleanupBudgetMs: 800,
    maxStdoutBytes: 256,
    maxStderrBytes: 256,
    maxPendingStdinBytes: 16,
  });
  try {
    const result = await session.completed;
    expect(result.status).toBe("spawn_error");
    expect(result.error).toContain("ENOENT");
    expect(result.exitCode).toBeNull();
    expect(result.signal).toBeNull();
    expect(await session.exited).toEqual({ code: null, signal: null });
    expect(result.cleanup).toMatchObject({ status: "complete", signalSent: "SIGKILL" });
  } finally {
    expect((await session.stop()).cleanup.status).toBe("complete");
    await rm(root, { recursive: true, force: true });
  }
}, 4000);

it("session delivers Node-reserved cmd env entries unchanged", async () => {
  const session = startOwnedSession({
    executable: node,
    argv: ["-e", "process.stdout.write(process.env.cmd)"],
    cwd,
    env: { cmd: "NODE_TEST" },
    deadlineMs: 2000,
    cleanupBudgetMs: 800,
    maxStdoutBytes: 256,
    maxStderrBytes: 256,
    maxPendingStdinBytes: 16,
  });
  try {
    const result = await session.completed;
    expect(result.status).toBe("exited");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("NODE_TEST");
    expect(result.cleanup.status).toBe("complete");
  } finally {
    expect((await session.stop()).cleanup.status).toBe("complete");
  }
}, 4000);

it("session refuses oversized bootstrap env before spawning and permits bounded delivery", async () => {
  const input = {
    executable: node,
    argv: ["-e", "process.stdout.write(process.env.DATA)"],
    cwd,
    deadlineMs: 2000,
    cleanupBudgetMs: 800,
    maxStdoutBytes: 65536,
    maxStderrBytes: 256,
    maxPendingStdinBytes: 16,
  };
  const entries = Object.fromEntries(Array.from({ length: 1024 }, (_, i) => [`E${i}`, "v"]));
  for (const oversized of [
    { ...entries, DATA: "extra entry" },
    { DATA: "é".repeat(32768) },
    { DATA: "\n".repeat(32768) },
  ]) {
    const session = startOwnedSession({ ...input, env: oversized });
    try {
      const result = await session.completed;
      expect(result.status).toBe("rejected");
      expect(result.reason).toContain("bootstrap");
      expect(result.cleanup.status).toBe("not_started");
      expect(result.stdout.length).toBe(0);
    } finally {
      expect((await session.stop()).cleanup.status).toBe("not_started");
    }
  }
  const permitted = startOwnedSession({ ...input, env: { DATA: "é".repeat(16000) } });
  try {
    const result = await permitted.completed;
    expect(result.status).toBe("exited");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("é".repeat(16000));
    expect(result.cleanup.status).toBe("complete");
  } finally {
    expect((await permitted.stop()).cleanup.status).toBe("complete");
  }
}, 5000);

it("bootstrap send failures retire the owned anchor", async () => {
  for (const asynchronous of [false, true]) {
    bootstrapFailure.mode = asynchronous ? "async" : "sync";
    const session = startOwnedSession({
      executable: node,
      argv: ["-e", "process.stdout.write('unexpected spawn')"],
      cwd,
      env,
      deadlineMs: 2000,
      cleanupBudgetMs: 800,
      maxStdoutBytes: 256,
      maxStderrBytes: 256,
      maxPendingStdinBytes: 16,
    });
    try {
      const result = await session.completed;
      expect(result.status).toBe("spawn_error");
      expect(result.error).toContain("bootstrap delivery failed");
      expect(result.stdout.length).toBe(0);
      expect(result.cleanup.status).toBe("complete");
    } finally {
      bootstrapFailure.mode = "none";
      expect((await session.stop()).cleanup.status).toBe("complete");
    }
  }
}, 5000);

it.each(["exit-before-deadline", "exit-at-deadline", "deadline-first", "cancel-first"] as const)(
  "owned session settles once with labeled partial output: %s",
  async (ordering) => {
    const peer = spawn(node, [fixture, "peer"], {
      cwd,
      env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let peerClosed = false;
    peer.once("close", () => {
      peerClosed = true;
    });
    const peerReady = waitForOutput(peer, "stdout", "peer-ready");
    try {
      await peerReady;
      let stdout = "";
      let stderr = "";
      let resolveReady!: () => void;
      const ready = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      const observeReady = (): void => {
        if (stdout === "partial stdout: ready\n" && stderr === "partial stderr: ready\n")
          resolveReady();
      };
      const controller = new AbortController();
      // Integer clock values keep the exact boundary independent of floating-point rounding.
      const startedAt = Math.floor(performance.now());
      const clock =
        ordering === "exit-before-deadline" || ordering === "exit-at-deadline"
          ? vi.spyOn(performance, "now").mockReturnValue(startedAt)
          : undefined;
      const session = startOwnedSession({
        executable: node,
        argv: [fixture, "exit-on-input"],
        cwd,
        env,
        signal: controller.signal,
        deadlineMs: 3_000,
        cleanupBudgetMs: 1_000,
        terminationGraceMs: 80,
        maxStdoutBytes: 8,
        maxStderrBytes: 9,
        maxPendingStdinBytes: 16,
        onStdout: (chunk) => {
          stdout += chunk.toString("utf8");
          observeReady();
        },
        onStderr: (chunk) => {
          stderr += chunk.toString("utf8");
          observeReady();
        },
      });
      const readinessTimer = setTimeout(() => controller.abort(), READINESS_TIMEOUT_MS);
      try {
        await Promise.race([
          ready,
          session.completed.then(() => {
            throw new Error("session completed before the pipe readiness barrier");
          }),
        ]);
        clearTimeout(readinessTimer);
        if (clock) {
          clock.mockReturnValue(startedAt + 2_000 - (ordering === "exit-before-deadline" ? 1 : 0));
          await session.write(Buffer.from("exit\n"));
          await session.exited;
          clock.mockRestore();
        } else if (ordering === "cancel-first") {
          controller.abort();
          controller.abort();
        }
        const stopping = ordering === "deadline-first" ? [] : [session.stop(), session.stop()];
        const result = await session.completed;
        expect(result.status).toBe(
          ordering === "exit-before-deadline"
            ? "exited"
            : ordering === "cancel-first"
              ? "cancelled"
              : "timed_out",
        );
        expect(result.exitCode).toBe(clock ? 0 : null);
        expect(result.cause).toBeUndefined();
        expect(result.stdout.toString("utf8")).toBe(
          "part\n[output truncated: 14 bytes omitted]\nady\n",
        );
        expect(result.stderr.toString("utf8")).toBe(
          "parti\n[output truncated: 13 bytes omitted]\nady\n",
        );
        expect(result.stdoutTruncated).toBe(true);
        expect(result.stderrTruncated).toBe(true);
        expect(result.cleanup).toMatchObject({
          status: "complete",
          groupEmpty: true,
          stdioClosed: true,
        });
        controller.abort();
        controller.abort();
        // test-lint-allow vacuous-universal: the awaited array always holds the two session.stop() outcomes.
        for (const outcome of await Promise.all([...stopping, session.stop(), session.stop()]))
          expect(outcome).toBe(result);
        expect(await session.completed).toBe(result);

        const pong = waitForOutput(peer, "stdout", "peer-pong");
        if (!peer.stdin) throw new Error("unrelated peer stdin is unavailable");
        peer.stdin.write("ping\n");
        await pong;
        expect(peer.exitCode).toBeNull();
        expect(peer.signalCode).toBeNull();
      } finally {
        clearTimeout(readinessTimer);
        clock?.mockRestore();
        controller.abort();
        expect((await session.stop()).cleanup.status).toBe("complete");
      }
    } finally {
      if (!peerClosed) {
        const closed = waitForClose(peer, PEER_CLEANUP_TIMEOUT_MS);
        if (peer.exitCode === null && peer.signalCode === null) peer.kill("SIGTERM");
        await closed;
      }
    }
  },
  6_000,
);
