import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChildWorkSnapshot } from "../../../protocol/src/child-work-contract.ts";
import { JobManager } from "../commands/jobs.ts";
import type { Journal } from "../storage/journal.ts";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { readAddress, searchAddress, writeAddress } from "./execute.ts";
import { createAddressRuntime } from "./index.ts";
import { createArtifactStore } from "./kinds-runtime.ts";
import { AgentInbox } from "./kinds-session.ts";
import type { PluginAddressPort } from "./runtime.ts";
import { AddressError, type AddressRun } from "./types.ts";

const child = (runId: string, lifecycle: "running" | "terminal"): ChildWorkSnapshot =>
  ({
    child: { execution: { runId } },
    parent: { identity: { sessionId: "s1" } },
    role: { label: "Reviewer" },
    lifecycle,
    outcome: lifecycle === "terminal" ? "completed" : null,
    result: lifecycle === "terminal" ? { revision: "1", text: "found two bugs" } : null,
  }) as unknown as ChildWorkSnapshot;

const state = mkdtempSync(join(tmpdir(), "addr-"));
const artifactsDirectory = join(state, "out");
mkdirSync(artifactsDirectory, { mode: 0o700 });
chmodSync(artifactsDirectory, 0o700);
const jobs = new JobManager();
const inbox = new AgentInbox();
let pluginKinds: string[] = [];
const plugin: PluginAddressPort = {
  kinds: () => pluginKinds,
  read: async (_run, kind, address) => `${kind} page ${address.path.join("/")}`,
};
const docs = mkdtempSync(join(tmpdir(), "docs-"));
writeFileSync(join(docs, "composer.md"), "one\ntwo\nthree\n");

const transcript = Array.from({ length: 4 }, (_, i) => [
  { role: "user" as const, text: `question ${i + 1}` },
  { role: "assistant" as const, text: `answer ${i + 1} ${"x".repeat(400)}` },
]).flat();

const runtime = createAddressRuntime({
  jobs,
  artifacts: createArtifactStore(() => artifactsDirectory),
  docsDirectory: docs,
  inbox,
  agents: {
    children: (id) =>
      id === "s1" ? [child("c-live", "running"), child("c-done", "terminal")] : [],
    peers: (_id, profile) =>
      profile === "p"
        ? [{ id: "s2", title: "Other", status: "running", latest: "working on tests" }]
        : [],
  },
  sessions: {
    list: (profile) => (profile === "p" ? [{ id: "s2", title: "Other", status: "idle" }] : []),
    transcript: async (id, profile) => (id === "s2" && profile === "p" ? transcript : undefined),
  },
  plugins: () => [
    {
      id: "notion",
      version: "1.0.0",
      enabled: true,
      state: "active",
      name: "Notion",
      commands: [],
      tools: [{ id: "address", description: "pages" }],
      hooks: [],
      surfaces: [],
      capabilities: ["network"],
    },
  ],
  pluginKinds: () => plugin,
});

const asFile = async (path: string) => ({ status: "rejected", reason: `file:${path}` }) as const;

const makeRun = (overrides: Partial<AddressRun> = {}): AddressRun => ({
  sessionKey: "key-1",
  sessionId: "s1",
  runId: "run-1",
  profileId: "p",
  scope: {} as AddressRun["scope"],
  profile: {} as AddressRun["profile"],
  configRevision: "rev",
  writes: false,
  workspaceRoot: state,
  workspaceReadable: false,
  settings: [
    { key: "context.ruleFiles", value: "AGENTS.md", source: "profile p" },
    { key: "context.apiToken", value: "(hidden)", source: "profile p" },
  ],
  skills: [{ id: "review", text: "Review carefully." }],
  rules: async () => ({ text: "Be brief.", sources: [{ kind: "rule-file", id: "AGENTS.md" }] }),
  outputs: {
    list: async () => [{ path: "call_1", detail: "saved result" }],
    read: async (id) => (id === "call_1" ? "line a\nline b\nline c" : undefined),
  },
  ...overrides,
});

describe("meta address kinds over a synthetic store", () => {
  it("lists kinds and reads help", async () => {
    const text = await runtime.read(makeRun(), "@help");
    for (const kind of ["agents", "session", "out", "jobs", "plugins", "settings", "docs"])
      expect(text).toContain(`@${kind}`);
  });

  it("agents: own subagents, peers and the inbox", async () => {
    const run = makeRun();
    expect(await runtime.read(run, "@agents")).toContain("c-live");
    expect(await runtime.read(run, "@agents/peers")).toContain("working on tests");
    expect(await runtime.read(run, "@agents/c-done")).toContain("found two bugs");
    await expect(runtime.read(run, "@agents/other-run")).rejects.toThrow(
      /not one of this session/u,
    );
    expect(await runtime.read(run, "@agents/inbox")).toContain("not started by an agent");
  });

  it("session: turns, budget and detail selectors", async () => {
    const run = makeRun();
    const last = await runtime.read(run, "@session/s2?turns=-1");
    expect(last).toContain("question 4");
    expect(last).not.toContain("question 3");
    const first = await runtime.read(run, "@session/s2?turns=1&detail=brief");
    expect(first).toContain("question 1");
    expect(first).not.toContain("x".repeat(300));
    const tight = await runtime.read(run, "@session/s2?turns=4&budget=300");
    expect(tight).toContain("cut to fit budget=300");
    await expect(runtime.read(run, "@session/nope")).rejects.toThrow(/no such session/u);
    await expect(runtime.read(run, "@session/s2?budget=1")).rejects.toThrow(/budget must be/u);
  });

  it("out: a saved result by line range and an artifact the session wrote", async () => {
    const run = makeRun({ writes: true });
    expect(await runtime.read(run, "@out/call_1:2-3")).toBe("line b\nline c");
    await runtime.write(run, "@out/notes.md", "hello\nworld", "create");
    expect(await runtime.read(run, "@out/notes.md:2")).toBe("world");
    expect(await runtime.read(run, "@out")).toContain("notes.md");
    await expect(runtime.write(run, "@out/notes.md", "again", "create")).rejects.toThrow(/exists/u);
    await runtime.write(run, "@out/notes.md", "again", "replace");
    expect(await runtime.read(run, "@out/notes.md")).toBe("again");
    // Another session never sees this session's artifact.
    await expect(runtime.read(makeRun({ sessionKey: "key-2" }), "@out/notes.md")).rejects.toThrow(
      /nothing saved/u,
    );
    await expect(runtime.write(run, "@out/../x", "no", "create")).rejects.toThrow(/\.\. segments/u);
  });

  it("jobs: status, output tail and own-session scoping", async () => {
    const started = jobs.startExternal({
      sessionKey: "key-1",
      scope: { clientId: "c", submissionId: "s" },
      callId: "call",
      label: "sleep 100",
      sink: undefined,
      stop: undefined,
    });
    if (started === undefined) throw new Error("job did not start");
    jobs.report(started.jobId, { append: "tick 1\ntick 2\n" });
    const text = await runtime.read(makeRun(), `@jobs/${started.jobId}`);
    expect(text).toContain("running");
    expect(text).toContain("tick 2");
    expect(await runtime.read(makeRun(), `@jobs/${started.jobId}:1`)).toContain("tick 1");
    await expect(
      runtime.read(makeRun({ sessionKey: "other" }), `@jobs/${started.jobId}`),
    ).rejects.toThrow(/no such job/u);
  });

  it("plugins, settings, docs, skills and rules", async () => {
    const run = makeRun();
    expect(await runtime.read(run, "@plugins/notion")).toContain("network");
    expect(await runtime.read(run, "@settings/context.ruleFiles")).toBe(
      "context.ruleFiles = AGENTS.md\nsource: profile p",
    );
    expect(await runtime.read(run, "@settings/context.apiToken")).toContain("(hidden)");
    expect(await runtime.read(run, "@docs/composer:2")).toBe("two");
    await expect(runtime.read(run, "@docs/..%2Fsecret")).rejects.toThrow(/no such page/u);
    expect(await runtime.read(run, "@skills/review")).toBe("Review carefully.");
    expect(await runtime.read(run, "@rules/all")).toBe("Be brief.");
  });

  it("git needs a workspace-wide read grant", async () => {
    const repo = mkdtempSync(join(tmpdir(), "repo-"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, "a.txt"), "x\n");
    git("add", ".");
    git("commit", "-q", "-m", "first commit");
    const open = makeRun({ workspaceRoot: repo, workspaceReadable: true });
    expect(await runtime.read(open, "@git/log")).toContain("first commit");
    expect(await runtime.read(open, "@git/HEAD")).toContain("a.txt");
    await expect(runtime.read(open, "@git/--output=x")).rejects.toThrow(/revision/u);
    await expect(runtime.read(makeRun({ workspaceRoot: repo }), "@git/log")).rejects.toThrow(
      /read grant/u,
    );
  });

  it("never runs programs a repository's own config names", async () => {
    const repo = mkdtempSync(join(tmpdir(), "repo-hard-"));
    const marker = join(repo, "..", `marker-${Date.now()}`);
    const script = join(repo, "..", `hook-${Date.now()}.sh`);
    writeFileSync(script, `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, "a.txt"), "x\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    git("config", "diff.external", script);
    git("config", "core.fsmonitor", script);
    writeFileSync(join(repo, ".gitattributes"), "*.txt diff=evil\n");
    git("config", "diff.evil.textconv", script);
    writeFileSync(join(repo, "a.txt"), "y\n");
    const open = makeRun({ workspaceRoot: repo, workspaceReadable: true });
    expect(await runtime.read(open, "@git/diff")).toContain("+y");
    expect(await runtime.read(open, "@git/HEAD")).toContain("a.txt");
    expect(existsSync(marker)).toBe(false);
  });

  it("unknown kind lists the kinds", async () => {
    await expect(runtime.read(makeRun(), "@bogus/x")).rejects.toThrow(/kinds: agents,/u);
  });

  it("shows only the run's own profile's sessions", async () => {
    const other = makeRun({ profileId: "q" });
    expect(await runtime.read(makeRun(), "@session")).toContain("s2");
    expect(await runtime.read(makeRun(), "@session/s2")).toContain("question 1");
    expect(await runtime.read(other, "@session")).not.toContain("s2");
    await expect(runtime.read(other, "@session/s2")).rejects.toThrow(/no such session/u);
    expect(await runtime.read(other, "@agents/peers")).toContain("no other session");
  });
});

describe("model writes", () => {
  it("refuses every write while the admitted setting is read-only", async () => {
    const run = makeRun({ writes: false });
    for (const [path, content] of [
      ["@out/a.txt", "x"],
      ["@agents/c-live", "hi"],
      ["@jobs/whatever", "stop"],
    ] as const)
      await expect(runtime.write(run, path, content, "create")).rejects.toThrow(/read-only/u);
    await expect(runtime.read(run, "@out/a.txt")).rejects.toBeInstanceOf(AddressError);
  });

  it("allows exactly own subagent messages, artifacts and job stops once enabled", async () => {
    const run = makeRun({ writes: true });
    expect(await runtime.write(run, "@agents/c-live", "focus on auth", "create")).toContain(
      "inbox of c-live",
    );
    // The subagent reads it back at @agents/inbox under its own run id.
    const asChild = makeRun({ runId: "c-live", parentRunId: "run-1" });
    expect(await runtime.read(asChild, "@agents/inbox")).toContain("focus on auth");
    expect(await runtime.write(run, "@out/ok.txt", "fine", "create")).toContain("@out/ok.txt");
    const job = jobs.startExternal({
      sessionKey: "key-1",
      scope: { clientId: "c", submissionId: "s" },
      callId: "c2",
      label: "watch",
      sink: undefined,
      stop: () => undefined,
    });
    if (job === undefined) throw new Error("job did not start");
    expect(await runtime.write(run, `@jobs/${job.jobId}`, "stop", "create")).toContain("stop");
    expect(jobs.get("key-1", job.jobId)?.status).toBe("cancelled");
    await expect(runtime.write(run, `@jobs/${job.jobId}`, "rm -rf /", "create")).rejects.toThrow(
      /write "stop"/u,
    );
  });

  it("still refuses settings, other sessions, finished subagents and package kinds", async () => {
    const run = makeRun({ writes: true });
    pluginKinds = ["notion"];
    for (const path of [
      "@settings/context.ruleFiles",
      "@agents/peers",
      "@agents/inbox",
      "@agents/c-done",
      "@session/s2",
      "@docs/composer",
      "@plugins/notion",
      "@notion/page",
    ])
      await expect(runtime.write(run, path, "x", "create")).rejects.toBeInstanceOf(AddressError);
    pluginKinds = [];
  });
});

describe("package kinds", () => {
  it("resolves a live namespace, cannot shadow a core kind, and disappears when disabled", async () => {
    const run = makeRun();
    pluginKinds = ["notion", "agents"];
    expect(await runtime.read(run, "@notion/page/abc")).toBe("notion page page/abc");
    expect(await runtime.read(run, "@agents/peers")).toContain("working on tests");
    expect(await runtime.read(run, "@help")).toContain("@notion  a package's own kind");
    pluginKinds = [];
    await expect(runtime.read(run, "@notion/page/abc")).rejects.toThrow(/unknown address kind/u);
  });
});

describe("tool execution of addresses", () => {
  const journal = {
    recordIntent: async () => ({ created: true, effect: undefined }),
    recordResult: async () => ({ created: true }),
  } as unknown as Journal;
  const deps = (writes: boolean) => ({
    runtime,
    run: makeRun({ writes }),
    journal,
    scope: {} as AddressRun["scope"],
  });
  it("returns text as a byte window and the rest on request", async () => {
    const whole = await readAddress(deps(false), { callId: "1", path: "@out/call_1" }, asFile);
    expect(whole).toMatchObject({
      operation: "read-range",
      text: "line a\nline b\nline c",
      eof: true,
    });
    const window = await readAddress(
      deps(false),
      { callId: "2", path: "@out/call_1", range: { offset: 7, length: 6 } },
      asFile,
    );
    expect(window).toMatchObject({ text: "line b", eof: false });
  });

  it("explains a bad address instead of failing, and leaves @./ to the file tools", async () => {
    expect(await readAddress(deps(false), { callId: "3", path: "@nope/x" }, asFile)).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("kinds:") as string,
    });
    expect(await readAddress(deps(false), { callId: "4", path: "@./agents" }, asFile)).toEqual({
      status: "rejected",
      reason: "file:agents",
    });
  });

  it("reads an @-prefixed real path unless its first segment is a kind", async () => {
    const root = mkdtempSync(join(tmpdir(), "atpath-"));
    mkdirSync(join(root, "@types"));
    writeFileSync(join(root, "@types", "x.d.ts"), "declare const x: 1;\n");
    writeFileSync(join(root, "@out"), "a file named like a kind\n");
    const at = (writes = false) => ({
      ...deps(writes),
      run: makeRun({ workspaceRoot: root }),
    });
    expect(await readAddress(at(), { callId: "8", path: "@types/x.d.ts" }, asFile)).toEqual({
      status: "rejected",
      reason: "file:@types/x.d.ts",
    });
    // A reserved kind wins over a file of that name.
    expect(await readAddress(at(), { callId: "10", path: "@out" }, asFile)).not.toMatchObject({
      reason: "file:@out",
    });
    expect(await readAddress(at(), { callId: "11", path: "@missing/x" }, asFile)).toMatchObject({
      reason: expect.stringContaining("@./") as string,
    });
  });

  it("searches the rendered text", async () => {
    const found = await searchAddress(
      deps(false),
      {
        callId: "5",
        path: "@out/call_1",
        query: "line",
        range: { offset: 0, length: 100 },
        maxResults: 2,
      },
      asFile,
    );
    expect(found).toMatchObject({ operation: "search", matches: [0, 7], truncated: true });
  });

  it("writes only when the admitted run allows it", async () => {
    const refused = await writeAddress(deps(false), {
      callId: "6",
      path: "@out/w.txt",
      mode: "create",
      content: "x",
    });
    expect(refused).toMatchObject({ status: "rejected" });
    const allowed = await writeAddress(deps(true), {
      callId: "7",
      path: "@out/w.txt",
      mode: "create",
      content: "x",
    });
    expect(allowed).toMatchObject({ status: "completed", operation: "write" });
  });
});
