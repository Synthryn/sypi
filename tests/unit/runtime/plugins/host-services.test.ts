import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginHostEffectSpec } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import { PluginSecrets } from "../../../../packages/runtime/src/plugins/backends/plugin-secrets.ts";
import {
  createOpenBackend,
  createWriteBackend,
  fileDigest,
} from "../../../../packages/runtime/src/plugins/backends/workspace-files.ts";
import {
  PluginEffectLedger,
  type EffectBackend,
  type EffectCapability,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import {
  createDialogBackend,
  createJobBackend,
  createSecretBackend,
  createSessionHandoffBackend,
  createUrlOpenBackend,
  PluginJobRegistry,
  PluginSecretScrubber,
  type PluginSessionIdentity,
} from "../../../../packages/runtime/src/plugins/host-services.ts";

const identity: PluginSessionIdentity = { runtimeId: "runtime", historyId: "h", sessionId: "s" };
const instance = {
  runtimeId: "runtime",
  instanceId: "instance",
  profileId: "profile",
  generation: "g1",
  configRevision: "c1",
  stateNamespace: "private",
  package: {
    origin: "local",
    id: "example",
    digest: "sha256-reviewed",
    version: { major: 1, minor: 0, patch: 0 },
  },
};

/** Runs one effect through a real ledger with the given backend and returns the settled result. */
async function run(backend: EffectBackend, effect: PluginHostEffectSpec) {
  const capability = effect.kind as EffectCapability;
  const input: EffectOccurrenceInput = {
    instance,
    identity,
    purpose: "invocation",
    admittedConfig: {},
    registryLease: "lease",
    operationId: null,
    runId: null,
    permissionMode: "declared",
    requestedCapabilities: [capability],
    permissionCeiling: [capability],
    deadline: performance.now() + 10_000,
  };
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    { [effect.kind]: backend },
  );
  const occurrenceId = ledger.issue(input);
  const action = ledger.admit({ instanceId: "instance", occurrenceId, remainingMs: 5000, effect });
  return ledger.execute({ ...action, remainingMs: 5000 });
}

const register = (jobId: string, stoppable = true, takesInput = false) =>
  ({
    kind: "job.register",
    jobId,
    title: "npm test",
    stoppable,
    ...(takesInput ? { takesInput } : {}),
  }) as const;
const read = (secretId: string, name: string) => ({ kind: "secret.read", secretId, name }) as const;
const write = (path: string, newText: string, expectedDigest: string | null, oldText?: string) =>
  ({
    kind: "workspace.write",
    path,
    expectedDigest,
    ...(oldText === undefined ? {} : { oldText }),
    newText,
  }) as const;

describe("plugin jobs", () => {
  function rig() {
    const manager = new JobManager();
    const stops: string[] = [];
    const inputs: string[] = [];
    const registry = new PluginJobRegistry(
      ({ title, stop, input, identity: owner }) => {
        const started = manager.startExternal({
          sessionKey: JSON.stringify([owner.runtimeId, owner.historyId, owner.sessionId]),
          scope: { clientId: "plugin:example", submissionId: "sub" },
          callId: "call",
          label: title,
          sink: undefined,
          stop,
          input,
        });
        return started && { report: (update) => void manager.report(started.jobId, update) };
      },
      (instanceId, jobId) => stops.push(`${instanceId}/${jobId}`),
      (instanceId, jobId, text) => inputs.push(`${instanceId}/${jobId}:${text}`),
    );
    const key = JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId]);
    return { manager, registry, stops, inputs, jobs: () => manager.list(key) };
  }

  it("registers a job that shows with its title, collects reported output and ends with its status", async () => {
    const { registry, jobs, manager } = rig();
    const result = await run(createJobBackend(registry), register("t1"));
    expect(result).toMatchObject({ status: "completed", value: { status: "registered" } });
    expect(jobs()).toMatchObject([{ label: "npm test", status: "running" }]);
    registry.update("instance", "t1", { append: "line one\n" });
    const [job] = jobs();
    expect(
      manager.output(JSON.stringify(["runtime", "h", "s"]), job?.jobId ?? "", {
        offset: 0,
        limit: 100,
      })?.text,
    ).toBe("line one\n");
    registry.update("instance", "t1", { status: "exited", exitCode: 3 });
    expect(jobs()).toMatchObject([{ status: "exited", exitCode: 3 }]);
    // A report after the end, or about a job nobody registered, changes nothing.
    registry.update("instance", "t1", { status: "failed" });
    registry.update("instance", "nope", { status: "failed" });
    expect(jobs()).toMatchObject([{ status: "exited" }]);
  });

  it("stopping a stoppable job reaches the package and ends it; an unstoppable one cannot be stopped", async () => {
    const { registry, manager, jobs, stops } = rig();
    await run(createJobBackend(registry), register("a"));
    await run(createJobBackend(registry), register("b", false));
    const key = JSON.stringify(["runtime", "h", "s"]);
    const [a, b] = jobs();
    expect(manager.cancel(key, b?.jobId ?? "")).toBe(false);
    expect(manager.cancel(key, a?.jobId ?? "")).toBe(true);
    expect(stops).toEqual(["instance/a"]);
    expect(jobs().map((job) => job.status)).toEqual(["cancelled", "running"]);
  });

  it("hands a package job its input only when it registered to take it", async () => {
    const { registry, manager, jobs, inputs } = rig();
    await run(createJobBackend(registry), register("in", true, true));
    await run(createJobBackend(registry), register("quiet"));
    const key = JSON.stringify(["runtime", "h", "s"]);
    const [taker, quiet] = jobs();
    expect(manager.sendInput(key, taker?.jobId ?? "", "hello\n")).toBe("sent");
    expect(manager.sendInput(key, quiet?.jobId ?? "", "x")).toBe("no-input");
    expect(manager.sendInput("other", taker?.jobId ?? "", "x")).toBe("unknown");
    expect(inputs).toEqual(["instance/in:hello\n"]);
  });

  it("refuses a duplicate id and ends a stopped package's jobs as failed", async () => {
    const { registry, jobs } = rig();
    await run(createJobBackend(registry), register("t1"));
    expect(await run(createJobBackend(registry), register("t1"))).toMatchObject({
      status: "refused",
      reason: "occurrence-conflict",
    });
    registry.closeInstance("instance");
    expect(jobs()).toMatchObject([{ status: "failed" }]);
  });
});

describe("secret.read", () => {
  let root: string | undefined;
  afterEach(() => root && rmSync(root, { recursive: true, force: true }));
  function rig() {
    root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-secret-read-"));
    mkdirSync(join(root, "workspace"));
    const secrets = new PluginSecrets(join(root, "state"), join(root, "workspace"));
    const scrubber = new PluginSecretScrubber();
    const backend = createSecretBackend(secrets, {
      scrubber,
      declared: (origin, id, secretId) =>
        origin === "local" && id === "example"
          ? {
              password: { id: "password", label: "Password", keyed: true },
              token: { id: "token", label: "Token", keyed: false },
            }[secretId]
          : undefined,
    });
    return { secrets, scrubber, backend };
  }

  it("hands over the stored value for a declared secret and masks it afterwards", async () => {
    const { secrets, scrubber, backend } = rig();
    secrets.set(
      { origin: "local", packageId: "example", secretId: "password", name: "app" },
      "hunter2!",
    );
    expect(await run(backend, read("password", "app"))).toMatchObject({
      status: "completed",
      value: { secret: "hunter2!" },
    });
    expect(await run(backend, read("password", "other"))).toMatchObject({
      status: "completed",
      value: { secret: null },
    });
    expect(
      scrubber.scrub("local", "example", { out: "login hunter2! ok", list: ["x hunter2!"] }),
    ).toEqual({ out: "login [redacted] ok", list: ["x [redacted]"] });
    expect(scrubber.scrub("local", "other", "hunter2!")).toBe("hunter2!");
  });

  it("refuses an undeclared secret and a name on an unkeyed one", async () => {
    const { backend } = rig();
    expect(await run(backend, read("api-key", ""))).toMatchObject({
      status: "refused",
      reason: "not-authorized",
    });
    expect(await run(backend, read("token", "named"))).toMatchObject({
      status: "refused",
      reason: "not-authorized",
    });
    expect(await run(backend, read("token", ""))).toMatchObject({
      status: "completed",
      value: { secret: null },
    });
  });
});

describe("workspace files", () => {
  let root: string | undefined;
  afterEach(() => root && rmSync(root, { recursive: true, force: true }));
  function rig() {
    root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-workspace-"));
    const workspace = join(root, "workspace");
    mkdirSync(join(workspace, "src"), { recursive: true });
    writeFileSync(join(workspace, "src", "a.ts"), "one\ntwo\nthree\n");
    return { workspace, outside: root };
  }

  it("replaces one occurrence when the file is what the package read, and writes a new file", async () => {
    const { workspace } = rig();
    const backend = createWriteBackend(workspace);
    const digest = fileDigest("one\ntwo\nthree\n");
    const done = await run(backend, write("src/a.ts", "2", digest, "two"));
    expect(done).toMatchObject({ status: "completed", value: { status: "written", bytes: 12 } });
    expect(readFileSync(join(workspace, "src/a.ts"), "utf8")).toBe("one\n2\nthree\n");
    expect(await run(backend, write("NOTES.md", "# Notes\n", null))).toMatchObject({
      status: "completed",
      value: { status: "written" },
    });
    expect(readFileSync(join(workspace, "NOTES.md"), "utf8")).toBe("# Notes\n");
  });

  it("refuses a changed file, a patch that does not match once, an existing file for a create, and writes nothing", async () => {
    const { workspace } = rig();
    const backend = createWriteBackend(workspace);
    const before = fileDigest("one\ntwo\nthree\n");
    expect(await run(backend, write("src/a.ts", "x", fileDigest("stale"), "two"))).toMatchObject({
      status: "failed",
      reason: "file-changed",
    });
    expect(await run(backend, write("src/a.ts", "x", before, "absent"))).toMatchObject({
      status: "failed",
      reason: "patch-does-not-match-once",
    });
    expect(await run(backend, write("src/a.ts", "x", null))).toMatchObject({
      status: "failed",
      reason: "file-exists",
    });
    expect(readFileSync(join(workspace, "src/a.ts"), "utf8")).toBe("one\ntwo\nthree\n");
  });

  it("refuses paths outside the workspace, through a linked folder, and under a file", async () => {
    const { workspace, outside } = rig();
    mkdirSync(join(outside, "elsewhere"));
    symlinkSync(join(outside, "elsewhere"), join(workspace, "link"));
    const backend = createWriteBackend(workspace);
    for (const path of [
      "../escape.txt",
      join(outside, "abs.txt"),
      "link/file.txt",
      "src/a.ts/file.txt",
    ])
      expect(await run(backend, write(path, "x", null))).toMatchObject({
        status: "failed",
        effects: "none",
      });
    expect(() => readFileSync(join(outside, "elsewhere", "file.txt"))).toThrow("ENOENT");
  });

  it("opens an existing workspace file through the application, and says so when nobody can show it", async () => {
    const { workspace } = rig();
    const opened: unknown[] = [];
    const backend = createOpenBackend(workspace, {
      openFile: (request) => (opened.push(request), true),
    });
    expect(await run(backend, { kind: "workspace.open", path: "src/a.ts", line: 2 })).toMatchObject(
      { value: { status: "requested" } },
    );
    expect(opened).toEqual([
      { identity, path: join(realpathSync(workspace), "src/a.ts"), line: 2 },
    ]);
    expect(
      await run(createOpenBackend(workspace, {}), { kind: "workspace.open", path: "src/a.ts" }),
    ).toMatchObject({ value: { status: "unavailable" } });
    expect(await run(backend, { kind: "workspace.open", path: "src/missing.ts" })).toMatchObject({
      status: "failed",
      reason: "file-missing",
    });
  });
});

const open = (url: string) => ({ kind: "url.open", url }) as const;

describe("url.open", () => {
  it("hands an https address to the clients and says so when nobody can show it", async () => {
    const opened: unknown[] = [];
    const backend = createUrlOpenBackend({ openUrl: (request) => (opened.push(request), true) });
    expect(await run(backend, open("https://github.com/o/r/pull/1?x=1#y"))).toMatchObject({
      value: { status: "requested" },
    });
    expect(opened).toEqual([{ identity, url: "https://github.com/o/r/pull/1?x=1#y" }]);
    expect(await run(createUrlOpenBackend({}), open("https://github.com/"))).toMatchObject({
      value: { status: "unavailable" },
    });
  });

  it("allows http only on loopback and refuses other schemes, credentials and bad addresses", async () => {
    const opened: unknown[] = [];
    const backend = createUrlOpenBackend({ openUrl: (request) => (opened.push(request), true) });
    for (const url of ["http://localhost:3000/a", "http://127.0.0.1/", "http://[::1]:8080/"])
      expect(await run(backend, open(url))).toMatchObject({ status: "completed" });
    for (const url of [
      "http://example.com/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://example.com/",
      "https://user:pass@example.com/",
      "not a url",
      "/relative",
    ])
      expect(await run(backend, open(url))).toMatchObject({
        status: "refused",
        reason: "not-authorized",
      });
    expect(opened).toHaveLength(3);
  });
});

describe("dialog.ask", () => {
  const ask = { kind: "dialog.ask", dialog: "input", title: "Name" } as const;

  it("hands the dialog to the session with the package named as the asker", async () => {
    const seen: unknown[] = [];
    const backend = createDialogBackend({
      dialog: (request) => {
        seen.push({
          identity: request.identity,
          origin: request.origin,
          title: request.spec.title,
        });
        return Promise.resolve({ outcome: "answered", selected: [], text: "v2" });
      },
    });
    expect(await run(backend, ask)).toMatchObject({
      status: "completed",
      value: { outcome: "answered", text: "v2" },
    });
    expect(seen).toEqual([{ identity, origin: { id: "example", origin: "local" }, title: "Name" }]);
  });

  it("says unavailable when no session service exists and ends cancelled when the question was withdrawn", async () => {
    expect(await run(createDialogBackend({}), ask)).toMatchObject({
      value: { outcome: "unavailable" },
    });
    const withdrawn = createDialogBackend({ dialog: () => Promise.resolve("cancelled") });
    expect(await run(withdrawn, ask)).toMatchObject({ status: "cancelled" });
  });
});

describe("session.handoff", () => {
  it("hands the note to the clients and says so when nobody can start the session", async () => {
    const asked: unknown[] = [];
    const effect: PluginHostEffectSpec = { kind: "session.handoff", note: "carry on" };
    const backend = createSessionHandoffBackend({
      handoff: (request) => (asked.push(request), true),
    });
    expect(await run(backend, effect)).toMatchObject({ value: { status: "requested" } });
    expect(asked).toEqual([{ identity, note: "carry on" }]);
    expect(await run(createSessionHandoffBackend({}), effect)).toMatchObject({
      value: { status: "unavailable" },
    });
  });
});
