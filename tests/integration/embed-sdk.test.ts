import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import {
  attachSession,
  startSession,
  SypiSdkError,
  type SypiEvent,
  type SypiPromptRun,
  type SypiSession,
} from "../../packages/plugin-sdk/src/embed.ts";

const roots: string[] = [];
const sessions: SypiSession[] = [];

afterEach(async () => {
  await Promise.allSettled(sessions.splice(0).map((session) => session.dispose()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A workspace holding the file the default fixture model reads and then edits. */
function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-embed-"));
  roots.push(root);
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true });
  const notes = join(workspaceDirectory, "allowed", "notes.txt");
  writeFileSync(notes, "before\n");
  return { workspaceDirectory, stateDirectory, notes };
}

async function start(options: ReturnType<typeof fixture>) {
  const session = await startSession({
    stateDirectory: options.stateDirectory,
    workspaceDirectory: options.workspaceDirectory,
    runtimeArgs: [
      "--fixture-provider",
      "--allow-files",
      "allowed",
      "--allow-file-writes",
      "allowed",
    ],
  });
  sessions.push(session);
  return session;
}

const runtimePid = (stateDirectory: string): number =>
  (JSON.parse(readFileSync(join(stateDirectory, "runtime.sock.lock"), "utf8")) as { pid: number })
    .pid;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Collects a run's events, answering each approval with `decide`. */
async function drive(
  session: SypiSession,
  run: SypiPromptRun,
  decide: (event: Extract<SypiEvent, { type: "approval.requested" }>) => "allow" | "deny" | "stop",
): Promise<SypiEvent[]> {
  const seen: SypiEvent[] = [];
  for await (const event of run.events) {
    seen.push(event);
    if (event.type !== "approval.requested") continue;
    const decision = decide(event);
    if (decision === "stop") await Promise.all([run.abort(), run.abort(), session.abort()]);
    else await session.answerApproval(event.approval.id, decision);
  }
  return seen;
}

describe("a started session", () => {
  let world: ReturnType<typeof fixture>;
  let session: SypiSession;
  // Booting a runtime from source is nearly all of a test's time: it is setup, not the behavior.
  beforeEach(async () => {
    world = fixture();
    session = await start(world);
  });

  it("streams a prompt to completion, answers approvals, and leaves no runtime behind", async () => {
    const pid = runtimePid(world.stateDirectory);
    const run = await session.prompt("Read and update the selected file.");
    const seen = await drive(session, run, () => "allow");
    assert.equal(seen.at(-1)?.type, "terminal");
    const asked = seen.flatMap((event) =>
      event.type === "approval.requested" && event.approval.kind === "file"
        ? [`${event.approval.operation}:${event.approval.path}`]
        : [],
    );
    assert.deepEqual(asked, ["read:allowed/notes.txt", "edit:allowed/notes.txt"]);
    assert.ok(
      seen.some((event) => event.type === "lifecycle" && event.event.kind === "tool.finished"),
    );
    const result = await run.result;
    assert.equal(result.status, "completed");
    assert.equal(readFileSync(world.notes, "utf8"), "after approved edit\n");

    // A second client attaches to the same runtime; disposing it leaves the runtime serving.
    const attached = await attachSession({
      socketPath: join(world.stateDirectory, "runtime.sock"),
      credentialPath: join(world.stateDirectory, "runtime-user.token"),
    });
    await attached.dispose();
    await attached.dispose();
    assert.ok(alive(pid));

    await Promise.all([session.dispose(), session.dispose()]);
    assert.equal(alive(pid), false);
    assert.equal(existsSync(join(world.stateDirectory, "runtime.sock")), false);
  });

  it("a denied approval leaves the file untouched and the run still ends", async () => {
    const run = await session.prompt("Read and update the selected file.");
    const seen = await drive(session, run, (event) =>
      event.approval.kind === "file" && event.approval.operation === "edit" ? "deny" : "allow",
    );
    assert.equal(seen.at(-1)?.type, "terminal");
    assert.ok(
      seen.some(
        (event) =>
          event.type === "lifecycle" &&
          event.event.kind === "approval.resolved" &&
          event.event.decision === "denied",
      ),
    );
    assert.equal(readFileSync(world.notes, "utf8"), "before\n");
    await run.result;
  });

  it("abort cancels a run waiting on an approval, repeatedly and harmlessly", async () => {
    const run = await session.prompt("Read and update the selected file.");
    const seen = await drive(session, run, () => "stop");
    assert.equal((await run.result).status, "stopped");
    assert.equal(seen.at(-1)?.type, "terminal");
    await run.abort();
    await session.abort();
    assert.equal(readFileSync(world.notes, "utf8"), "before\n");
    // The session is reusable after a stopped run.
    const next = await session.prompt("Read and update the selected file.");
    await drive(session, next, () => "deny");
    assert.equal((await next.result).submissionId, next.submissionId);
  });

  it("reports misuse of a session as typed errors", async () => {
    const run = await session.prompt("Read and update the selected file.");
    await assert.rejects(session.prompt("again"), { code: "run-in-progress" });
    await assert.rejects(session.answerApproval("nothing", "deny"), {
      code: "unknown-approval",
    });
    await drive(session, run, () => "stop");
    await session.dispose();
    await assert.rejects(
      session.prompt("late"),
      (error) => error instanceof SypiSdkError && error.code === "disposed",
    );
  });

  it("disposing mid-run rejects the pending result with a typed error", async () => {
    const run = await session.prompt("Read and update the selected file.");
    for await (const event of run.events) {
      if (event.type === "approval.requested") break;
    }
    await session.dispose();
    await assert.rejects(run.result, { code: "disposed" });
  });
});

it("reports a runtime it cannot start or reach as typed errors", async () => {
  const world = fixture();
  await assert.rejects(
    startSession({
      stateDirectory: join(world.stateDirectory, "other"),
      workspaceDirectory: world.workspaceDirectory,
      runtimeEntry: new URL("./missing-runtime.ts", import.meta.url),
    }),
    { code: "runtime-start-failed" },
  );
  await assert.rejects(
    attachSession({
      socketPath: join(world.stateDirectory, "gone.sock"),
      credentialPath: join(world.stateDirectory, "gone.token"),
    }),
    { code: "connection-failed" },
  );
});

it("stops a runtime that never reports ready", async () => {
  const world = fixture();
  const entry = join(world.workspaceDirectory, "..", "hung-runtime.mjs");
  const pidFile = join(world.workspaceDirectory, "..", "hung.pid");
  writeFileSync(
    entry,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
  );
  // The start deadline passes only once the runtime is up, however long Node takes to start.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const refused = assert.rejects(
      startSession({
        stateDirectory: world.stateDirectory,
        workspaceDirectory: world.workspaceDirectory,
        runtimeEntry: new URL(`file://${entry}`),
        startTimeoutMs: 500,
        stopTimeoutMs: 1000,
      }),
      (error) =>
        error instanceof SypiSdkError &&
        error.code === "runtime-start-failed" &&
        /did not report ready/.test((error.cause as Error).message),
    );
    while (!existsSync(pidFile) || readFileSync(pidFile, "utf8") === "")
      await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(500);
    await refused;
  } finally {
    vi.useRealTimers();
  }
  const pid = Number(readFileSync(pidFile, "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
