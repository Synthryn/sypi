import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import { prepareCommandAddresses } from "../../../../packages/runtime/src/addresses/command.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import { createArtifactStore } from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import {
  AddressRuntime,
  type PluginAddressPort,
} from "../../../../packages/runtime/src/addresses/runtime.ts";
import type { AddressKindSpec } from "../../../../packages/runtime/src/addresses/spec.ts";
import { AddressError, type AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const temporary = mkdtempSync(join(tmpdir(), "routing-fixes-"));
temporaryRoots.push(temporary);
const privateDirectory = (name: string): string => {
  const path = join(temporary, name);
  mkdirSync(path, { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
};

const makeRun = (overrides: Partial<AddressRun> = {}): AddressRun =>
  ({
    sessionKey: "key-1",
    sessionId: "s1",
    runId: "run-1",
    profileId: "p",
    writes: false,
    workspaceRoot: temporary,
    workspaceReadable: false,
    settings: [],
    skills: [],
    outputs: { list: async () => [], read: async () => undefined },
    ...overrides,
  }) as unknown as AddressRun;

const spec = (overrides: Partial<AddressKindSpec>): AddressKindSpec => ({
  kind: "skills",
  summary: "files",
  backing: "generated",
  selector: "lines",
  list: async () => [],
  read: async () => "",
  ...overrides,
});

const command = (word: string): CommandToolCall => ({
  kind: "command",
  callId: "c1",
  executable: "sh",
  argv: ["-c", word],
  cwd: ".",
  why: "test",
});

const digest = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

describe("package kinds", () => {
  it("take their own ?query selectors and still page with :from-to", async () => {
    const port: PluginAddressPort = {
      kinds: () => ["github"],
      read: async (_run, _kind, address) =>
        `${new URLSearchParams(address.query).toString()}|${JSON.stringify(address.range?.parts ?? "")}`,
    };
    const runtime = new AddressRuntime([], () => port);
    const run = makeRun();
    expect(await runtime.read(run, "@github/x?state=open&limit=5")).toBe('state=open&limit=5|""');
    expect(await runtime.read(run, "@github/x:2-3")).toBe('|[{"from":2,"to":3}]');
  });
});

describe("instructions of runs that cannot use a write", () => {
  const runtime = createAddressRuntime({
    jobs: new JobManager(),
    artifacts: createArtifactStore(() => privateDirectory("instructions")),
    docsDirectory: undefined,
    inbox: new AgentInbox(),
    agents: {
      children: () => [],
      peers: () => [],
      clients: () => [],
      retarget: () => "",
      childAgents: () => true,
      stop: () => false,
      wake: async () => "refused" as const,
    },
    sessions: {
      list: () => [],
      transcript: async () => undefined,
      search: async () => ({
        hits: [],
        sessions: 0,
        byTool: {},
        byDay: {},
        byModel: {},
        byProject: {},
        truncated: false,
      }),
    },
    history: {
      list: async () => [],
      transcript: async () => undefined,
      own: async () => undefined,
    },
    attachments: { list: async () => undefined },
    plugins: () => [],
  });

  it("omit @reply and (writable) for a subagent, an unattended run and a run without a write tool", () => {
    const attended = makeRun({ writes: true, attended: true, writeTool: true });
    const text = runtime.instructions(attended);
    expect(text).toMatch(/@reply .*\(writable\)/u);
    expect(text).toMatch(/@out .*\(writable\)/u);

    for (const run of [
      { ...attended, parentRunId: "parent" },
      { ...attended, attended: false },
    ])
      expect(runtime.instructions(run)).not.toContain("@reply");

    const noWriteTool = runtime.instructions({ ...attended, writeTool: false });
    expect(noWriteTool).not.toContain("(writable)");
  });
});

describe("searching entries", () => {
  const files = [
    { path: "review/a.md", detail: "" },
    { path: "review/b.txt", detail: "" },
    { path: "other/c.md", detail: "" },
  ];

  it("matches a glob against the whole path below the kind", async () => {
    const runtime = new AddressRuntime([
      spec({ list: async () => files, read: async (_run, address) => address.path.join("/") }),
    ]);
    const found = await runtime.entries(makeRun(), "@skills/review/*.md");
    expect(found?.entries.map((entry) => entry.address)).toEqual(["@skills/review/a.md"]);
  });

  it("does not read every entry of a container that is not file-backed", async () => {
    let reads = 0;
    const runtime = new AddressRuntime([
      spec({
        kind: "session",
        list: async () => files,
        read: async () => {
          reads += 1;
          return "x";
        },
      }),
    ]);
    expect(await runtime.entries(makeRun(), "@session")).toBeUndefined();
    expect(reads).toBe(0);
  });

  it("caps a file-backed container and says there was more", async () => {
    const many = Array.from({ length: 250 }, (_, index) => ({ path: `f${index}`, detail: "" }));
    const runtime = new AddressRuntime([
      spec({
        backing: "file",
        locate: () => undefined,
        list: async () => many,
        read: async () => "x",
      }),
    ]);
    const found = await runtime.entries(makeRun(), "@skills");
    expect(found?.entries).toHaveLength(200);
    expect(found?.more).toBe(true);
  });

  it("counts entries it tried to read, not only the ones that read", async () => {
    const many = Array.from({ length: 250 }, (_, index) => ({ path: `f${index}`, detail: "" }));
    let reads = 0;
    const runtime = new AddressRuntime([
      spec({
        backing: "file",
        locate: () => undefined,
        list: async () => many,
        read: async () => {
          reads += 1;
          throw new Error("unreadable");
        },
      }),
    ]);
    const found = await runtime.entries(makeRun(), "@skills");
    expect(reads).toBe(200);
    expect(found?.more).toBe(true);
  });
});

describe("shell output redirections", () => {
  const runtime = createAddressRuntime({
    jobs: new JobManager(),
    artifacts: createArtifactStore(() => privateDirectory("redirects")),
    docsDirectory: undefined,
    inbox: new AgentInbox(),
    agents: {
      children: () => [],
      peers: () => [],
      clients: () => [],
      retarget: () => "",
      childAgents: () => true,
      stop: () => false,
      wake: async () => "refused" as const,
    },
    sessions: {
      list: () => [],
      transcript: async () => undefined,
      search: async () => ({
        hits: [],
        sessions: 0,
        byTool: {},
        byDay: {},
        byModel: {},
        byProject: {},
        truncated: false,
      }),
    },
    history: {
      list: async () => [],
      transcript: async () => undefined,
      own: async () => undefined,
    },
    attachments: { list: async () => undefined },
    plugins: () => [],
  });
  const forms = [
    "echo hi 2>@out/x.txt",
    "echo hi 2> @out/x.txt",
    "echo hi &>@out/x.txt",
    "echo hi >|@out/x.txt",
    "echo hi >>|@out/x.txt",
    'echo hi > "@out/x.txt"',
  ];

  it.each(forms)("%s needs the write setting and never exposes the real path", (word) => {
    expect(() => prepareCommandAddresses({ runtime, run: makeRun() }, command(word))).toThrow(
      AddressError,
    );
    const prepared = prepareCommandAddresses(
      { runtime, run: makeRun({ writes: true }) },
      command(word),
    );
    expect(prepared?.tier).toBe("write");
    expect(prepared?.call.why).toContain("@out/x.txt (write)");
    expect(prepared?.call.argv[1]).not.toContain("@out");
  });
});

describe("artifacts saved before the per-session folders", () => {
  const legacy = (base: string, session: string, name: string, text: string): string => {
    const path = join(base, `${digest(session)}.${digest(name)}.json`);
    writeFileSync(path, JSON.stringify({ name, text }), { mode: 0o600 });
    return path;
  };

  it("move into the session's folder once, losing nothing", () => {
    const base = privateDirectory("legacy");
    const old = legacy(base, "key-1", "notes.md", "kept");
    const other = legacy(base, "key-2", "theirs.md", "not mine");
    const store = createArtifactStore(() => base);
    expect(store.list("key-1")).toEqual([{ name: "notes.md", bytes: 4 }]);
    expect(store.read("key-1", "notes.md")).toBe("kept");
    expect(existsSync(old)).toBe(false);
    expect(existsSync(other)).toBe(true);
    const again = createArtifactStore(() => base);
    expect(again.read("key-1", "notes.md")).toBe("kept");
    expect(readdirSync(join(base, digest("key-1")))).toEqual(["notes.md"]);
  });

  it("keep a legacy file whose name now holds different text", () => {
    const base = privateDirectory("legacy-conflict");
    mkdirSync(join(base, digest("key-1")), { mode: 0o700 });
    writeFileSync(join(base, digest("key-1"), "notes.md"), "newer");
    const old = legacy(base, "key-1", "notes.md", "older");
    expect(createArtifactStore(() => base).read("key-1", "notes.md")).toBe("newer");
    expect(readFileSync(old, "utf8")).toContain("older");
  });
});
