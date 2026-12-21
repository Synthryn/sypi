import { expect, it } from "vitest";
import {
  encodeRpcResponse,
  encodeRpcNotification,
  parseRpcEnvelope,
} from "../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeQueue } from "../../../packages/client/src/remote-profile-peer/queue-wire.ts";
import { StaleProfileReply } from "../../../packages/client/src/remote-profile-peer/peer-state.ts";
import type { PrivateLocalConnection } from "../../../packages/client/src/local-connection.ts";

const view = (profileId: string, name: string, revision: string): ControlObject => ({
  profile: {
    profileId,
    warnings: [],
    sections: Object.fromEntries(
      [
        "appearance",
        "authReferences",
        "permissionRequests",
        "pluginConfiguration",
        "instructions",
        "skills",
      ].map((section) => [
        section,
        { values: section === "appearance" ? { theme: "light" } : {}, provenance: {} },
      ]),
    ),
  },
  editorState: {
    profileId,
    savedRevision: "saved:1",
    guard: { profileId, lifetime: "lifetime:1", baseRevision: "saved:1", revision },
    changedSections: [],
    nameChanged: name !== "Original",
    sidebar: { status: "ready", value: null, localOverridePresent: false, provenance: {} },
  },
  draftName: name,
  hasUnsavedChanges: name !== "Original",
  nextDestination: null,
  authReferencesSourceKind: "none",
  authReferencesFollowSourceId: null,
  appearanceSourceKind: "none",
  appearanceFollowSourceId: null,
  pluginConfigurationSourceKind: "none",
  pluginConfigurationFollowSourceId: null,
  instructionsSourceKind: "none",
  instructionsFollowSourceId: null,
});

function workspaceView(profileId: string, model: string): ControlObject {
  return {
    frame: `${JSON.stringify({ kind: "snapshot", version: { major: 1, minor: 0 }, identity: { runtimeId: "runtime", historyId: "history", sessionId: profileId }, cursor: "0", state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "unknown" }, recent: [] })}\n`,
    profile: { id: profileId, label: profileId },
    session: { id: profileId, homeProfileId: profileId },
    providerLabel: "Synthetic",
    profiles: ["layout", "other"].map((id) => ({ id, label: id, revision: "saved:1" })),
    transcript: [],
    nextDestination: { profileId, status: "configured", family: "responses", model },
  };
}

const savedEpoch = "12345678-1234-4234-8234-123456789abc";
const savedField = (profileId: string, sequence: number, revision = "saved:1"): ControlObject => ({
  producer: { epoch: savedEpoch, sequence },
  state: {
    profileId,
    status: "ready",
    basis: {
      savedRevision: revision,
      builtinRevision: "builtin",
      configuredRevision: null,
      revisions: [{ profileId, status: "available", revision }],
    },
    value: null,
    localOverridePresent: false,
    provenance: {},
    warnings: [],
  },
});

function savedReaderHarness() {
  const requests: {
    method: string;
    reply: (value: ControlObject) => void;
    fail: () => void;
    settled: Promise<void>;
  }[] = [];
  const entries = new Set<() => void>();
  let closed: (() => void) | undefined;
  let notify: ((frame: Uint8Array) => void) | undefined;
  const connection: PrivateLocalConnection = {
    sendFrame(frame) {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "request") throw new Error("request missing");
      let observed!: () => void;
      const settled = new Promise<void>((resolve) => {
        observed = resolve;
      });
      return new Promise((resolve, reject) => {
        requests.push({
          method: envelope.method,
          settled,
          reply: (value) => {
            resolve(encodeRpcResponse(envelope.id, { result: value }));
            observed();
          },
          fail: () => {
            reject(new Error("private transport detail"));
            observed();
          },
        });
        const listeners = Array.from(entries);
        for (const listener of listeners) listener();
      });
    },
    onFrame(listener) {
      notify = listener;
      return () => {
        notify = undefined;
      };
    },
    onClose(listener) {
      closed = listener;
      return () => {
        closed = undefined;
      };
    },
    async close() {
      closed?.();
    },
  };
  const peer = createRemoteProfilePeer(connection);
  function request(index: number) {
    const pending = requests[index];
    if (!pending) throw new Error(`request ${index} missing`);
    return pending;
  }
  function refresh(profileId = "layout", runtimeId = "runtime", signal?: AbortSignal) {
    const read = peer.refreshSavedSidebar?.bind(peer);
    if (!read) throw new Error("saved reader missing");
    return read({ runtimeId, profileId }, signal);
  }
  function entered(index: number): Promise<(typeof requests)[number]> {
    return new Promise((resolve, reject) => {
      const listener = (): void => {
        const current = requests[index];
        if (!current) return;
        entries.delete(listener);
        clearTimeout(timer);
        resolve(current);
      };
      const timer = setTimeout(() => {
        entries.delete(listener);
        reject(new Error(`saved reader request ${index} did not enter`));
      }, 5000);
      entries.add(listener);
      listener();
    });
  }
  return {
    peer,
    connection,
    requests,
    request,
    refresh,
    entered,
    savedNotice(sequence: number) {
      notify?.(
        encodeRpcNotification("runtime.profile.saved.changed", {
          producer: { epoch: savedEpoch, sequence },
        }),
      );
    },
  };
}

it("saved sidebar notification before save acknowledgment waits for the accepted save cut", async () => {
  const f = savedReaderHarness();
  const initial = f.peer.openWorkspace();
  f.request(0).reply({
    ...workspaceView("layout", "initial"),
    savedSidebar: savedField("layout", 1),
  });
  await initial;
  const open = f.peer.openProfileEditor("layout");
  f.request(1).reply(view("layout", "Original", "draft:1"));
  await open;
  const state = f.peer.getProfileEditorState("layout");
  const guard = state?.guard;
  if (!state || !guard) throw new Error("initial guarded editor missing");
  let consumerRead: Promise<void> | undefined;
  const unsubscribe = f.peer.subscribeSavedSidebarChanges?.(() => {
    consumerRead = f.refresh();
  });
  try {
    const save = f.peer.saveProfileEditor("layout", guard);
    f.savedNotice(2);
    expect(consumerRead).toBeDefined();
    expect(f.requests).toHaveLength(3);
    const savedEditor = view("layout", "Original", "draft:1")["editorState"];
    if (!savedEditor || typeof savedEditor !== "object" || !("profileId" in savedEditor))
      throw new Error("saved wire editor missing");
    f.request(2).reply({
      result: {
        status: "saved",
        editorState: { ...savedEditor, guard: null, savedRevision: "saved:2" },
      },
    });
    const saved = await save;
    expect(saved).toMatchObject({ result: { status: "saved", editorState: { guard: null } } });
    const acceptedRead = consumerRead;
    if (!acceptedRead) throw new Error("notice did not request a saved read");
    const readRequest = await f.entered(3);
    readRequest.reply({
      ...workspaceView("layout", "not-adopted"),
      savedSidebar: savedField("layout", 2, "saved:2"),
    });
    await acceptedRead;
    expect(f.peer.getSavedSidebar?.("layout")).toMatchObject({
      state: { basis: { savedRevision: "saved:2" } },
    });
    expect(f.peer.getProfileEditorState("layout")?.guard).toBeNull();
    expect(f.peer.getNextDestination("layout")).toBeNull();
    const obsolete = f.refresh();
    const selected = f.peer.selectProfile("other");
    f.request(5).reply({
      ...workspaceView("other", "current-owner"),
      savedSidebar: savedField("other", 2),
    });
    expect((await selected).nextDestination).toMatchObject({
      profileId: "other",
      model: "current-owner",
    });
    f.request(4).reply({
      ...workspaceView("layout", "obsolete"),
      savedSidebar: savedField("layout", 2, "obsolete:1"),
    });
    await expect(obsolete).rejects.toMatchObject({ status: "stale" });
    expect(f.peer.getSavedSidebar?.("layout")).toMatchObject({
      state: { basis: { savedRevision: "saved:2" } },
    });
    const current = f.refresh("other");
    const currentRequest = await f.entered(6);
    currentRequest.reply({
      ...workspaceView("other", "not-adopted"),
      savedSidebar: savedField("other", 2, "current:3"),
    });
    await current;
    expect(f.peer.getSavedSidebar?.("other")).toMatchObject({
      state: { profileId: "other", basis: { savedRevision: "current:3" } },
    });
  } finally {
    unsubscribe?.();
  }
});

it("saved sidebar background refresh preserves foreground workspace outcomes", async () => {
  const f = savedReaderHarness();
  const opened = f.peer.openWorkspace();
  const deferred = f.refresh();
  expect(f.requests).toHaveLength(1);
  f.request(0).reply({
    ...workspaceView("layout", "foreground"),
    savedSidebar: savedField("layout", 1),
  });
  const snapshot = await opened;
  expect(snapshot.runtime.profile.id).toBe("layout");
  expect(snapshot.nextDestination).toMatchObject({ profileId: "layout", model: "foreground" });
  f.request(1).reply({
    ...workspaceView("layout", "must-not-publish"),
    profiles: [],
    savedSidebar: savedField("layout", 1, "external:2"),
  });
  await deferred;
  expect(f.peer.listProfiles().map((profile) => profile.id)).toEqual(["layout", "other"]);
  expect(f.peer.getSavedSidebar?.("layout")).toMatchObject({
    state: { basis: { savedRevision: "external:2" } },
  });
  const editor = f.peer.openProfileEditor("layout");
  f.request(2).reply(view("layout", "Original", "draft:1"));
  await editor;
  const guard = f.peer.getProfileEditorState("layout")?.guard;
  const isolated = f.refresh();
  f.request(3).reply({
    ...workspaceView("layout", "not-destination"),
    profiles: [],
    savedSidebar: savedField("layout", 1),
  });
  await isolated;
  expect(f.peer.getNextDestination("layout")).toBeNull();
  expect(f.peer.getProfileEditorState("layout")?.guard).toEqual(guard);
  expect(f.peer.listProfiles().map((profile) => profile.id)).toEqual(["layout", "other"]);
  const background = f.refresh();
  const selected = f.peer.selectProfile("other");
  f.request(5).reply({
    ...workspaceView("other", "selected"),
    savedSidebar: savedField("other", 2),
  });
  expect((await selected).nextDestination).toMatchObject({ profileId: "other", model: "selected" });
  f.request(4).reply({
    ...workspaceView("layout", "obsolete"),
    savedSidebar: savedField("layout", 1),
  });
  await expect(background).rejects.toMatchObject({ status: "stale" });
  expect(f.peer.getProfileEditorState("layout")?.guard).toEqual(guard);
  expect(f.peer.getNextDestination("layout")).toBeNull();
  const deleted = f.peer.deleteProfile("layout");
  const afterDelete = f.refresh("other");
  expect(f.requests).toHaveLength(7);
  f.request(6).reply({
    deleted: true,
    snapshot: { ...workspaceView("other", "after-delete"), savedSidebar: savedField("other", 3) },
  });
  const deletedSnapshot = await deleted;
  expect(deletedSnapshot.runtime.profile.id).toBe("other");
  expect(deletedSnapshot.nextDestination).toMatchObject({
    model: "after-delete",
    profileId: "other",
  });
  expect(f.peer.getProfileEditorState("layout")).toBeUndefined();
  f.request(7).reply({
    ...workspaceView("other", "not-adopted"),
    savedSidebar: savedField("other", 3, "after-delete:4"),
  });
  await afterDelete;
  expect(f.peer.getSavedSidebar?.("other")).toMatchObject({
    state: { basis: { savedRevision: "after-delete:4" } },
  });
});

it("late saved-only replies preserve newer foreground and saved state", async () => {
  const f = savedReaderHarness();
  const old = f.refresh();
  const fresh = f.peer.openWorkspace();
  f.request(1).reply({
    ...workspaceView("layout", "current"),
    savedSidebar: savedField("layout", 2, "new:2"),
  });
  expect((await fresh).runtime.profile.id).toBe("layout");
  const saved = f.peer.getSavedSidebar?.("layout");
  f.request(0).fail();
  await expect(old).rejects.toMatchObject({ status: "stale" });
  expect(f.peer.getSavedSidebar?.("layout")).toBe(saved);
  const sameSequence = f.refresh();
  f.request(2).reply({
    ...workspaceView("layout", "not-destination"),
    savedSidebar: savedField("layout", 2, "external:3"),
  });
  await sameSequence;
  expect(f.peer.getSavedSidebar?.("layout")).toMatchObject({
    state: { basis: { savedRevision: "external:3" } },
  });
});

it("saved sidebar refresh validates owner and producer cuts", async () => {
  const f = savedReaderHarness();
  const wrongOwner = f.refresh("other");
  f.request(0).reply({ ...workspaceView("layout", "wrong"), savedSidebar: savedField("other", 1) });
  await expect(wrongOwner).rejects.toMatchObject({ status: "stale" });
  expect(f.peer.getSavedSidebar?.("other")).toBeUndefined();
  const wrongRuntime = f.refresh("layout", "replacement-runtime");
  f.request(1).reply({
    ...workspaceView("layout", "wrong-runtime"),
    savedSidebar: savedField("layout", 1),
  });
  await expect(wrongRuntime).rejects.toMatchObject({ status: "stale" });
  const accepted = f.refresh();
  f.request(2).reply({
    ...workspaceView("layout", "valid"),
    savedSidebar: savedField("layout", 1),
  });
  await accepted;
  // A workspace reply carries only saved state, which an editor open never changes.
  const beforeEditor = f.refresh();
  const editor = f.peer.openProfileEditor("layout");
  f.request(4).reply(view("layout", "Original", "draft:editor"));
  await editor;
  const guard = f.peer.getProfileEditorState("layout")?.guard;
  f.request(3).reply({
    ...workspaceView("layout", "before-editor"),
    savedSidebar: savedField("layout", 1, "before-editor:2"),
  });
  await beforeEditor;
  expect(f.peer.getSavedSidebar?.("layout")?.state).toMatchObject({
    status: "ready",
    basis: { savedRevision: "before-editor:2" },
  });
  expect(f.peer.getProfileEditorState("layout")?.guard).toEqual(guard);
  const invalidProducer = f.refresh();
  f.request(5).reply({
    ...workspaceView("layout", "invalid"),
    savedSidebar: {
      ...savedField("layout", 1),
      producer: { epoch: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", sequence: 1 },
    },
  });
  await invalidProducer;
  expect(f.peer.getSavedSidebar?.("layout")).toBeUndefined();
  const recovered = f.refresh();
  f.request(6).reply({
    ...workspaceView("layout", "valid"),
    savedSidebar: savedField("layout", 1, "recovered:2"),
  });
  await recovered;
  expect(f.peer.getSavedSidebar?.("layout")?.state.status).toBe("ready");
});

const exported: ControlObject = {
  status: "exported",
  document: {
    format: "sypi-core-profile",
    version: 1,
    appearance: { theme: "light" },
    instructions: { text: "" },
    skills: {},
  },
  warnings: [],
  omittedPrivateFields: [],
};
const orderRead = (revision: string): ControlObject => ({
  ...view("layout", "Original", revision),
  executionOrder: { order: [], conflicts: [] },
});

it("an export preview and an editor open on one profile both settle when their replies cross", async () => {
  const f = savedReaderHarness();
  const editor = f.peer.openProfileEditor("layout");
  const preview = f.peer.exportProfile("layout");
  f.request(1).reply(exported);
  f.request(0).reply(view("layout", "Original", "draft:editor"));
  await expect(preview).resolves.toMatchObject({ document: { format: "sypi-core-profile" } });
  await editor;
  expect(f.peer.getProfileEditorState("layout")?.guard).toBeDefined();
});

it.each([
  [
    "plugin settings",
    (f: ReturnType<typeof savedReaderHarness>) => f.peer.getPluginSettings?.("layout"),
    { ...view("layout", "Original", "draft:settings"), settings: [] },
    [],
  ],
  [
    "instruction preview",
    (f: ReturnType<typeof savedReaderHarness>) => f.peer.previewInstructions?.("layout"),
    { status: "unavailable" },
    { status: "unavailable" },
  ],
  [
    "tool preview",
    (f: ReturnType<typeof savedReaderHarness>) => f.peer.previewTools?.("layout"),
    { status: "unavailable" },
    { status: "unavailable" },
  ],
  [
    "grant list",
    (f: ReturnType<typeof savedReaderHarness>) => f.peer.listProfileGrants?.("layout"),
    { profileId: "layout", incarnation: "i1", epoch: 0, grants: [], legacySources: [] },
    { profileId: "layout", incarnation: "i1", epoch: 0, grants: [], legacySources: [] },
  ],
] as const)(
  "two %s reads on one profile both settle when answered out of order",
  async (_, read, reply, settled) => {
    const f = savedReaderHarness();
    const first = read(f);
    const second = read(f);
    expect(f.requests).toHaveLength(2);
    f.request(1).reply(reply);
    f.request(0).reply(reply);
    await expect(first).resolves.toEqual(settled);
    await expect(second).resolves.toEqual(settled);
  },
);

it.each([
  ["answers before", [1, 0]],
  ["answers after", [0, 1]],
] as const)(
  "a plugin order read that %s a discard in flight does not supersede the discard",
  async (_, order) => {
    const f = savedReaderHarness();
    const discarded = f.peer.discardDraft?.("layout");
    const read = Promise.allSettled([f.peer.getPluginExecutionOrder?.("layout")]);
    const replies = [
      { ...view("layout", "Original", "saved:1"), discarded: true },
      orderRead("draft:read"),
    ];
    for (const index of order) f.request(index).reply(replies[index] ?? {});
    await expect(discarded).resolves.toBe(true);
    await read;
  },
);

it("a discard issued while a plugin order read is in flight makes that read stale", async () => {
  const f = savedReaderHarness();
  const read = f.peer.getPluginExecutionOrder?.("layout");
  const discarded = f.peer.discardDraft?.("layout");
  // The read settles before the discard is answered: only the discard's issue can make it stale.
  f.request(0).reply(orderRead("draft:read"));
  await expect(read).rejects.toBeInstanceOf(StaleProfileReply);
  f.request(1).reply({ ...view("layout", "Original", "saved:1"), discarded: true });
  await expect(discarded).resolves.toBe(true);
});

// An open returns the existing draft or creates one equal to the saved profile (drafts.ts openDraft),
// so it changes nothing an export or another open describes.
it("an editor open issued while an export is in flight leaves that export standing", async () => {
  const f = savedReaderHarness();
  const preview = f.peer.exportProfile("layout");
  const editor = f.peer.openProfileEditor("layout");
  f.request(0).reply(exported);
  f.request(1).reply(view("layout", "Original", "draft:editor"));
  await expect(preview).resolves.toEqual({
    document: exported["document"],
    warnings: [],
    omittedPrivateFields: [],
  });
  await expect(editor).resolves.toMatchObject({ result: { status: "opened" } });
  expect(f.peer.getProfileEditorState("layout")?.guard).toEqual({
    profileId: "layout",
    lifetime: "lifetime:1",
    baseRevision: "saved:1",
    revision: "draft:editor",
  });
});

const summaries = [{ id: "layout", label: "layout", revision: "saved:1" }];
const copied: ControlObject = {
  profiles: [...summaries, { id: "copy", label: "Copy", revision: "saved:1" }],
  result: {
    status: "copied",
    profile: { id: "copy", displayName: "Copy", revision: "saved:1", sections: {} },
  },
};

// The opens issued before the copy are stale (a copy is a write); the one issued after is not, and it
// no longer supersedes the copy.
it("a copy settles beside an open issued after it, answered in issue order", async () => {
  const f = savedReaderHarness();
  const opens = [f.peer.loadDraft("layout"), f.peer.loadDraft("layout")];
  const copy = f.peer.saveDraftAsCopy?.("layout", "Copy");
  const after = f.peer.loadDraft("layout");
  f.request(0).reply(view("layout", "Original", "draft:1"));
  f.request(1).reply(view("layout", "Original", "draft:1"));
  f.request(2).reply(copied);
  f.request(3).reply(view("layout", "Original", "draft:1"));
  await expect(copy).resolves.toEqual({
    status: "copied",
    profile: { id: "copy", displayName: "Copy", revision: "saved:1", sections: {} },
  });
  await expect(after).resolves.toMatchObject({ profileId: "layout" });
  for (const open of opens) await expect(open).rejects.toBeInstanceOf(StaleProfileReply);
});

it("two draft opens on one profile both settle when answered out of order", async () => {
  const f = savedReaderHarness();
  const first = f.peer.loadDraft("layout");
  const second = f.peer.loadDraft("layout");
  f.request(1).reply(view("layout", "Original", "draft:1"));
  f.request(0).reply(view("layout", "Original", "draft:1"));
  await expect(first).resolves.toMatchObject({ profileId: "layout" });
  await expect(second).resolves.toMatchObject({ profileId: "layout" });
});

it("a discard issued while a copy and an open are in flight makes both stale", async () => {
  const f = savedReaderHarness();
  const open = f.peer.loadDraft("layout");
  const copy = f.peer.saveDraftAsCopy?.("layout", "Copy");
  const discarded = f.peer.discardDraft?.("layout");
  f.request(0).reply(view("layout", "Original", "draft:1"));
  f.request(1).reply(copied);
  await expect(open).rejects.toBeInstanceOf(StaleProfileReply);
  await expect(copy).rejects.toBeInstanceOf(StaleProfileReply);
  f.request(2).reply({ ...view("layout", "Original", "saved:1"), discarded: true });
  await expect(discarded).resolves.toBe(true);
});

const savedReply: ControlObject = {
  ...view("layout", "Original", "saved:2"),
  profiles: summaries,
  result: {
    status: "saved",
    profile: { id: "layout", displayName: "Original", revision: "saved:2", sections: {} },
  },
};

// The save's issue alone makes the open stale: it settles before the save is answered.
it("a save issued while an open is in flight makes the open stale before the save answers", async () => {
  const f = savedReaderHarness();
  const open = f.peer.loadDraft("layout");
  const saved = f.peer.saveDraft?.("layout");
  f.request(0).reply(view("layout", "Original", "draft:1"));
  await expect(open).rejects.toBeInstanceOf(StaleProfileReply);
  f.request(1).reply(savedReply);
  await expect(saved).resolves.toMatchObject({ status: "saved" });
});

it("an open answered after a save that was issued later stays stale", async () => {
  const f = savedReaderHarness();
  const open = f.peer.loadDraft("layout");
  const saved = f.peer.saveDraft?.("layout");
  f.request(1).reply(savedReply);
  await expect(saved).resolves.toMatchObject({ status: "saved" });
  f.request(0).reply(view("layout", "Original", "draft:1"));
  await expect(open).rejects.toBeInstanceOf(StaleProfileReply);
  expect(f.peer.getProfileEditorState("layout")?.guard).toMatchObject({ revision: "saved:2" });
});

it("two plugin order reads on one profile both settle when answered out of order", async () => {
  const f = savedReaderHarness();
  const first = f.peer.getPluginExecutionOrder?.("layout");
  const second = f.peer.getPluginExecutionOrder?.("layout");
  f.request(1).reply(orderRead("draft:second"));
  f.request(0).reply(orderRead("draft:first"));
  await expect(first).resolves.toEqual({ order: [], conflicts: [] });
  await expect(second).resolves.toEqual({ order: [], conflicts: [] });
});

it("saved sidebar refresh retires pending demand on close", async () => {
  const f = savedReaderHarness();
  const foreground = f.peer.openWorkspace();
  const deferred = f.refresh();
  const outcome = Promise.allSettled([foreground, deferred]);
  await f.connection.close();
  f.request(0).reply({
    ...workspaceView("layout", "closed"),
    savedSidebar: savedField("layout", 1),
  });
  expect((await outcome).map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(f.requests).toHaveLength(1);
  expect(f.peer.getSavedSidebar?.("layout")).toBeUndefined();
  await expect(f.refresh()).rejects.toMatchObject({ status: "stale" });
  expect(f.requests).toHaveLength(1);
});

it("saved sidebar demand reconciles the latest owner after foreground settlement", async () => {
  const f = savedReaderHarness();
  const selected = f.peer.selectProfile("other");
  const obsolete = f.refresh("layout");
  const obsoleteOutcome = Promise.allSettled([obsolete]);
  const latest = f.refresh("other");
  const coalesced = f.refresh("other");
  expect(f.requests).toHaveLength(1);
  f.request(0).reply({
    ...workspaceView("other", "selected"),
    savedSidebar: savedField("other", 1),
  });
  expect((await selected).runtime.profile.id).toBe("other");
  expect((await obsoleteOutcome)[0]?.status).toBe("rejected");
  expect(f.requests).toHaveLength(2);
  f.request(1).reply({
    ...workspaceView("other", "read-only"),
    savedSidebar: savedField("other", 1, "external:2"),
  });
  await latest;
  await coalesced;
  expect(f.peer.getSavedSidebar?.("layout")).toBeUndefined();
  expect(f.peer.getSavedSidebar?.("other")).toMatchObject({
    state: { profileId: "other", basis: { savedRevision: "external:2" } },
  });
  expect(f.peer.listProfiles().map((profile) => profile.id)).toEqual(["layout", "other"]);
});

it("saved sidebar refresh cancellation withdraws only its owning demand", async () => {
  const f = savedReaderHarness();
  const alreadyWithdrawn = new AbortController();
  alreadyWithdrawn.abort();
  await expect(f.refresh("layout", "runtime", alreadyWithdrawn.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(f.requests).toHaveLength(0);
  const foreground = f.peer.openWorkspace();
  const first = new AbortController();
  const second = new AbortController();
  const withdrawn = f.refresh("layout", "runtime", first.signal);
  const live = f.refresh("layout", "runtime", second.signal);
  first.abort();
  await expect(withdrawn).rejects.toMatchObject({ name: "AbortError" });
  f.request(0).reply({
    ...workspaceView("layout", "foreground"),
    savedSidebar: savedField("layout", 1),
  });
  expect((await foreground).nextDestination).toMatchObject({ model: "foreground" });
  expect(f.requests).toHaveLength(2);
  f.request(1).reply({
    ...workspaceView("layout", "not-adopted"),
    savedSidebar: savedField("layout", 1, "shared:2"),
  });
  await live;
  second.abort();
  const shared = f.peer.getSavedSidebar?.("layout");
  expect(shared).toMatchObject({ state: { basis: { savedRevision: "shared:2" } } });

  const heldForeground = f.peer.openWorkspace();
  const sole = new AbortController();
  const queued = f.refresh("layout", "runtime", sole.signal);
  sole.abort();
  await expect(queued).rejects.toMatchObject({ name: "AbortError" });
  f.request(2).reply({
    ...workspaceView("layout", "still-permitted"),
    savedSidebar: savedField("layout", 1, "foreground:3"),
  });
  expect((await heldForeground).runtime.profile.id).toBe("layout");
  expect(f.requests).toHaveLength(3);
  const previous = f.peer.getSavedSidebar?.("layout");

  const inflightOwner = new AbortController();
  const inflight = f.refresh("layout", "runtime", inflightOwner.signal);
  inflightOwner.abort();
  await expect(inflight).rejects.toMatchObject({ name: "AbortError" });
  const replacement = f.refresh();
  expect(f.requests).toHaveLength(4);
  f.request(3).reply({
    ...workspaceView("layout", "withdrawn"),
    savedSidebar: savedField("layout", 1, "must-not-publish"),
  });
  await f.request(3).settled;
  expect(f.peer.getSavedSidebar?.("layout")).toBe(previous);
  const replacementRequest = await f.entered(4);
  replacementRequest.reply({
    ...workspaceView("layout", "fresh"),
    savedSidebar: savedField("layout", 1, "replacement:4"),
  });
  await replacement;
  const replacementCut = f.peer.getSavedSidebar?.("layout");
  expect(replacementCut).toMatchObject({ state: { basis: { savedRevision: "replacement:4" } } });
  const failureOwner = new AbortController();
  const failure = f.refresh("layout", "runtime", failureOwner.signal);
  const failureRequest = await f.entered(5);
  failureOwner.abort();
  await expect(failure).rejects.toMatchObject({ name: "AbortError" });
  failureRequest.fail();
  await failureRequest.settled;
  expect(f.peer.getSavedSidebar?.("layout")).toBe(replacementCut);
  const current = f.refresh();
  const currentRequest = await f.entered(6);
  currentRequest.reply({
    ...workspaceView("layout", "current"),
    savedSidebar: savedField("layout", 1, "current:4"),
  });
  await current;
  expect(f.peer.getSavedSidebar?.("layout")).toMatchObject({
    state: { basis: { savedRevision: "current:4" } },
  });
  const sharedAbort = new AbortController();
  const sharedRemain = new AbortController();
  const activeWithdrawn = f.refresh("layout", "runtime", sharedAbort.signal);
  const activeLive = f.refresh("layout", "runtime", sharedRemain.signal);
  expect(f.requests).toHaveLength(8);
  sharedAbort.abort();
  await expect(activeWithdrawn).rejects.toMatchObject({ name: "AbortError" });
  f.request(7).reply({
    ...workspaceView("layout", "shared-live"),
    savedSidebar: savedField("layout", 1, "shared:5"),
  });
  await activeLive;
  expect(f.requests).toHaveLength(8);
  expect(f.peer.getSavedSidebar?.("layout")).toMatchObject({
    state: { basis: { savedRevision: "shared:5" } },
  });
});

it("saved sidebar replies cannot cross newer saves selections disconnects or editor guards", async () => {
  const pending: ((value: ControlObject) => void)[] = [];
  let notify: ((frame: Uint8Array) => void) | undefined;
  let terminalClose: (() => void) | undefined;
  const connection: PrivateLocalConnection = {
    sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("request missing");
      return new Promise((resolve) =>
        pending.push((value) => resolve(encodeRpcResponse(request.id, { result: value }))),
      );
    },
    onFrame(listener) {
      notify = listener;
      return () => {
        notify = undefined;
      };
    },
    onClose(listener) {
      terminalClose = listener;
      return () => {};
    },
    async close() {
      terminalClose?.();
    },
  };
  const peer = createRemoteProfilePeer(connection);
  const settle = (index: number, value: ControlObject) => {
    const resolve = pending[index];
    if (!resolve) throw new Error("pending request missing");
    resolve(value);
  };
  const initial = peer.openWorkspace();
  settle(0, { ...workspaceView("layout", "initial"), savedSidebar: savedField("layout", 1) });
  await initial;
  const editor = peer.openProfileEditor("layout");
  const read = peer.openWorkspace();
  settle(2, { ...workspaceView("layout", "same"), savedSidebar: savedField("layout", 1) });
  await read;
  settle(1, view("layout", "Original", "draft:1"));
  await editor;
  const guard = peer.getProfileEditorState("layout")?.guard;
  if (!guard) throw new Error("guard missing");
  const old = peer.openWorkspace();
  const save = peer.saveProfileEditor("layout", guard);
  settle(4, {
    ...view("layout", "Original", "draft:2"),
    result: {
      status: "saved",
      editorState: {
        ...(view("layout", "Original", "draft:2")["editorState"] as ControlObject),
        guard: null,
      },
    },
  });
  await save;
  settle(3, { ...workspaceView("layout", "old"), savedSidebar: savedField("layout", 1) });
  await expect(old).rejects.toMatchObject({ status: "stale" });
  expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  const first = peer.openWorkspace();
  const selected = peer.selectProfile("other");
  settle(6, { ...workspaceView("other", "other"), savedSidebar: savedField("other", 2) });
  expect((await selected).runtime.profile.id).toBe("other");
  settle(5, { ...workspaceView("layout", "old"), savedSidebar: savedField("layout", 2) });
  await expect(first).rejects.toMatchObject({ status: "stale" });
  const calls: string[] = [];
  peer.subscribeSavedSidebarChanges?.(() => {
    throw new Error("listener failure");
  });
  peer.subscribeSavedSidebarChanges?.(() => {
    calls.push("later");
  });
  notify?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: savedEpoch, sequence: 3 },
    }),
  );
  expect(calls).toEqual(["later"]);
  expect(peer.getSavedSidebar?.("other")).toBeUndefined();
  const late = peer.openWorkspace();
  const oldNotice = notify;
  await connection.close();
  oldNotice?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: savedEpoch, sequence: 99 },
    }),
  );
  settle(7, { ...workspaceView("other", "late"), savedSidebar: savedField("other", 3) });
  await expect(late).rejects.toMatchObject({ status: "stale" });
  expect(peer.getSavedSidebar?.("other")).toBeUndefined();
  const newEpoch = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const replacement = createRemoteProfilePeer({
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request missing");
      return encodeRpcResponse(call.id, {
        result: {
          ...workspaceView("layout", "new connection"),
          savedSidebar: { ...savedField("layout", 0), producer: { epoch: newEpoch, sequence: 0 } },
        },
      });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  await replacement.openWorkspace();
  oldNotice?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: savedEpoch, sequence: 100 },
    }),
  );
  expect(replacement.getSavedSidebar?.("layout")).toMatchObject({
    producer: { epoch: newEpoch, sequence: 0 },
  });
});

it("saved sidebar producer compatibility does not invent absent layout or expose errors", async () => {
  let current = workspaceView("layout", "model");
  let returnError = false;
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request missing");
      return returnError
        ? encodeRpcResponse(call.id, { error: { code: -32010, message: "/private/secret" } })
        : encodeRpcResponse(call.id, { result: current });
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  expect((await peer.openWorkspace()).savedSidebar).toEqual({
    status: "unavailable",
    reason: "producer-unavailable",
  });
  current = { ...current, savedSidebar: savedField("layout", 0) };
  expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
    state: { status: "ready", value: null },
  });
  const validProvenance = Object.fromEntries(
    ["/sidebar", "/sidebar/version", "/sidebar/modules"].map((pointer) => [
      pointer,
      { kind: "saved", profileId: "layout", revision: "saved:1", state: "value" },
    ]),
  );
  current = {
    ...current,
    savedSidebar: {
      ...savedField("layout", 0),
      state: {
        ...(savedField("layout", 0)["state"] as ControlObject),
        value: { version: 1, modules: [] },
        localOverridePresent: true,
        provenance: validProvenance,
      },
    },
  };
  expect((await peer.openWorkspace()).savedSidebar).toMatchObject({
    state: { status: "ready", value: { version: 1, modules: [] }, localOverridePresent: true },
  });
  const malformed = [
    savedField("other", 0),
    { ...savedField("layout", 0), secret: "/private/secret" },
    {
      ...savedField("layout", 0),
      state: {
        ...(savedField("layout", 0)["state"] as ControlObject),
        provenance: {
          "/sidebar": { kind: "draft", profileId: "layout", revision: "draft", state: "value" },
        },
      },
    },
  ];
  for (const field of malformed) {
    current = { ...current, savedSidebar: field };
    const result = await peer.openWorkspace();
    expect(result.savedSidebar).toEqual({
      status: "unavailable",
      reason: "invalid-producer-response",
    });
    expect(JSON.stringify(result.savedSidebar)).not.toContain("secret");
    expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  }
  returnError = true;
  await expect(peer.openWorkspace()).rejects.toThrow("private runtime workspace unavailable");
});

it("saved sidebar explicit same sequence refresh and connection epoch transitions remain truthful", async () => {
  let notify: ((frame: Uint8Array) => void) | undefined;
  const pending: ((value: ControlObject) => void)[] = [];
  const peer = createRemoteProfilePeer({
    sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request missing");
      return new Promise((resolve) =>
        pending.push((value) => resolve(encodeRpcResponse(call.id, { result: value }))),
      );
    },
    onFrame(listener) {
      notify = listener;
      return () => {};
    },
    close: async () => {},
  });
  const settle = (index: number, sequence: number, revision: string, epoch = savedEpoch) => {
    const resolve = pending[index];
    if (!resolve) throw new Error("request missing");
    resolve({
      ...workspaceView("layout", "model"),
      savedSidebar: { ...savedField("layout", sequence, revision), producer: { epoch, sequence } },
    });
  };
  let changed = 0;
  peer.subscribeSavedSidebarChanges?.(() => {
    changed++;
  });
  const initial = peer.openWorkspace();
  notify?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", sequence: 99 },
    }),
  );
  notify?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: savedEpoch, sequence: 2 },
    }),
  );
  settle(0, 1, "old");
  expect((await initial).savedSidebar).toMatchObject({ status: "unavailable" });
  expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  const fresh = peer.openWorkspace();
  settle(1, 2, "fresh");
  await fresh;
  const external = peer.openWorkspace();
  settle(2, 2, "external-file-revision");
  await external;
  expect(peer.getSavedSidebar?.("layout")).toMatchObject({
    state: { basis: { savedRevision: "external-file-revision" } },
  });
  const beforeIgnored = changed;
  for (const sequence of [0, 1, 2])
    notify?.(
      encodeRpcNotification("runtime.profile.saved.changed", {
        producer: { epoch: savedEpoch, sequence },
      }),
    );
  const wrong = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  notify?.(
    encodeRpcNotification("runtime.profile.saved.changed", {
      producer: { epoch: wrong, sequence: 99 },
    }),
  );
  expect(changed).toBe(beforeIgnored);
  const mismatch = peer.openWorkspace();
  settle(3, 3, "wrong", wrong);
  expect((await mismatch).savedSidebar).toEqual({
    status: "unavailable",
    reason: "invalid-producer-response",
  });
  expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  const older = peer.openWorkspace();
  const latest = peer.openWorkspace();
  settle(5, 2, "latest");
  await latest;
  settle(4, 2, "older");
  await expect(older).rejects.toMatchObject({ status: "stale" });
  expect(peer.getSavedSidebar?.("layout")).toMatchObject({
    state: { basis: { savedRevision: "latest" } },
  });
});

it("saved sidebar stale failures preserve newer cache while current failures invalidate", async () => {
  // Unique markers: a checkout under /private/tmp must not satisfy or break the leak checks.
  const secret = "sypi-transport-secret-7f3a";
  const transportSecret = new Error(`/private/${secret}-message`, {
    cause: new Error(`/private/${secret}-nested-cause`),
  });
  transportSecret.name = `/private/${secret}-name`;
  transportSecret.stack = `/private/${secret}-stack`;
  const pending: {
    reply: (value: ControlObject) => void;
    rpcError: () => void;
    reject: (reason?: unknown) => void;
  }[] = [];
  const peer = createRemoteProfilePeer({
    sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request missing");
      return new Promise((resolve, reject) =>
        pending.push({
          reply: (value) => resolve(encodeRpcResponse(call.id, { result: value })),
          rpcError: () =>
            resolve(
              encodeRpcResponse(call.id, {
                error: { code: -32010, message: "/private/failed-read" },
              }),
            ),
          reject: (reason = transportSecret) => reject(reason),
        }),
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  let index = 0;
  for (const failure of ["rpcError", "reject"] as const) {
    const old = peer.openWorkspace();
    const oldOutcome = old.then(
      () => ({ status: "fulfilled" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const latest = peer.openWorkspace();
    const oldRequest = pending[index++];
    const newRequest = pending[index++];
    if (!oldRequest || !newRequest) throw new Error("held requests missing");
    newRequest.reply({
      ...workspaceView("layout", "newer"),
      savedSidebar: savedField("layout", 3, `accepted:${failure}`),
    });
    await latest;
    const accepted = peer.getSavedSidebar?.("layout");
    oldRequest[failure]();
    expect(await oldOutcome).toMatchObject({ status: "rejected", error: { status: "stale" } });
    expect(peer.getSavedSidebar?.("layout")).toBe(accepted);
    expect(accepted).toMatchObject({
      state: { status: "ready", basis: { savedRevision: `accepted:${failure}` } },
    });
    const current = peer.openWorkspace();
    const currentOutcome = current.then(
      () => ({ status: "fulfilled" as const }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const currentRequest = pending[index++];
    if (!currentRequest) throw new Error("current request missing");
    currentRequest[failure]();
    const settled = await currentOutcome;
    expect(settled).toMatchObject({
      status: "rejected",
      error: { message: "private runtime workspace unavailable" },
    });
    if (settled.status !== "rejected" || !(settled.error instanceof Error))
      throw new Error("current workspace rejection missing");
    expect(Object.hasOwn(settled.error, "cause")).toBe(false);
    expect(settled.error).not.toBe(transportSecret);
    expect(settled.error.message).not.toContain(secret);
    expect(settled.error.name).not.toContain(secret);
    expect(settled.error.stack ?? "").not.toContain(secret);
    expect(peer.getSavedSidebar?.("layout")).toBeUndefined();
  }
  const nonErrorRead = peer.openWorkspace();
  const nonErrorOutcome = nonErrorRead.then(
    () => ({ status: "fulfilled" as const }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
  const nonErrorRequest = pending[index];
  if (!nonErrorRequest) throw new Error("non-error rejection request missing");
  nonErrorRequest.reject(`/private/${secret}-non-error-rejection`);
  const nonErrorSettled = await nonErrorOutcome;
  expect(nonErrorSettled).toMatchObject({
    status: "rejected",
    error: {
      message: "private runtime workspace unavailable",
    },
  });
  if (nonErrorSettled.status !== "rejected" || !(nonErrorSettled.error instanceof Error))
    throw new Error("non-error workspace rejection missing");
  expect(Object.hasOwn(nonErrorSettled.error, "cause")).toBe(false);
  expect(nonErrorSettled.error.name).not.toContain(secret);
  expect(nonErrorSettled.error.stack ?? "").not.toContain(secret);
  const synchronous = createRemoteProfilePeer({
    sendFrame() {
      throw transportSecret;
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  const synchronousOutcome = await synchronous.openWorkspace().then(
    () => ({ status: "fulfilled" as const }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
  expect(synchronousOutcome).toMatchObject({
    status: "rejected",
    error: { message: "private runtime workspace unavailable" },
  });
  if (synchronousOutcome.status !== "rejected" || !(synchronousOutcome.error instanceof Error))
    throw new Error("synchronous workspace rejection missing");
  expect(synchronousOutcome.error).not.toBe(transportSecret);
  expect(Object.hasOwn(synchronousOutcome.error, "cause")).toBe(false);
  if (!synchronous.getAdmissionMetadata) throw new Error("metadata reader missing");
  await expect(synchronous.getAdmissionMetadata("submission")).rejects.toBe(transportSecret);
});

it("sidebar late read cannot overwrite newer accepted profile cache", async () => {
  const pending: ((value: ControlObject) => void)[] = [];
  const settle = (index: number, value: ControlObject): void => {
    const reply = pending[index];
    if (!reply) throw new Error(`expected issued request ${index}`);
    reply(value);
  };
  let disconnected: (() => void) | undefined;
  const connection: PrivateLocalConnection = {
    sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("expected request");
      return new Promise((resolve) =>
        pending.push((value) => resolve(encodeRpcResponse(request.id, { result: value }))),
      );
    },
    onFrame: () => () => {},
    onDisconnect(listener) {
      disconnected = listener;
      return () => {};
    },
    close: async () => {
      disconnected?.();
    },
  };
  const peer = createRemoteProfilePeer(connection);
  const lateRead = peer.openProfileEditor("layout");
  const rename = peer.updateDraftName("layout", "Newer");
  settle(1, { ...view("layout", "Newer", "draft:2"), result: { status: "updated" } });
  expect(await rename).toEqual({ status: "updated" });
  settle(0, view("layout", "Original", "draft:1"));
  expect(await lateRead).toEqual({ status: "stale" });
  expect(peer.getDraftName("layout")).toBe("Newer");
  expect(peer.getProfileEditorState("layout")?.guard?.revision).toBe("draft:2");
  const first = peer.openProfileEditor("layout");
  const other = peer.openProfileEditor("other");
  settle(3, view("other", "Other", "other:1"));
  settle(2, view("layout", "Newer", "draft:2"));
  expect(await other).toMatchObject({ result: { status: "opened" } });
  expect(await first).toMatchObject({ result: { status: "opened" } });
  const lateWorkspace = peer.openWorkspace();
  const lateWorkspaceRejected = lateWorkspace.catch((error: unknown) => error);
  const destinationEdit = peer.updateDraftName("layout", "Newest");
  const currentDestination = {
    profileId: "layout",
    status: "configured",
    family: "responses",
    model: "new-model",
  };
  settle(5, {
    ...view("layout", "Newest", "draft:3"),
    nextDestination: currentDestination,
    result: { status: "updated" },
  });
  await destinationEdit;
  settle(4, workspaceView("layout", "old-model"));
  expect(await lateWorkspaceRejected).toMatchObject({ status: "stale" });
  expect(peer.getNextDestination("layout")).toEqual(currentDestination);
  const currentWorkspace = peer.openWorkspace();
  settle(6, workspaceView("layout", "new-model"));
  expect((await currentWorkspace).runtime.profile.id).toBe("layout");
  const olderSelection = peer.selectProfile("layout");
  const olderSelectionRejected = olderSelection.catch((error: unknown) => error);
  const newerSelection = peer.selectProfile("other");
  settle(8, workspaceView("other", "other-model"));
  expect((await newerSelection).runtime.profile.id).toBe("other");
  if (!peer.getAdmissionMetadata) throw new Error("admission readback unavailable");
  const selectedReadback = peer.getAdmissionMetadata("submission");
  settle(7, workspaceView("layout", "old-model"));
  expect(await olderSelectionRejected).toMatchObject({ status: "stale" });
  settle(9, {
    status: "available",
    timing: "current-record",
    submissionId: "submission",
    admissionSequence: "1",
    completion: "completed",
    profileId: "other",
  });
  expect(await selectedReadback).toMatchObject({ profileId: "other" });
  expect(peer.getNextDestination("layout")).toEqual(currentDestination);
  expect(peer.getNextDestination("other")).toMatchObject({ model: "other-model" });
  const beforeDisconnect = peer.openProfileEditor("layout");
  await connection.close();
  settle(10, view("layout", "Old connection", "draft:4"));
  expect(await beforeDisconnect).toEqual({ status: "stale" });
  expect(peer.getProfileEditorState("layout")).toBeUndefined();
});

it("validates shared queue ownership and preserves cancelled terminal rows", () => {
  const queue = {
    epoch: "epoch",
    cursor: "2",
    providerCapacity: 1,
    pausedSessions: [{ runtimeId: "runtime", historyId: "history", sessionId: "old-profile" }],
    mode: "single-controller",
    controller: "client",
    approvals: [],
    waitingApprovals: [],
    rows: [
      {
        scope: {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "old-profile" },
          clientId: "client",
          submissionId: "submission",
        },
        admissionSequence: "1",
        state: "cancelled",
        version: "2",
        profileId: "old-profile",
        text: "kept text",
      },
    ],
  };
  expect(privateRuntimeQueue(queue)).toEqual(queue);
  expect(() => privateRuntimeQueue({ ...queue, cursor: "-1" })).toThrow("invalid queue");
  expect(() => privateRuntimeQueue({ ...queue, rows: [{ ...queue.rows[0], scope: {} }] })).toThrow(
    "invalid queue",
  );
  const ref = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "parent" },
    submissionId: "submission",
    execution: {
      profileId: "profile",
      runId: "parent-run",
      generation: "generation",
      configRevision: "revision",
    },
  };
  const child = {
    parent: ref,
    child: {
      ...ref,
      identity: { ...ref.identity, sessionId: "child" },
      execution: { ...ref.execution, runId: "child-run" },
    },
    roleLabel: "Review",
    lifecycle: "terminal",
    outcome: "unknown",
    retirement: "unknown",
  };
  expect(privateRuntimeQueue({ ...queue, children: [child] }).children).toEqual([child]);
  expect(() => privateRuntimeQueue({ ...queue, children: [{ ...child, parent: {} }] })).toThrow(
    "invalid queue",
  );
  expect(() =>
    privateRuntimeQueue({ ...queue, children: [{ ...child, outcome: "stopped" }] }),
  ).toThrow("invalid queue");
});

it("keeps the session an approval waits in, with or without one named, and refuses a broken one", () => {
  const queue = {
    epoch: "epoch",
    cursor: "1",
    providerCapacity: 1,
    pausedSessions: [],
    mode: "single-controller",
    controller: "client",
    approvals: [],
    rows: [],
  };
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "elsewhere" };
  const named = { ...queue, waitingApprovals: [{ approvalId: "a", target: null, identity }] };
  expect(privateRuntimeQueue(named).waitingApprovals).toEqual([
    { approvalId: "a", target: null, identity },
  ]);
  const bare = { ...queue, waitingApprovals: [{ approvalId: "a", target: null }] };
  expect(privateRuntimeQueue(bare).waitingApprovals).toEqual([{ approvalId: "a", target: null }]);
  const broken = { approvalId: "a", target: null, identity: { ...identity, sessionId: 7 } };
  expect(() => privateRuntimeQueue({ ...queue, waitingApprovals: [broken] })).toThrow(
    "invalid queue",
  );
});

it("grant decisions and revocations preserve displayed offer identity", async () => {
  const selector = {
    family: "file" as const,
    operations: ["edit" as const],
    resource: { kind: "exact" as const, path: "src/file.ts" },
  };
  const scope = { kind: "workspace" as const, workspaceId: "workspace" };
  const execution = {
    profileId: "original",
    runId: "run",
    generation: "1",
    configRevision: "config",
  };
  const approval = {
    approvalId: "approval",
    approvalBinding: "binding",
    execution,
    grantId: "legacy",
    path: "src/file.ts",
    resourcePath: "/workspace/src/file.ts",
    expectedRevision: "before",
    replacementDigest: "digest",
    replacement: "after",
  };
  const displayed = {
    approvalId: "approval",
    profileId: "original",
    workspaceId: "workspace",
    incarnation: "incarnation",
    epoch: 3,
    revision: "risk-1",
    defaultOfferId: "offer",
    persistentUnavailableReason: null,
    offers: [
      { id: "offer", selector, scope, risk: "Files change workspace data.", highRisk: false },
    ],
  };
  const grant = {
    id: "grant",
    schemaVersion: 1 as const,
    profileId: "original",
    scope,
    family: "file" as const,
    selector,
    status: "active" as const,
    revision: 1,
    createdByConsentId: "consent",
    createdAt: "created",
    source: "manual" as const,
  };
  const receipt = {
    approvalId: "approval",
    decision: "always-workspace",
    offerId: "offer",
    revision: "risk-1",
    receipt: {
      offer: {
        approvalId: "approval",
        consentId: "consent",
        profileId: "original",
        workspaceId: "workspace",
        incarnation: "incarnation",
        expectedEpoch: 3,
        userOrigin: "private-local-user",
        executionId: "execution",
        configRevision: "config",
        operationDigest: "operation",
        riskRevision: "risk-1",
        scope,
        selector,
        grantId: "grant",
        highRiskConfirmed: false,
      },
      choice: "workspace",
      createdAt: "created",
      epoch: 4,
      grant,
    },
  };
  const authority = {
    profileId: "original",
    incarnation: "incarnation",
    epoch: 4,
    grants: [grant],
    legacySources: [],
  };
  const revoked = {
    ...authority,
    epoch: 5,
    grants: [{ ...grant, status: "revoked", revision: 2, revokedAt: "revoked" }],
  };
  const commandSelector = {
    family: "command",
    executable: "/usr/bin/tool",
    cwd: { kind: "exact", path: "." },
    environmentDigest: "environment",
    mode: "exact",
    argv: ["src/file.ts"],
  };
  const commandDisplayed = {
    ...displayed,
    offers: displayed.offers.map((offer) => ({ ...offer, selector: commandSelector })),
  };
  const commandReceipt = {
    ...receipt,
    receipt: {
      ...receipt.receipt,
      offer: { ...receipt.receipt.offer, selector: commandSelector },
      grant: { ...grant, family: "command", selector: commandSelector },
    },
  };
  const requests: { method: string; params: unknown }[] = [];
  let corrupt: "none" | "offer" | "receipt" | "epoch" | "revoke" = "none";
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request required");
      requests.push({ method: call.method, params: call.params });
      let value: unknown;
      switch (call.method) {
        case "client.approval.offers.get":
          value = corrupt === "offer" ? { ...displayed, profileId: "other" } : displayed;
          break;
        case "client.command.approval.offers.get":
          value = commandDisplayed;
          break;
        case "client.approval.decide":
          value =
            corrupt === "receipt"
              ? {
                  ...receipt,
                  receipt: {
                    ...receipt.receipt,
                    offer: { ...receipt.receipt.offer, scope: { kind: "all-workspaces" } },
                  },
                }
              : corrupt === "epoch"
                ? { ...receipt, receipt: { ...receipt.receipt, epoch: 3 } }
                : receipt;
          break;
        case "client.command.approval.decide":
          value = commandReceipt;
          break;
        case "client.profile.grants.list":
          value = authority;
          break;
        case "client.profile.grants.revoke":
          value = corrupt === "revoke" ? { ...revoked, epoch: 4 } : revoked;
          break;
        default:
          throw new Error("unexpected route");
      }
      return encodeRpcResponse(call.id, {
        result: JSON.parse(JSON.stringify(value)) as ControlObject,
      });
    },
    onFrame: () => () => {},
    onClose: () => () => {},
    close: async () => {},
  });
  const offers = await peer.getApprovalOffers(approval);
  const choice = { displayed: offers, offerId: offers.defaultOfferId, highRiskConfirmed: false };
  await peer.decideApproval(approval, "always-workspace", choice);
  expect(requests.at(-1)).toEqual({
    method: "client.approval.decide",
    params: {
      approval,
      decision: "always-workspace",
      offerId: "offer",
      revision: "risk-1",
      expectedEpoch: 3,
      highRiskConfirmed: false,
    },
  });
  corrupt = "receipt";
  await expect(peer.decideApproval(approval, "always-workspace", choice)).rejects.toThrow(
    "identity changed",
  );
  corrupt = "epoch";
  await expect(peer.decideApproval(approval, "always-workspace", choice)).rejects.toThrow("epoch");
  corrupt = "offer";
  await expect(peer.getApprovalOffers(approval)).rejects.toThrow("offers");
  corrupt = "none";
  const target = {
    approvalId: approval.approvalId,
    callId: "call",
    execution,
    binding: "command-binding",
  };
  const commandOffers = await peer.getCommandApprovalOffers(target);
  await peer.decideCommandApproval(target, "always-workspace", {
    ...choice,
    displayed: commandOffers,
  });
  expect(requests.at(-1)?.method).toBe("client.command.approval.decide");
  await expect(
    peer.decideApproval(
      { ...approval, execution: { ...execution, profileId: "other" } },
      "always-workspace",
      choice,
    ),
  ).rejects.toThrow("displayed approval changed");
  const listed = await peer.listProfileGrants("original");
  const displayedGrant = listed.grants[0];
  if (!displayedGrant) throw new Error("expected displayed grant");
  const result = await peer.revokeProfileGrant(listed, displayedGrant);
  expect(result.grants[0]).toMatchObject({ status: "revoked", revision: 2 });
  expect(requests.at(-1)).toEqual({
    method: "client.profile.grants.revoke",
    params: {
      profileId: "original",
      incarnation: "incarnation",
      expectedEpoch: 4,
      grantId: "grant",
      expectedRevision: 1,
    },
  });
  corrupt = "revoke";
  await expect(peer.revokeProfileGrant(listed, displayedGrant)).rejects.toThrow(
    "revocation identity",
  );
  await expect(peer.revokeProfileGrant(listed, { ...displayedGrant, revision: 2 })).rejects.toThrow(
    "displayed grant changed",
  );
});

it("trusted MCP connection readback carries tool names when the runtime sends them", async () => {
  let toolNames: ControlObject[string] | undefined = ["search", "fetch"];
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("missing request");
      return encodeRpcResponse(request.id, {
        result: [
          {
            profileId: "profile",
            serverId: "peer",
            status: "connected",
            tools: 2,
            protocolVersion: "2026-07-28",
            commandOutcome: "not-applicable",
            excludedTools: [],
            stalePinnedTools: [],
            ...(toolNames === undefined ? {} : { toolNames }),
          },
        ],
      });
    },
    onFrame: () => () => {},
    onClose: () => () => {},
    async close() {},
  };
  const peer = createRemoteProfilePeer(connection);
  try {
    expect(await peer.listMcpConnections("profile")).toMatchObject([
      { toolNames: ["search", "fetch"] },
    ]);
    toolNames = undefined;
    expect(await peer.listMcpConnections("profile")).toMatchObject([{ toolNames: [] }]);
    toolNames = ["ok", ""];
    await expect(peer.listMcpConnections("profile")).rejects.toThrow(
      "private runtime returned invalid MCP connection identity or state",
    );
  } finally {
    await connection.close();
  }
});

it("trusted MCP connection readback retains stale pins and rejects malformed names", async () => {
  let stalePinnedTools: ControlObject[string] = ["missing"];
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("missing request");
      return encodeRpcResponse(request.id, {
        result: [
          {
            profileId: "profile",
            serverId: "peer",
            status: "connected",
            tools: 1,
            protocolVersion: "2026-07-28",
            commandOutcome: "not-applicable",
            excludedTools: [],
            stalePinnedTools,
          },
        ],
      });
    },
    onFrame: () => () => {},
    onClose: () => () => {},
    async close() {},
  };
  const peer = createRemoteProfilePeer(connection);
  try {
    expect(await peer.listMcpConnections("profile")).toMatchObject([
      { stalePinnedTools: ["missing"] },
    ]);
    stalePinnedTools = null;
    expect(await peer.listMcpConnections("profile")).toMatchObject([{ stalePinnedTools: null }]);
    for (const malformed of [
      [3],
      [""],
      ["bad\0name"],
      ["x".repeat(4097)],
      Array(501).fill("missing"),
      ["missing", "missing"],
    ]) {
      stalePinnedTools = malformed;
      await expect(peer.listMcpConnections("profile")).rejects.toThrow(
        "private runtime returned invalid MCP connection identity or state",
      );
    }
  } finally {
    await connection.close();
  }
});
