import { describe, expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { lateRuntime } from "../testing/late-session.ts";
import { inMemoryExtensions } from "../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryTransfer } from "../../../../apps/sypi/src/runtime/profile-transfer.ts";
import { fixtureModels, inMemoryModels } from "../../../../apps/sypi/src/runtime/models-memory.ts";
import { adoptSession, CONNECTING_SESSION } from "../../../../apps/sypi/src/runtime/pending.ts";
import { createImageIntake } from "../../../../apps/sypi/src/features/images/intake.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { samplePng } from "../../../../apps/sypi/src/testing/fixture/png.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import type { RuntimePolicy } from "../../../../apps/sypi/src/runtime/connect.ts";

const POLICY: RuntimePolicy = {
  resumeJitterSeconds: 3,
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
  modelRoles: {},
  childParallel: 4,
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
  approvals: { unattendedMinutes: 60 },
  offline: false,
  ask: { enabled: true, timeoutSeconds: 0, unattendedMinutes: 10 },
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
};

describe("a session whose runtime attaches after the screen was drawn", () => {
  it("holds a message sent before the attach and delivers it to the runtime once attached", async () => {
    const t = lateRuntime("/w");
    const sending = t.switched.control.send("hello before attach");
    await Promise.resolve();
    expect(t.sent).toEqual([]);
    expect(t.switched.sessionId).toBeUndefined();
    await t.attach();
    expect(await sending).toEqual({ ok: true });
    expect(t.sent).toEqual(["hello before attach"]);
    expect(t.switched.sessionId).toBe("real-session");
    expect(t.switched.status.profile).toBe("Real profile");
    await t.switched.control.send("after");
    expect(t.sent).toEqual(["hello before attach", "after"]);
  });

  it("delivers a stop and the user's policy chosen before the attach", async () => {
    const t = lateRuntime("/w");
    const stopping = t.switched.control.stop();
    void t.switched.setPolicy(POLICY);
    await t.attach();
    await stopping;
    expect(t.stopped).toEqual(["stop"]);
    expect(t.policies).toEqual([POLICY]);
  });

  it("answers a message sent before a failed attach with the reason", async () => {
    const t = lateRuntime("/w");
    const sending = t.switched.control.send("hello");
    t.fail(new Error("the runtime did not start"));
    expect(await sending).toEqual({ ok: false, reason: "the runtime did not start" });
    expect(t.sent).toEqual([]);
  });

  it("holds a scan of the files to import made before the attach and answers it from the runtime", async () => {
    const t = lateRuntime("/w");
    const scanning = t.switched.admin.transfer.scanSources();
    Object.assign(t.real, { admin: { ...t.real.admin, transfer: inMemoryTransfer() } });
    await t.attach();
    expect(await scanning).toEqual({ ok: true, value: expect.any(Array) });
  });

  it("holds an extensions request made before the attach and answers it from the runtime", async () => {
    const t = lateRuntime("/w");
    const listing = t.switched.extensions.list();
    Object.assign(t.real, { extensions: inMemoryExtensions({}) });
    await t.attach();
    expect(await listing).toEqual({ ok: true, installed: [], offers: [], bundles: [] });
  });

  it("answers an extensions request with the reason when the attach fails", async () => {
    const t = lateRuntime("/w");
    const listing = t.switched.extensions.list();
    t.fail(new Error("the runtime did not start"));
    expect(await listing).toEqual({ ok: false, reason: "the runtime did not start" });
  });

  it("holds a sign-in and an effort change made before the attach and answers them from the runtime", async () => {
    const t = lateRuntime("/w");
    const catalogue = fixtureModels();
    const listed = await catalogue.models();
    const large = listed.ok
      ? listed.models.find((entry) => entry.model === "demo-large")
      : undefined;
    const runtime = inMemoryModels({ models: listed.ok ? listed.models : [], providers: [] });
    const providers = await catalogue.providers();
    const demo = providers.ok ? providers.providers[0] : undefined;
    expect(large).toBeDefined();
    expect(demo).toBeDefined();
    if (large === undefined || demo === undefined) return;
    const answered: string[] = [];
    const providing = t.switched.models.providers().then((answer) => {
      answered.push("providers");
      return answer;
    });
    const signing = t.switched.models.begin(demo, {
      accountId: "work",
      model: "demo-large",
      optionsJson: "",
    });
    const choosing = t.switched.models.select(large, { effort: "high" }, false);
    const effort = t.switched.models.controls();
    const using = t.switched.models.current();
    await Promise.resolve();
    await Promise.resolve();
    expect(answered).toEqual([]);
    Object.assign(t.real, { models: runtime });
    await t.attach();
    expect(await providing).toEqual({ ok: true, providers: [], storageWarning: undefined });
    expect(await signing).toEqual({
      ok: true,
      challenge: expect.objectContaining({ loginId: "login-1" }),
    });
    expect(await choosing).toEqual({ ok: true });
    expect(runtime.selected).toEqual([
      { entry: large, controls: { effort: "high" }, asDefault: false },
    ]);
    expect(await effort).toEqual({ effort: "high" });
    expect(await using).toBe("demo-large");
  });

  it("answers a sign-in made before a failed attach with the reason, not a refusal", async () => {
    const t = lateRuntime("/w");
    const providers = await fixtureModels().providers();
    const demo = providers.ok ? providers.providers[0] : undefined;
    expect(demo).toBeDefined();
    if (demo === undefined) return;
    const signing = t.switched.models.begin(demo, {
      accountId: "work",
      model: "demo-large",
      optionsJson: "",
    });
    const listing = t.switched.models.models();
    const effort = t.switched.models.controls();
    const using = t.switched.models.current();
    t.fail(new Error("the runtime did not start"));
    expect(await signing).toEqual({ ok: false, reason: "the runtime did not start" });
    expect(await listing).toEqual({ ok: false, reason: "the runtime did not start" });
    expect(await effort).toBeUndefined();
    expect(await using).toBeUndefined();
  });

  it("refuses model and account calls only once the attached runtime manages none", async () => {
    const t = lateRuntime("/w");
    const listing = t.switched.models.providers();
    await t.attach();
    expect(await listing).toEqual({
      ok: false,
      reason: "this runtime does not manage models and accounts",
    });
  });

  it("refuses to leave the runtime it has not reached yet", async () => {
    const t = lateRuntime("/w");
    const moved = await t.switched.control.changeDirectory?.("/elsewhere");
    expect(moved).toEqual({ ok: false, reason: "the runtime is still starting" });
  });

  it("moves the draft typed before the attach into the opened session, unless it was sent", async () => {
    const client = createClientStore({ schedule: () => () => undefined });
    client.switchSession(CONNECTING_SESSION);
    client.setDraft(CONNECTING_SESSION, "half a thought");
    adoptSession(client, "real-session", []);
    expect(client.get().activeSessionId).toBe("real-session");
    expect(client.get().ui["real-session"]?.draft).toBe("half a thought");

    const sent = createClientStore({ schedule: () => () => undefined });
    sent.switchSession(CONNECTING_SESSION);
    sent.setDraft(CONNECTING_SESSION, "");
    adoptSession(sent, "real-session", []);
    expect(sent.get().ui["real-session"]?.draft ?? "").toBe("");
  });

  it("hands images attached before the attach, even one still loading, to the opened session", async () => {
    const client = createClientStore({ schedule: () => () => undefined });
    client.switchSession(CONNECTING_SESSION);
    const intake = createImageIntake({
      config: createStore(testConfig({})),
      source: {
        read: () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ ok: true as const, bytes: samplePng(8, 8) })),
          ),
      },
    });
    await intake.attachBytes(CONNECTING_SESSION, "first.png", samplePng(8, 8));
    const loading = intake.paste(CONNECTING_SESSION, "/w", "/w/late.png");
    adoptSession(client, "real-session", [intake]);
    await loading;
    const names = (id: string) => (intake.drafts.get()[id] ?? []).map((image) => image.name);
    expect(names("real-session")).toEqual(["first.png", "late.png"]);
    expect(names(CONNECTING_SESSION)).toEqual([]);
  });
});
