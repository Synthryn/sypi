import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import type * as ChildProcesses from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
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
// Far past any test: a slow machine must not reach the deadline or run out of cleanup time.
const unhurried = { deadlineMs: 120_000, cleanupBudgetMs: 60_000 };

// No private deadline: a slow machine is not a failure, and the test timeout bounds a real hang.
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
    source.on("data", onData);
    child.once("error", onError);
    child.once("close", onClose);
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
      ...unhurried,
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
      ...unhurried,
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
      ...unhurried,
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
      ...unhurried,
      // The tree ends on SIGTERM by itself; the grace must not turn that into a SIGKILL.
      terminationGraceMs: 30_000,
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
      const closed = once(peer, "close");
      if (peer.exitCode === null && peer.signalCode === null) peer.kill("SIGTERM");
      await closed;
    }
  }
});

it("owned command cancellation escalates ignored SIGTERM to SIGKILL", async () => {
  const permitted = await runOwnedCommand({
    executable: node,
    argv: [fixture, "normal"],
    cwd,
    env,
    ...unhurried,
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
        // Orphan guard only, far past any test.
        "setTimeout(() => process.exit(2), 60_000);",
      ].join(" "),
    ],
    cwd,
    env,
    signal: controller.signal,
    ...unhurried,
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
});

it("owned session pipes stdin and reports exit promptly", async () => {
  const liveFixture = fileURLToPath(
    new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url),
  );
  const session = startOwnedSession({
    executable: node,
    argv: [liveFixture, "runner-echo"],
    cwd,
    env,
    ...unhurried,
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
});

// A container without a reaping init keeps a killed server's children as zombies. They can run no
// code, so they must not hold the group open. Perl leaves one behind: its parent quits the group
// and never waits for it.
it("hands bytes over on file descriptor 3, and only when there are some", async () => {
  const read = `let said; try { said = require("node:fs").readFileSync(3).toString("hex") } catch { said = "none" }
    process.stdout.write(said)`;
  const input = {
    executable: node,
    argv: ["-e", read],
    cwd,
    env: {},
    ...unhurried,
    maxStdoutBytes: 100,
    maxStderrBytes: 100,
  };
  const said = async (fd3?: Uint8Array) => {
    const given = fd3 === undefined ? input : { ...input, fd3 };
    const heard: string[] = [];
    const session = startOwnedSession({
      ...given,
      maxPendingStdinBytes: 1,
      onStdout: (chunk) => heard.push(chunk.toString()),
    });
    await session.completed;
    return [(await runOwnedCommand(given)).stdout.toString(), heard.join("")];
  };
  expect(await said(new Uint8Array([0, 255, 10]))).toEqual(["00ff0a", "00ff0a"]);
  expect(await said()).toEqual(["none", "none"]);
  const ignored = await runOwnedCommand({ ...input, argv: ["-e", ""], fd3: Buffer.alloc(1 << 24) });
  expect(ignored).toMatchObject({ status: "exited", exitCode: 0 });
});

it("a dead member nobody has reaped does not keep the group open", async () => {
  const result = await runOwnedCommand({
    executable: realpathSync("/usr/bin/perl"),
    argv: [
      "-MPOSIX",
      "-e",
      "pipe($r, $w); $p = fork; if (!$p) { exit 0 unless fork; setpgid(0, 0); " +
        'close STDIN; close STDOUT; close STDERR; syswrite($w, "x"); sleep 60; exit 0 } ' +
        'close $w; sysread($r, $x, 1); print "$p\n"',
    ],
    cwd,
    env,
    ...unhurried,
    maxStdoutBytes: 256,
    maxStderrBytes: 256,
  });
  const reaper = Number(result.stdout.toString());
  try {
    expect(result.cleanup).toMatchObject({ status: "complete", groupEmpty: true });
  } finally {
    if (reaper > 0) process.kill(reaper, "SIGKILL");
  }
});

async function reconcileDescendant(pid: number | undefined): Promise<void> {
  expect(pid, "descendant readiness must identify cleanup ownership").toBeDefined();
  const alive = () =>
    execFileSync("/bin/ps", ["-axo", "pid="], { encoding: "utf8" })
      .split("\n")
      .some((line) => Number(line.trim()) === pid);
  // The test timeout fails a descendant that outlives its owner.
  await eventually(() => expect(alive(), "owned descendant cleanup incomplete").toBe(false));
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
    ...unhurried,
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
});

it("closed stdio does not shorten owned-group termination grace", async () => {
  let descendant: number | undefined;
  const sent = new Map<string, number>();
  const kill = process.kill.bind(process);
  const observer = vi.spyOn(process, "kill").mockImplementation((pid, name) => {
    if (pid < 0) sent.set(String(name), performance.now());
    return kill(pid, name);
  });
  const session = startOwnedSession({
    executable: node,
    argv: [
      fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
      "orphan-grace",
    ],
    cwd,
    env,
    ...unhurried,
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
});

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
    ...unhurried,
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
});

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
    // Wait for the exit itself; the test timeout fails an anchor that outlives its runtime.
    await eventually(() => expect(members(), "anchor outlived its runtime").not.toContain(anchor));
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
      await eventually(() => {
        if (members().length) throw new Error("process group survived SIGKILL");
      });
    }
    if (runtime.exitCode === null && runtime.signalCode === null) await once(runtime, "close");
    runtime.stdout?.destroy();
    runtime.stderr?.destroy();
  }
  expect(members(), "independent process-group reconciliation").toEqual([]);
  if (failures.length) throw new AggregateError(failures, "parent-death regression failed");
});

it("anchor-mediated spawn failure preserves diagnostic without anchor signal", async () => {
  const root = await mkdtemp(join(cwd, "sypi-spawn-"));
  const executable = join(root, "missing-interpreter");
  await writeFile(executable, "#!/unavailable/sypi-interpreter\n", { mode: 0o700 });
  const session = startOwnedSession({
    executable,
    argv: [],
    cwd,
    env,
    ...unhurried,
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
});

it("session delivers Node-reserved cmd env entries unchanged", async () => {
  const session = startOwnedSession({
    executable: node,
    argv: ["-e", "process.stdout.write(process.env.cmd)"],
    cwd,
    env: { cmd: "NODE_TEST" },
    ...unhurried,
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
});

it("session refuses oversized bootstrap env before spawning and permits bounded delivery", async () => {
  const input = {
    executable: node,
    argv: ["-e", "process.stdout.write(process.env.DATA)"],
    cwd,
    ...unhurried,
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
});

it("bootstrap send failures retire the owned anchor", async () => {
  for (const asynchronous of [false, true]) {
    bootstrapFailure.mode = asynchronous ? "async" : "sync";
    const session = startOwnedSession({
      executable: node,
      argv: ["-e", "process.stdout.write('unexpected spawn')"],
      cwd,
      env,
      ...unhurried,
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
});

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
      // The deadline timer runs on the fake clock, so reaching readiness takes none of it.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const startedAt = Math.floor(performance.now());
      const executionMs = unhurried.deadlineMs - unhurried.cleanupBudgetMs;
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
        ...unhurried,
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
      try {
        await Promise.race([
          ready,
          session.completed.then(() => {
            throw new Error("session completed before the pipe readiness barrier");
          }),
        ]);
        if (clock) {
          vi.useRealTimers();
          clock.mockReturnValue(
            startedAt + executionMs - (ordering === "exit-before-deadline" ? 1 : 0),
          );
          await session.write(Buffer.from("exit\n"));
          await session.exited;
          clock.mockRestore();
        } else {
          if (ordering === "cancel-first") {
            controller.abort();
            controller.abort();
          } else vi.advanceTimersByTime(executionMs);
          vi.useRealTimers();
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
        vi.useRealTimers();
        clock?.mockRestore();
        controller.abort();
        expect((await session.stop()).cleanup.status).toBe("complete");
      }
    } finally {
      if (!peerClosed) {
        const closed = once(peer, "close");
        if (peer.exitCode === null && peer.signalCode === null) peer.kill("SIGTERM");
        await closed;
      }
    }
  },
);
