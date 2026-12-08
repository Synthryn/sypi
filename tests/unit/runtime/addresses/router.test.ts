import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { prepareCommandAddresses } from "../../../../packages/runtime/src/addresses/command.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import {
  createArtifactStore,
  MAX_ARTIFACT_BYTES,
} from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import { AddressRuntime } from "../../../../packages/runtime/src/addresses/runtime.ts";
import {
  validateKindSpec,
  type AddressKindSpec,
} from "../../../../packages/runtime/src/addresses/spec.ts";
import { AddressError, type AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";

const base: AddressKindSpec = {
  kind: "notes",
  summary: "notes",
  backing: "generated",
  selector: "lines",
  list: async () => [],
  read: async () => "",
};
const policy = {
  performer: "handler",
  scope: "coordination",
  tier: "write",
  maxBytes: 10,
} as const;
const handler = async () => "ok";

describe("kind spec validation", () => {
  it.each<[string, AddressKindSpec]>([
    ["bad name", { ...base, kind: "Notes" }],
    ["multi-line summary", { ...base, summary: "a\nb" }],
    ["file backing without locate", { ...base, backing: "file" }],
    ["locate on a generated kind", { ...base, locate: () => "/x" }],
    ["write on a remote kind", { ...base, backing: "remote", write: { ...policy, handler } }],
    ["handler performer without a handler", { ...base, backing: "live", write: policy }],
    [
      "located-file with a handler",
      {
        ...base,
        backing: "file",
        locate: () => "/x",
        write: { ...policy, performer: "located-file", scope: "sandbox", handler },
      },
    ],
    [
      "located-file on a generated kind",
      { ...base, write: { ...policy, performer: "located-file", scope: "sandbox" } },
    ],
    ["workspace write by handler", { ...base, write: { ...policy, scope: "workspace", handler } }],
    [
      "coordination write on a file kind",
      {
        ...base,
        backing: "file",
        locate: () => "/x",
        write: { ...policy, handler },
      },
    ],
    ["zero byte limit", { ...base, backing: "live", write: { ...policy, maxBytes: 0, handler } }],
  ])("rejects %s", (_name, spec) => {
    expect(() => validateKindSpec(spec)).toThrow(TypeError);
  });

  it("accepts a consistent spec and refuses duplicates and unreserved names", () => {
    const live: AddressKindSpec = {
      ...base,
      kind: "jobs",
      backing: "live",
      write: { ...policy, handler },
    };
    expect(() => validateKindSpec(live)).not.toThrow();
    const router = new AddressRuntime([live]);
    expect(() => router.register(live)).toThrow(/already registered/u);
    expect(() => router.register(base)).toThrow(/not a reserved/u);
  });
});

const owner: ManagedFileOwnerPort = {
  isRevoked: () => false,
  isRevokedNow: () => false,
  requestEdit: async () => undefined,
  requestWrite: async (request) => ({ approvalId: "a", approvalBinding: request.approvalBinding }),
};

async function open(writes: boolean, extra: Partial<AddressRun> = {}) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-router-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const store = join(temporary, "artifacts");
  mkdirSync(store, { mode: 0o700 });
  chmodSync(store, 0o700);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const scope: JournalScope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "sub",
  };
  await journal.admit({ scope, payload: { text: "go" } });
  const runtime = createAddressRuntime({
    jobs: new JobManager(),
    artifacts: createArtifactStore(() => store),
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
  const run = {
    sessionKey: "k",
    sessionId: "s",
    runId: "run",
    profileId: "p",
    writes,
    workspaceRoot: workspace,
    workspaceReadable: false,
    skills: [],
    settings: [],
    outputs: { list: async () => [], read: async () => undefined },
    ...extra,
  } as unknown as AddressRun;
  const tools = await createManagedFileTools({
    root: workspace,
    execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
    scope,
    journal,
    owner,
    policy: { grants: [{ id: "all", directory: ".", operations: ["read", "write"] }] },
    addresses: { runtime, run },
  });
  return {
    tools,
    runtime,
    run,
    close: async () => {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
    },
  };
}

const command = (argv: string[]): CommandToolCall => ({
  kind: "command",
  callId: "c1",
  executable: "sh",
  argv,
  cwd: ".",
  why: "test",
});

describe("tools consult the router", () => {
  it("edits an @out artifact against the revision a whole read returned", async () => {
    const { tools, runtime, run, close } = await open(true);
    try {
      await runtime.write(run, "@out/n.md", "one\ntwo\n", "create");
      const read = await tools.read({ callId: "r1", path: "@out/n.md" });
      if (read.status !== "completed" || read.operation !== "read") throw new Error("no revision");
      expect(read.text).toBe("one\ntwo\n");
      const stale = await tools.edit({
        callId: "e0",
        path: "@out/n.md",
        expectedRevision: `sha256:${"0".repeat(64)}`,
        replacement: "x",
      });
      expect(stale).toMatchObject({ status: "stale", revision: read.revision });
      const edited = await tools.edit({
        callId: "e1",
        path: "@out/n.md",
        expectedRevision: read.revision,
        replacement: "one\nthree\n",
      });
      expect(edited).toMatchObject({ status: "completed", operation: "edit" });
      expect(await runtime.read(run, "@out/n.md")).toBe("one\nthree\n");
    } finally {
      await close();
    }
  });

  it("refuses to edit when model writes are off, and a kind that has no file", async () => {
    const { tools, close } = await open(false);
    try {
      expect(
        await tools.edit({
          callId: "e2",
          path: "@out/n.md",
          expectedRevision: `sha256:${"0".repeat(64)}`,
          replacement: "x",
        }),
      ).toMatchObject({
        status: "rejected",
        reason: expect.stringContaining("read-only") as string,
      });
    } finally {
      await close();
    }
    const allowed = await open(true);
    try {
      expect(
        await allowed.tools.edit({
          callId: "e3",
          path: "@docs/x",
          expectedRevision: `sha256:${"0".repeat(64)}`,
          replacement: "x",
        }),
      ).toMatchObject({ status: "rejected" });
    } finally {
      await allowed.close();
    }
  });

  it("search enumerates a generated container and a glob of its entries", async () => {
    const { tools, runtime, run, close } = await open(true);
    try {
      await runtime.write(run, "@out/a.md", "needle here", "create");
      await runtime.write(run, "@out/b.txt", "needle too", "create");
      await runtime.write(run, "@out/c.md", "nothing", "create");
      const search = (path: string) =>
        tools.search({
          callId: `s-${path}`,
          path,
          query: "needle",
          range: { offset: 0, length: 1000 },
          maxResults: 10,
        });
      const all = await search("@out");
      expect(all).toMatchObject({ status: "completed", operation: "workspace-search" });
      if (all.status !== "completed" || all.operation !== "workspace-search") throw new Error();
      expect(all.matches.map((match) => match.path).toSorted()).toEqual([
        "@out/a.md",
        "@out/b.txt",
      ]);
      const globbed = await search("@out/*.md");
      if (globbed.status !== "completed" || globbed.operation !== "workspace-search")
        throw new Error();
      expect(globbed.matches).toEqual([{ path: "@out/a.md", offset: 0 }]);
    } finally {
      await close();
    }
  });
});

describe("the shell and addresses", () => {
  it("`echo hi > @out/x.txt` creates the artifact when writes are allowed", async () => {
    const { runtime, run, close } = await open(true);
    try {
      const prepared = prepareCommandAddresses(
        { runtime, run },
        command(["-c", "echo hi > @out/x.txt"]),
      );
      if (prepared === undefined) throw new Error("not prepared");
      expect(prepared.tier).toBe("write");
      expect(prepared.call.why).toContain("@out/x.txt (write)");
      expect(prepared.call.argv[1]).not.toContain("@out");
      execFileSync("sh", [...prepared.call.argv], { cwd: run.workspaceRoot });
      expect(prepared.finish()).toBeUndefined();
      expect(await runtime.read(run, "@out/x.txt")).toBe("hi\n");
      // The file is now readable by another command as its real path.
      const reader = prepareCommandAddresses({ runtime, run }, command(["-c", "cat @out/x.txt"]));
      expect(reader?.tier).toBe("read");
      expect(execFileSync("sh", [...(reader?.call.argv ?? [])]).toString()).toBe("hi\n");
    } finally {
      await close();
    }
  });

  it("refuses a redirect when writes are off, and leaves non-address words alone", async () => {
    const { runtime, run, close } = await open(false);
    try {
      for (const argv of [
        ["-c", "echo hi > @out/x.txt"],
        ["echo", "hi", ">", "@out/x.txt"],
      ])
        expect(() => prepareCommandAddresses({ runtime, run }, command(argv))).toThrow(
          AddressError,
        );
      expect(await runtime.list(run, "out")).toEqual([]);
      expect(
        prepareCommandAddresses(
          { runtime, run },
          command(["-c", "echo me@example.com @types/node @jobs/1"]),
        ),
      ).toBeUndefined();
      const artifact = runtime.locate(run, "@out/x.txt");
      expect(artifact !== undefined && existsSync(artifact)).toBe(false);
    } finally {
      await close();
    }
  });

  it("removes a redirected artifact that outgrew its limit", async () => {
    const { runtime, run, close } = await open(true);
    try {
      const prepared = prepareCommandAddresses(
        { runtime, run },
        command(["-c", `head -c ${MAX_ARTIFACT_BYTES + 1} /dev/zero > @out/big.bin`]),
      );
      execFileSync("sh", [...(prepared?.call.argv ?? [])]);
      expect(prepared?.finish()).toContain("limited to");
      expect(await runtime.list(run, "out")).toEqual([]);
    } finally {
      await close();
    }
  });

  it.each([true, false])(
    "gives a bare artifact token its real file at read tier, with a stable argv (writes %s)",
    async (writes) => {
      const { runtime, run, close } = await open(true);
      try {
        await runtime.write(run, "@out/x", "small", "create");
        const path = runtime.locate(run, "@out/x");
        const live = { ...run, writes };
        const first = prepareCommandAddresses(
          { runtime, run: live },
          command(["-c", "cat @out/x"]),
        );
        const second = prepareCommandAddresses(
          { runtime, run: live },
          command(["-c", "cat @out/x"]),
        );
        expect(first?.tier).toBe("read");
        expect(first?.call.argv).toEqual(second?.call.argv);
        expect(first?.call.argv.join(" ")).toContain(path);
        expect(first?.call.why).toContain("the command receives the real file");
      } finally {
        await close();
      }
    },
  );

  it("lets a background command read an artifact", async () => {
    const { runtime, run, close } = await open(true);
    try {
      await runtime.write(run, "@out/x", "kept\n", "create");
      const prepared = prepareCommandAddresses(
        { runtime, run },
        command(["-c", "sleep 0.2; cat @out/x"]),
      );
      const { stdout } = await promisify(execFile)("sh", [...(prepared?.call.argv ?? [])]);
      expect(stdout).toBe("kept\n");
    } finally {
      await close();
    }
  });

  it("removes and reports an artifact a command grew past its limit through a bare token", async () => {
    const { runtime, run, close } = await open(true);
    try {
      await runtime.write(run, "@out/x", "small", "create");
      const prepared = prepareCommandAddresses(
        { runtime, run },
        command(["-c", `head -c ${MAX_ARTIFACT_BYTES + 1} /dev/zero | tee @out/x > /dev/null`]),
      );
      execFileSync("sh", [...(prepared?.call.argv ?? [])]);
      expect(prepared?.finish()).toContain("limited to");
      expect(await runtime.list(run, "out")).toEqual([]);
    } finally {
      await close();
    }
  });
});

describe("model instructions", () => {
  it("list only the kinds available to the run, and mark writable ones", async () => {
    const { runtime, run, close } = await open(false, { attended: true });
    try {
      const text = runtime.instructions(run);
      expect(text).toContain("@out");
      expect(text).not.toContain("@git");
      expect(text).not.toContain("@skills");
      // A reply to the person is the one write the read-only setting does not turn off.
      expect(text).not.toMatch(/@out .*\(writable\)/u);
      expect(text).toMatch(/@reply .*\(writable\)/u);
      const richer = {
        ...run,
        writes: true,
        workspaceReadable: true,
        skills: [{ id: "s", text: "t" }],
      };
      const more = runtime.instructions(richer);
      expect(more).toContain("@git");
      expect(more).toContain("@skills");
      expect(more).toMatch(/@out .*\(writable\)/u);
      expect(more).not.toMatch(/@settings .*\(writable\)/u);
      expect(await runtime.read(run, "@help")).not.toMatch(/^@git /mu);
    } finally {
      await close();
    }
  });
});
