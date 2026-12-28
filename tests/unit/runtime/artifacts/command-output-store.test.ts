import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import {
  commandStream,
  type CommandStream,
} from "../../../../packages/runtime/src/sessions/command-stream.ts";
import { watchTail } from "../../../../packages/runtime/src/sessions/command-tail.ts";
import {
  configureRunTools,
  inFlightKey,
  type RunTools,
} from "../../../../packages/runtime/src/agent/run-tools.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  createOriginalCollector,
  createOriginalStore,
} from "../../../../packages/runtime/src/artifacts/originals.ts";
import { ORIGINAL_DAY_MS } from "../../../../packages/runtime/src/artifacts/retention.ts";

const PIECE = 256 * 1024;
const LF = "\\u000a";
const filler = (bytes: number) => `${"x".repeat(63)}\n`.repeat(Math.ceil(bytes / 64));
const whole = (stream: CommandStream) =>
  stream.full ? [...stream.full.segments()].join("") : stream.text;

it("masks a secret and a private key that straddle the pieces a long stream is masked in", async () => {
  const key = `-----BEGIN PRIVATE KEY-----\n${"synthetic-pem-canary\n".repeat(400)}-----END PRIVATE KEY-----\n`;
  for (let shift = -4; shift <= 4; shift += 1) {
    const before = filler(PIECE).slice(0, PIECE - 3000 + shift);
    const raw = Buffer.from(
      `${before}\n${key}${filler(PIECE - 40)}password=synthetic-split-canary\n${filler(3 * PIECE)}`,
    );
    const stored = whole(await commandStream(raw, undefined));
    expect(stored).not.toContain("synthetic-pem-canary");
    expect(stored).not.toContain("synthetic-split-canary");
    expect(stored).toContain("password=[redacted]");
  }
});

it("masks output that can be cut nowhere without masking it again for every line", async () => {
  const raw = Buffer.from("secret\n".repeat(60_000));
  let masked = 0;
  // One match over every line, so the two sides of a cut never mask as the whole does.
  const stream = await commandStream(raw, (text) => {
    masked += text.length;
    return text.replace(/secret[\s\S]*secret/u, "[hidden]");
  });
  expect(whole(stream)).not.toContain("secret");
  expect(masked).toBeLessThan(raw.length * 20);
});

it("gives other sessions a turn between the pieces of a long stream", async () => {
  let turns = 0;
  let done = false;
  const other = () => {
    turns += 1;
    if (!done) setImmediate(other);
  };
  setImmediate(other);
  await commandStream(Buffer.from(filler(8 * PIECE)), undefined);
  done = true;
  expect(turns).toBeGreaterThan(4);
});

async function run(script: string, stop?: AbortController) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-output-store-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  const executable = realpathSync(process.execPath);
  const directory = join(stateDirectory, "originals");
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const owner = new RuntimeCommandExecutionOwner({
    workspaceRoot: workspace,
    originalsDirectory: directory,
    policy: { grants: [{ id: "node", executable, directory: "." }] },
  });
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "user",
    submissionId: "output",
  };
  await journal.admit({ scope, payload: { text: "run" } });
  const executor = owner.createTurnExecutor({
    admitted: {
      execution: { profileId: "p", runId: "r", generation: "g", configRevision: "c" },
      admission: { scope, profileId: "p", message: { text: "run" } },
    },
    journal,
    approval: { mode: "approve-all" },
    requestUserApproval: () => {
      throw new Error("unexpected approval");
    },
  });
  const call = {
    kind: "command" as const,
    callId: "call",
    executable,
    argv: ["-e", script],
    cwd: ".",
    why: "Print a lot.",
  };
  const running = executor.execute({
    call,
    requestId: "request",
    ...(stop && { signal: stop.signal }),
  });
  if (stop) {
    // The script leaves this file once everything it prints has been written out.
    await vi.waitUntil(() => existsSync(join(workspace, "printed")), { timeout: 10_000 });
    stop.abort();
  }
  await running.catch(() => {});
  const effect = (await journal.readSubmission(scope))?.effects[0];
  if (!effect) throw new Error("missing effect");
  const store = createOriginalStore({ directory, scope, journal });
  const value = await store.read(effect);
  if (value === undefined) throw new Error("nothing retained");
  const bytes = await store.stored(effect, value);
  // Read the way a client pages: by byte range.
  const pages: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += 65536)
    pages.push(await bytes.read(at, Math.min(at + 65536, bytes.length)));
  const stored: { result: { stdout: string; stderr: string } } = JSON.parse(
    Buffer.concat(pages).toString("utf8"),
  );
  const { result } = stored;
  const files = readdirSync(directory).filter((name) => !name.endsWith(".lifetime"));
  return {
    result,
    value,
    files,
    directory,
    journal,
    text: () => store.fullText(effect, value),
    async close() {
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("keeps both large streams whole, masked and private, until expiry removes them", async () => {
  const done = await run(
    `const fill = (${String(3 * 1024 * 1024)} / 64 | 0); const line = "x".repeat(63) + "\\n";
     for (const [name, out] of [["out", process.stdout], ["err", process.stderr]]) {
       out.write(line.repeat(fill / 2));
       out.write("middle-marker-" + name + " password=synthetic-");
       out.write(["chunk", "canary"].join("-") + "\\n-----BEGIN PRIVATE KEY-----\\n" + ["synthetic", "pem", "canary"].join("-") + "\\n-----END PRIVATE KEY-----\\n");
       out.write(line.repeat(fill / 2));
     }`,
  );
  try {
    expect(done.result.stdout).toContain(`middle-marker-out password=[redacted]`);
    expect(done.result.stderr).toContain(`middle-marker-err password=[redacted]`);
    expect(await done.text()).toContain("middle-marker-err password=[redacted]\n");
    expect(done.files.toSorted().map((name) => name.split(".json")[1])).toEqual([
      "",
      ".stderr",
      ".stdout",
    ]);
    for (const name of done.files) {
      const path = join(done.directory, name);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readFileSync(path, "utf8")).not.toMatch(/chunk-canary|synthetic-pem-canary/u);
    }
    const collector = createOriginalCollector({
      directory: done.directory,
      journal: done.journal,
      now: () => Date.now() + 8 * ORIGINAL_DAY_MS,
      retentionDays: () => 7,
      protectedNow: () => false,
    });
    expect(await collector.collect()).toBe(1);
    expect(readdirSync(done.directory).filter((name) => !name.endsWith(".lifetime"))).toEqual([]);
  } finally {
    await done.close();
  }
});

it("keeps what a cancelled command had printed, with nothing unmasked left on disk", async () => {
  const stop = new AbortController();
  const done = await run(
    `process.stdout.write("a".repeat(63).concat("\\n").repeat(20000));
     process.stdout.write("middle-marker\\n" + "b".repeat(63).concat("\\n").repeat(20000));
     process.stdout.write("-----BEGIN PRIVATE KEY-----\\n" + ["synthetic", "pem", "canary"].join("-"), () => require("node:fs").writeFileSync("printed", ""));
     setInterval(() => {}, 1000);`,
    stop,
  );
  try {
    expect(done.result.stdout).toContain(`${LF}middle-marker${LF}`);
    expect(done.files.length).toBeGreaterThan(0);
    for (const name of done.files) {
      expect(name).not.toMatch(/\.tmp$/u);
      expect(readFileSync(join(done.directory, name), "utf8")).not.toContain(
        "synthetic-pem-canary",
      );
    }
  } finally {
    await done.close();
  }
});

it("reads a record stored whole, as before the output files", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-output-old-"));
  const directory = join(root, "originals");
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const scope: JournalScope = {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      clientId: "user",
      submissionId: "old",
    };
    await journal.admit({ scope, payload: { text: "run" } });
    const { effect } = await journal.recordIntent(scope, "call", { name: "command" });
    if (!effect) throw new Error("missing effect");
    const store = createOriginalStore({ directory, scope, journal });
    const stdout = `${"x".repeat(2 * 1024 * 1024)}${LF}middle-marker${LF}${"y".repeat(1024)}`;
    await store.capture(effect, {
      operation: { name: "command" },
      result: { status: "completed", operation: "command", stdout, stderr: "" },
    });
    await journal.recordResult(scope, "call", "completed");
    const done = (await journal.readSubmission(scope))?.effects[0];
    if (!done) throw new Error("missing completed effect");
    const value = await store.read(done);
    if (value === undefined) throw new Error("nothing retained");
    const bytes = await store.stored(done, value);
    expect(bytes.length).toBe(Buffer.byteLength(JSON.stringify(value)));
    expect((await bytes.read(0, bytes.length)).toString("utf8")).toBe(JSON.stringify(value));
    expect(await store.fullText(done, value)).toBeUndefined();
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("never shows the rest of a secret whose start has left the live window", () => {
  const journal = {} as NonNullable<Parameters<typeof watchTail>[1]>;
  const flying: { tail?: () => string } = {};
  configureRunTools(journal, {
    inFlight: new Map([[inFlightKey("submission", "call"), flying]]),
  } as unknown as RunTools);
  const tail = watchTail(undefined, journal, "submission", "call", undefined);
  tail.onStdout?.(Buffer.from("-----BEGIN PRIVATE KEY-----\n"));
  tail.onStdout?.(Buffer.from("synthetic-tail-canary\n".repeat(800)));
  tail.onStdout?.(Buffer.from("-----END PRIVATE KEY-----\nlast line\n"));
  expect(flying.tail?.()).toContain("last line");
  expect(flying.tail?.()).not.toContain("synthetic-tail-canary");
});
