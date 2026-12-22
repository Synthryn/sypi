import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, afterAll } from "vitest";
import type { StoredAttachment } from "../../../../packages/runtime/src/sessions/stored-attachments.ts";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import type { Journal } from "../../../../packages/runtime/src/storage/journal.ts";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import {
  readAddress,
  searchAddress,
  writeAddress,
} from "../../../../packages/runtime/src/addresses/execute.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import { createArtifactStore } from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import {
  AgentInbox,
  type ChildAgent,
} from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import type { PluginAddressPort } from "../../../../packages/runtime/src/addresses/runtime.ts";
import { AddressError, type AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const child = (runId: string, lifecycle: "running" | "terminal"): ChildAgent =>
  ({
    child: { execution: { runId } },
    parent: { identity: { sessionId: "s1" }, execution: { runId: "run-1" } },
    role: { label: "Reviewer" },
    lifecycle,
    outcome: lifecycle === "terminal" ? "completed" : null,
    result: lifecycle === "terminal" ? { revision: "1", text: "found two bugs" } : null,
    ...(lifecycle === "running"
      ? {
          model: "alpha",
          progress: {
            startedAtMs: Date.now() - 5000,
            intent: "reading the auth module",
            tool: "read",
            inputTokens: 120,
            outputTokens: 30,
          },
        }
      : {}),
  }) as unknown as ChildAgent;

let ownCut = false;
const retargeted: [string, { model?: string; effort?: string }][] = [];
const attachments: StoredAttachment[] = [
  {
    kind: "file",
    path: "src/a.ts",
    from: 2,
    to: 3,
    truncated: false,
    text: "l1\nl2\nl3",
  },
  { kind: "image", name: "shot.png", mimeType: "image/png", bytes: 4096 },
  { kind: "har", path: "net.har", entries: 3 },
];

const state = mkdtempSync(join(tmpdir(), "addr-"));
temporaryRoots.push(state);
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
temporaryRoots.push(docs);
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
        ? [
            {
              id: "s2",
              title: "Other",
              status: "running",
              latest: "working on tests",
            },
          ]
        : [],
    clients: (except, profile) =>
      profile === "p" && except !== "w2"
        ? [
            {
              id: "w2",
              sessionId: "s2",
              status: "idle",
              lastActiveMs: Date.now() - 30_000,
            },
          ]
        : [],
    retarget: (id, change) => {
      retargeted.push([id, change]);
      return `${id}: its next attempt runs on ${change.model ?? "the same model"}`;
    },
    childAgents: () => true,
    stop: () => false,
    wake: async () => "refused" as const,
  },
  sessions: {
    search: async (profile, request) =>
      profile === "p"
        ? {
            hits:
              request.query === "needle"
                ? [
                    {
                      sessionId: "s2",
                      kind: "user" as const,
                      text: "a needle here",
                    },
                  ]
                : [],
            sessions: 1,
            byTool: { shell: 2 },
            byDay: { "2026-01-01": { sessions: 1, messages: 2, toolCalls: 2 } },
            byModel: {},
            byProject: {},
            truncated: false,
          }
        : {
            hits: [],
            sessions: 0,
            byTool: {},
            byDay: {},
            byModel: {},
            byProject: {},
            truncated: false,
          },
    list: (profile) => (profile === "p" ? [{ id: "s2", title: "Other", status: "idle" }] : []),
    transcript: async (id, profile) => (id === "s2" && profile === "p" ? transcript : undefined),
  },
  history: {
    list: async (profile) =>
      profile === "p" ? [{ id: "c-done", title: "Reviewer", status: "completed" }] : [],
    transcript: async (id, profile) =>
      id === "c-done" && profile === "p" ? transcript : undefined,
    own: async (id, profile) =>
      id === "s1" && profile === "p"
        ? {
            turns: transcript,
            compactions: [{ replaced: 6, summary: "earlier work on the parser" }],
            earlierCut: ownCut,
          }
        : undefined,
  },
  attachments: {
    list: async (id, profile) => (id === "s1" && profile === "p" ? attachments : undefined),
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

const asFile = async (target: { readonly path: string }) =>
  ({ status: "rejected", reason: `file:${target.path}` }) as const;
const asPath = async (path: string) => ({ status: "rejected", reason: `file:${path}` }) as const;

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
  rules: async () => ({
    text: "Be brief.",
    sources: [{ kind: "rule-file", id: "AGENTS.md" }],
  }),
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
    expect(await runtime.read(run, "@agents/inbox")).toContain("no messages");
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

  it("session search: paged hits, stats and time words, refused for another profile and bad input", async () => {
    const run = makeRun();
    expect(await runtime.read(run, "@session?query=needle&since=7d")).toContain("a needle here");
    expect(await runtime.read(run, "@session?stats=1&until=2026-01-01")).toContain(
      "shell  2 calls",
    );
    expect(await runtime.read(makeRun({ profileId: "q" }), "@session?query=needle")).toContain(
      "no matches",
    );
    await expect(runtime.read(run, "@session?since=soon")).rejects.toThrow(/since must be/u);
    await expect(runtime.read(run, "@session?toolArg=x")).rejects.toThrow(/needs tool/u);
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
    temporaryRoots.push(repo);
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
    const root = mkdtempSync(join(tmpdir(), "repo-hard-"));
    temporaryRoots.push(root);
    const repo = join(root, "repo");
    mkdirSync(repo);
    const marker = join(root, "marker");
    const script = join(root, "hook.sh");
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
      "delivered to c-live",
    );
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
    temporaryRoots.push(root);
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
      asPath,
    );
    expect(found).toMatchObject({
      operation: "search",
      matches: [0, 7],
      truncated: true,
    });
  });

  it("writes only when the admitted run allows it", async () => {
    const input = { path: "@out/w.txt", mode: "create", content: "x" } as const;
    const refused = await writeAddress(deps(false), { callId: "6", ...input }, asPath);
    expect(refused).toMatchObject({ status: "rejected" });
    const allowed = await writeAddress(deps(true), { callId: "7", ...input }, asPath);
    expect(allowed).toMatchObject({ status: "completed", operation: "write" });
  });
});

describe("live agents, windows, history and attachments", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("shows a running child's progress and nothing for a finished one", async () => {
    const run = makeRun();
    const live = await runtime.read(run, "@agents/c-live");
    expect(live).toContain("model: alpha");
    expect(live).toContain("doing: reading the auth module");
    expect(live).toContain("tool: read");
    expect(live).toContain("elapsed: 5s");
    expect(live).toContain("tokens: 120 in, 30 out");
    const done = await runtime.read(run, "@agents/c-done");
    expect(done).not.toContain("elapsed:");
    expect(done).not.toContain("tokens:");
  });

  it("moves only an own unfinished child, and only with writes allowed", async () => {
    retargeted.length = 0;
    await expect(
      runtime.write(makeRun(), "@agents/c-live/model", "beta", "create"),
    ).rejects.toThrow(/read-only/u);
    const run = makeRun({ writes: true });
    expect(await runtime.write(run, "@agents/c-live/model", " beta \n", "create")).toContain(
      "beta",
    );
    expect(await runtime.write(run, "@agents/c-live/effort", "high", "create")).toContain("c-live");
    expect(retargeted).toEqual([
      ["c-live", { model: "beta" }],
      ["c-live", { effort: "high" }],
    ]);
    for (const [path, content, why] of [
      ["@agents/c-done/model", "beta", /has finished/u],
      ["@agents/someone-else/model", "beta", /not one of this session/u],
      ["@agents/c-live/tools", "x", /stop, model or effort/u],
      ["@agents/c-live/model", "  ", /write one model name/u],
      ["@agents/peers/model", "beta", /not another session/u],
    ] as const)
      await expect(runtime.write(run, path, content, "create")).rejects.toThrow(why);
    await expect(
      runtime.write(
        makeRun({ writes: true, sessionId: "s9" }),
        "@agents/c-live/model",
        "beta",
        "create",
      ),
    ).rejects.toThrow(/not one of this session/u);
    expect(retargeted).toHaveLength(2);
  });

  it("lists other windows of the same profile only, never the caller's own", async () => {
    const peers = await runtime.read(makeRun(), "@agents/peers");
    expect(peers).toMatch(/window w2 {2}idle {2}session s2 {2}active 30s ago/u);
    const asW2 = makeRun({ scope: { clientId: "w2" } as AddressRun["scope"] });
    expect(await runtime.read(asW2, "@agents/peers")).not.toContain("window w2");
    const other = await runtime.read(makeRun({ profileId: "q" }), "@agents/peers");
    expect(other).not.toContain("w2");
  });

  it("history: stored transcripts with the session selectors, same profile only", async () => {
    const run = makeRun();
    expect(await runtime.read(run, "@history")).toContain("c-done");
    const last = await runtime.read(run, "@history/c-done?turns=-1");
    expect(last).toContain("question 4");
    expect(last).not.toContain("question 3");
    expect(await runtime.read(run, "@history/c-done?turns=1&detail=brief")).not.toContain(
      "x".repeat(300),
    );
    await expect(runtime.read(run, "@history/nope")).rejects.toThrow(/no such transcript/u);
    const other = makeRun({ profileId: "q" });
    expect(await runtime.read(other, "@history")).not.toContain("c-done");
    await expect(runtime.read(other, "@history/c-done")).rejects.toThrow(/no such transcript/u);
    await expect(
      runtime.write(makeRun({ writes: true }), "@history/c-done", "x", "create"),
    ).rejects.toThrow(/cannot be written/u);
  });

  it("history/current: the run's own transcript, compactions only in the short view", async () => {
    const run = makeRun();
    expect(await runtime.read(run, "@history")).toContain("@history/current");
    const short = await runtime.read(run, "@history/current?turns=-1");
    expect(short).toContain("[compacted: 6 earlier messages");
    expect(short).toContain("earlier work on the parser");
    expect(short).toContain("question 4");
    expect(short).not.toContain("question 3");
    const full = await runtime.read(run, "@history/current/full?turns=-1");
    expect(full).toContain("question 4");
    expect(full).not.toContain("compacted");
    ownCut = true;
    try {
      expect(await runtime.read(run, "@history/current/full")).toContain("not available");
    } finally {
      ownCut = false;
    }
    await expect(runtime.read(run, "@history/current/other")).rejects.toThrow(/current\/full/u);
    await expect(runtime.read(makeRun({ sessionId: "s2" }), "@history/current")).rejects.toThrow(
      /no stored transcript/u,
    );
    await expect(runtime.read(makeRun({ profileId: "q" }), "@history/current")).rejects.toThrow(
      /no stored transcript/u,
    );
  });

  it("attachments ?q=: an image is answered by the run's own model, anything else is refused", async () => {
    const run = makeRun();
    const asked = await runtime.read(run, "@attachments/2?q=what colour is the button");
    expect(asked).toContain("image part");
    expect(asked).toContain("what colour is the button");
    await expect(runtime.read(run, "@attachments/1?q=why")).rejects.toThrow(/not one/u);
    await expect(runtime.read(run, "@attachments/2?x=1")).rejects.toThrow(/only \?q=/u);
    expect(await runtime.read(run, "@attachments/2")).not.toContain("image part");
  });

  it("attachments: files by line, images described not dumped, own session and profile only", async () => {
    const run = makeRun();
    const all = await runtime.read(run, "@attachments");
    expect(all).toContain("file  src/a.ts:2-3");
    expect(all).toContain("image  shot.png (image/png, 4 KiB)");
    const ranged = await runtime.read(run, "@attachments/1:2-3");
    expect(ranged).toContain("l2\nl3");
    expect(ranged).not.toContain("l1");
    await expect(runtime.read(run, "@attachments/1:9")).rejects.toThrow(/has 3 lines/u);
    expect(await runtime.read(run, "@attachments/2")).toContain("not shown as text");
    expect(await runtime.read(run, "@attachments/3")).toContain("har tool");
    await expect(runtime.read(run, "@attachments/9")).rejects.toThrow(/no such attachment/u);
    await expect(runtime.read(makeRun({ profileId: "q" }), "@attachments")).rejects.toThrow(
      /no stored prompts/u,
    );
    await expect(runtime.read(makeRun({ sessionId: "s2" }), "@attachments/1")).rejects.toThrow(
      /no stored prompts/u,
    );
  });
});
