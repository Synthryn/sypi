import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import type { AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";
import { installAddresses } from "../../../../packages/runtime/src/service/application/addresses.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const state = mkdtempSync(join(tmpdir(), "agents-profile-"));
temporaryRoots.push(state);
chmodSync(state, 0o700);
mkdirSync(join(state, "work"), { mode: 0o700 });

const origin = "official";
const packageId = "subagents";

/** Two profiles that differ only in `subagents`; the window has the other one's session open. */
function runtimeFor(openProfile: string) {
  const manifest = {
    identity: { id: packageId, origin, version: "1.0.0" },
    commands: [],
    tools: [],
    hooks: [],
    ui: { surfaces: [] },
    requestedCapabilities: [],
  };
  const ctx = {
    stateDirectory: state,
    workspaceDirectory: join(state, "work"),
    session: { profile: { id: openProfile } },
    seed: { profile: { id: openProfile } },
    sessions: new Map(),
    activeTurns: new Map(),
    childSnapshots: new Map(),
    options: {
      pluginManagement: {
        list: () => ({
          generation: "g",
          packages: [{ enabled: true, state: "active", binding: { manifest } }],
        }),
      },
    },
    profileCatalog: {
      resolve: (_editor: string, profileId: string) => ({
        sections: {
          pluginConfiguration: {
            values: {
              hostPackages: profileId === "with" ? [{ origin, packageId, enabled: true }] : [],
            },
          },
        },
      }),
    },
    installedForProfile: (profileId: string) => ({
      generation: "g",
      packages: [
        { enabled: profileId === "with", state: "active", label: packageId, binding: { manifest } },
      ],
    }),
    runTools: {
      jobs: new JobManager(),
      addresses: {
        inbox: new AgentInbox(),
        runtime: undefined as unknown,
        policySettings: [],
        replyPerMinute: 6,
      },
    },
  } as unknown as RuntimeContext;
  installAddresses(ctx);
  return ctx.runTools.addresses.runtime as {
    read(run: AddressRun, address: string): Promise<string>;
  };
}

const run = (profileId: string): AddressRun =>
  ({
    sessionKey: "key",
    sessionId: "s1",
    runId: "root",
    profileId,
    scope: { clientId: "c" },
    workspaceRoot: state,
    workspaceReadable: false,
    settings: [],
    skills: [],
    rules: async () => undefined,
    outputs: { list: async () => [], read: async () => undefined },
  }) as unknown as AddressRun;

describe("child agents follow the run's profile", () => {
  it("shows subagent paths only to runs of the profile that enables the package", async () => {
    for (const open of ["with", "without"]) {
      const runtime = runtimeFor(open);
      expect(await runtime.read(run("with"), "@agents")).not.toContain("subagents package");
      expect(await runtime.read(run("without"), "@agents")).toContain("subagents package");
    }
  });

  it("lists a plugin as running only to runs of the profile that enables it", async () => {
    for (const open of ["with", "without"]) {
      const runtime = runtimeFor(open);
      expect(await runtime.read(run("with"), "@plugins")).toContain("1.0.0  active  subagents");
      expect(await runtime.read(run("without"), "@plugins")).toContain(
        "1.0.0  disabled  subagents",
      );
    }
  });
});
