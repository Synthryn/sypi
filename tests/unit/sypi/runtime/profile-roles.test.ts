import { describe, expect, it } from "vitest";
import { profileRoles } from "../../../../apps/sypi/src/runtime/profile-roles.ts";
import type { RuntimePolicy } from "../../../../apps/sypi/src/runtime/connect-shared.ts";

const ref = (id: string) => ({ credentialReference: `acct-${id}`, modelReference: `m-${id}` });
const policy = (modelRoles: RuntimePolicy["modelRoles"]): RuntimePolicy => ({
  resumeJitterSeconds: 0,
  unstatedBackoffSeconds: [],
  redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
  editFormats: {
    profiles: {},
    models: {},
    readLineNumbers: false,
    enabled: ["whole"],
    fuzzy: null,
    requireRead: false,
    generatedNudge: "none",
    generatedBlock: "none",
  },
  childFallbacks: {},
  modelRoles,
  approvals: { unattendedMinutes: 0 },
  offline: false,
  childParallel: 1,
  childWork: {
    worktreeBase: "",
    branchPrefix: "sypi/child-",
    keepWorktrees: false,
    isolation: true,
    autoApply: false,
    maxRuntimeSeconds: 0,
  },
  childDelegation: {
    delegation: "balanced",
    structured: true,
    maxBackground: 3,
    maxDetached: 0,
    revive: true,
    directorMode: false,
    allowedModels: [],
    maxEffort: "high",
    isolatedCommands: "deny",
    isolationBackend: "git-worktree",
    ovnfsPath: "",
    roleDirs: [],
  },
  providerRetry: { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 30_000 },
  providerStall: { firstEventMs: 0, idleMs: 0 },
  providerMaxInFlight: 2,
  providerResponsesWebsockets: false,
  providerMuseCodeStore: false,
  providerMaxInFlightBy: {},
  modelRequest: {},
  modelFallback: { chain: [], revert: "next-turn", on: "all" },
  disabledProviders: [],
  modelSources: ["provider"],
  customProviders: { enabled: false, path: "/nowhere/providers.json" },
  plugins: { toolDeadlines: { toolMs: 60_000, userWaitMs: 600_000 }, idleStopMinutes: 5 },
  mcpBudget: { connectMs: 10_000, sessionMs: 1_800_000 },
  liveTuning: {},
  mcpClient: {
    injectInstructions: false,
    shared: false,
    namespaceThreshold: 0,
    roots: "ask",
    readProjectFile: "off",
    elicitation: true,
    elicitationSeconds: 120,
    idleStopMinutes: 5,
    notifications: true,
    notificationDebounceMs: 500,
  },
  ask: { enabled: true, timeoutSeconds: 0, unattendedMinutes: 0 },
  addresses: {
    modelWrites: false,
    replyPerMinute: 6,
    settingsWrites: true,
    settingApprovalSeconds: 600,
    settingMaxValueChars: 512,
    privateSessions: false,
    sessionSearchSessions: 400,
    sessionSearchRecords: 4000,
    sessionSearchBudget: 16_384,
  },
});

/** Drafts held per profile, as the runtime keeps them for this connection. */
function runtime(drafts: Record<string, string> = {}, hold?: Promise<void>) {
  const writes: string[] = [];
  const peer = {
    loadDraft: async (id: string) => {
      if (id === "old") await hold;
      return { sections: { context: { values: { modelRoles: drafts[id] ?? "{}" } } } };
    },
    setContextSettings: (id: string, patch: { updates?: { modelRoles?: string } }) => {
      drafts[id] = patch.updates?.modelRoles ?? "{}";
      writes.push(id);
      return Promise.resolve({});
    },
  };
  return { peer: peer as never, drafts, writes };
}

describe("model roles in the attached profile", () => {
  it("goes into the draft of the profile served, and the runtime policy carries none", async () => {
    const { peer, drafts } = runtime();
    const roles = profileRoles(peer, () => "main");
    const sent = roles.split(policy({ fast: ref("a") }));
    await roles.sync();
    expect(sent).not.toHaveProperty("modelRoles");
    expect(JSON.parse(drafts["main"] ?? "")).toEqual({ fast: ref("a") });
  });

  it("follows the profile switched to, never leaving the roles in the other one", async () => {
    const { peer, drafts } = runtime({ other: JSON.stringify({ slow: ref("z") }) });
    let served = "main";
    const roles = profileRoles(peer, () => served);
    roles.split(policy({ fast: ref("a") }));
    await roles.sync();
    served = "other";
    await roles.sync();
    expect(JSON.parse(drafts["other"] ?? "")).toEqual({ slow: ref("z"), fast: ref("a") });
    roles.split(policy({}));
    await roles.sync();
    expect(JSON.parse(drafts["other"] ?? "")).toEqual({ slow: ref("z") });
    expect(JSON.parse(drafts["main"] ?? "")).toEqual({ fast: ref("a") });
  });

  it("writes nothing when the draft already holds the roles, or when no profile is open", async () => {
    const { peer, writes } = runtime({ main: JSON.stringify({ fast: ref("a") }) });
    let served: string | undefined;
    const roles = profileRoles(peer, () => served);
    roles.split(policy({ fast: ref("a") }));
    await roles.sync();
    served = "main";
    await roles.sync();
    await roles.sync();
    expect(writes).toEqual([]);
  });

  it("puts back the profile's own role value the window overwrote once the setting is unbound", async () => {
    const { peer, drafts } = runtime({
      main: JSON.stringify({ fast: ref("own"), slow: ref("s") }),
    });
    const roles = profileRoles(peer, () => "main");
    roles.split(policy({ fast: ref("window") }));
    await roles.sync();
    expect(JSON.parse(drafts["main"] ?? "")).toEqual({ fast: ref("window"), slow: ref("s") });
    roles.split(policy({ fast: ref("window2") }));
    await roles.sync();
    roles.split(policy({}));
    await roles.sync();
    expect(JSON.parse(drafts["main"] ?? "")).toEqual({ fast: ref("own"), slow: ref("s") });
  });

  it("writes nothing into a profile the snapshot left while its draft was loading", async () => {
    const opens: (() => void)[] = [];
    const gate = new Promise<void>((resolve) => opens.push(resolve));
    const { peer, writes } = runtime({}, gate);
    let served = "old";
    const roles = profileRoles(peer, () => served);
    roles.split(policy({ fast: ref("a") }));
    served = "new";
    opens.forEach((open) => open());
    await roles.sync();
    expect(writes).toEqual(["new"]);
  });

  it("keeps a newer edit of the profile when the setting is unbound", async () => {
    const { peer, drafts } = runtime({ main: JSON.stringify({ fast: ref("own") }) });
    const roles = profileRoles(peer, () => "main");
    roles.split(policy({ fast: ref("window") }));
    await roles.sync();
    drafts["main"] = JSON.stringify({ fast: ref("edited") });
    roles.split(policy({}));
    await roles.sync();
    expect(JSON.parse(drafts["main"] ?? "")).toEqual({ fast: ref("edited") });
  });

  it("remembers a write only once the draft took it", async () => {
    const { peer, drafts } = runtime({ main: JSON.stringify({ fast: ref("own") }) });
    const real = peer as unknown as {
      loadDraft: unknown;
      setContextSettings: (id: string, patch: never) => Promise<unknown>;
    };
    let fail = true;
    const flaky = {
      ...real,
      setContextSettings: (id: string, patch: never) =>
        fail ? Promise.reject(new Error("busy")) : real.setContextSettings(id, patch),
    };
    const roles = profileRoles(flaky as never, () => "main");
    roles.split(policy({ fast: ref("window") }));
    expect((await roles.sync()).ok).toBe(false);
    fail = false;
    expect((await roles.sync()).ok).toBe(true);
    roles.split(policy({}));
    await roles.sync();
    // The failed attempt must not have recorded the window's value as the profile's own.
    expect(JSON.parse(drafts["main"] ?? "")).toEqual({ fast: ref("own") });
  });
});
