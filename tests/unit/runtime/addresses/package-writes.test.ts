import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import { createArtifactStore } from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import { AddressError, type AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";
import { pluginAddresses } from "../../../../packages/runtime/src/service/application/addresses.ts";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const state = mkdtempSync(join(tmpdir(), "package-writes-"));
temporaryRoots.push(state);
const artifacts = join(state, "out");
mkdirSync(artifacts, { mode: 0o700 });
chmodSync(artifacts, 0o700);

const tool = (packageId: string, contributionId: string, readOnly: boolean) => ({
  key: { packageId },
  registrationId: `${packageId}/${contributionId}`,
  revision: "1",
  descriptor: {
    kind: "tool",
    contributionId,
    description: `${packageId} kind`,
    consent: readOnly ? { readOnly: true } : {},
  },
});
const records = [
  // The write tool sorts before its read tool here, as it may for any package.
  tool("pad", "address-write", false),
  tool("pad", "address", true),
  tool("notes", "address", true),
  // A write tool claiming to be read-only is not a write declaration.
  tool("fake", "address", true),
  tool("fake", "address-write", true),
];
const invoked: { registrationId: string; input: Record<string, string> }[] = [];
const context = {
  options: {
    pluginRoute: {
      dispatcher: {
        discover: () => records,
        invokeTool: async (target: { registrationId: string }, input: Record<string, string>) => {
          invoked.push({ registrationId: target.registrationId, input });
          return { status: "completed", output: { text: `ok ${JSON.stringify(input)}` } };
        },
      },
      permissions: () => ({}),
    },
  },
} as unknown as RuntimeContext;

const runtime = createAddressRuntime({
  jobs: new JobManager(),
  artifacts: createArtifactStore(() => artifacts),
  docsDirectory: undefined,
  inbox: new AgentInbox(),
  agents: {
    children: () => [],
    peers: () => [],
    clients: () => [],
    retarget: () => "",
    childAgents: () => false,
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
  history: { list: async () => [], transcript: async () => undefined, own: async () => undefined },
  attachments: { list: async () => undefined },
  plugins: () => [],
  pluginKinds: () => pluginAddresses(context),
});

const makeRun = (writes: boolean): AddressRun =>
  ({
    sessionKey: "key-1",
    sessionId: "s1",
    runId: "run-1",
    profileId: "p",
    scope: {},
    profile: { profile: {} },
    configRevision: "rev",
    writes,
    workspaceRoot: state,
    workspaceReadable: false,
    settings: [],
    skills: [],
    rules: async () => undefined,
    outputs: { list: async () => [], read: async () => undefined },
  }) as unknown as AddressRun;

describe("package address writes", () => {
  it("writes through the package's address-write tool when model writes are on", async () => {
    invoked.length = 0;
    await runtime.write(makeRun(true), "@pad/doc/1?x=2", "new text", "replace");
    expect(invoked).toEqual([
      {
        registrationId: "pad/address-write",
        input: { path: "doc/1", query: "x=2", content: "new text" },
      },
    ]);
  });

  it("refuses the same write while model writes are off", async () => {
    invoked.length = 0;
    await expect(runtime.write(makeRun(false), "@pad/doc/1", "x", "replace")).rejects.toThrow(
      /meta addresses: model writes/u,
    );
    expect(invoked).toEqual([]);
  });

  it("keeps a package without a write declaration read-only, but readable", async () => {
    invoked.length = 0;
    for (const kind of ["notes", "fake"]) {
      await expect(
        runtime.write(makeRun(true), `@${kind}/a`, "x", "replace"),
      ).rejects.toBeInstanceOf(AddressError);
      expect(await runtime.read(makeRun(true), `@${kind}/a`)).toContain("ok");
    }
    expect(invoked).toHaveLength(2);
    expect(invoked.every((call) => call.registrationId.endsWith("/address"))).toBe(true);
  });

  it("marks only the writable kind as writable in the model's instructions", () => {
    const text = runtime.instructions(makeRun(true));
    expect(text).toMatch(/@pad .*\(writable\)/u);
    expect(text).not.toMatch(/@notes .*\(writable\)/u);
    expect(runtime.instructions(makeRun(false))).not.toMatch(/\(writable\)/u);
  });
});
