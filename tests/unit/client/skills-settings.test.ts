import assert from "node:assert/strict";
import { test } from "vitest";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import type { PrivateLocalConnection } from "../../../packages/client/src/local-connection.ts";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Required test capability unavailable");
  return value;
}

function readback() {
  return {
    projectIdentity: "/workspace",
    profileId: "profile-a",
    revision: 4,
    global: { selectedSkillIds: ["beta", "café"], enabled: { beta: true } },
    project: { enabled: { beta: false } },
    effective: {
      selectedSkillIds: ["beta", "café"],
      enabledSkillIds: ["café"],
      disabledSkillIds: ["beta"],
      selectionSource: { kind: "global" },
      enablement: {
        beta: { enabled: false, source: "project" },
        café: { enabled: true, source: "default" },
        unselected: { enabled: true, source: "global" },
      },
    },
    skills: [
      {
        metadata: { name: "café", description: "Do not display", allowedTools: "not permission" },
        source: { skillFile: "/secret" },
      },
      { metadata: { name: "café" }, source: { skillFile: "/other-secret" } },
    ],
    diagnostics: [],
  };
}
function fixture() {
  let reply: unknown = readback();
  let wrongId = false;
  const requests: { method: string; params: unknown }[] = [];
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      assert.equal(request.kind, "request");
      if (request.kind !== "request") throw new Error("request required");
      requests.push({
        method: request.method,
        params: JSON.parse(JSON.stringify(request.params)),
      });
      return new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: wrongId ? "other-request" : request.id,
          result: reply,
        }) + "\n",
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  };
  return {
    peer: createRemoteProfilePeer(connection),
    requests,
    respond: (value: unknown) => {
      reply = value;
    },
    mismatch: () => {
      wrongId = true;
    },
  };
}

test("Skill private consumer preserves ordered preferences and removes descriptive authority", async () => {
  const f = fixture();
  assert.equal(f.requests.length, 0);
  const result = await required(f.peer.getSkillSettings?.bind(f.peer))("profile-a", "/workspace");
  assert.deepEqual(result.effective.selectedSkillIds, ["beta", "café"]);
  assert.deepEqual(result.effective.enablement["beta"], { enabled: false, source: "project" });
  assert.equal(result.global.enabled?.["beta"], true);
  assert.deepEqual(result.availableSkillIds, ["café"]);
  assert.ok(!JSON.stringify(result).includes("/secret"));
  assert.ok(!JSON.stringify(result).includes("not permission"));
  assert.deepEqual(f.requests[0], {
    method: "client.skills.settings.get",
    params: { profileId: "profile-a" },
  });
  f.respond({ status: "updated", revision: 5, scope: "project" });
  assert.equal(
    (
      await required(f.peer.setSkillSettings?.bind(f.peer))("project", 4, {
        enabled: { beta: false },
      })
    ).status,
    "updated",
  );
  assert.deepEqual(f.requests[1]?.params, {
    scope: "project",
    expectedRevision: 4,
    enabled: { beta: false },
  });
  f.respond({ status: "updated", revision: 6, scope: "project" });
  await required(f.peer.clearSkillSettings?.bind(f.peer))("project", 5, {
    enabledSkillIds: ["beta"],
  });
  assert.deepEqual(f.requests[2]?.params, {
    scope: "project",
    expectedRevision: 5,
    enabledSkillIds: ["beta"],
  });
  f.respond({ status: "conflict", revision: 9, scope: "global" });
  assert.equal(
    (
      await required(f.peer.setSkillSettings?.bind(f.peer))("global", 6, {
        selectedSkillIds: ["café", "beta"],
      })
    ).status,
    "conflict",
  );
});

test("Skill private consumer rejects malformed, wrong-context and wrong-CAS projections", async () => {
  const f = fixture();
  for (const patch of [
    { profileId: "other" },
    { projectIdentity: "/other" },
    { revision: -1 },
    { effective: { ...readback().effective, disabledSkillIds: [] } },
    { project: { enabled: { beta: "false" } } },
  ]) {
    f.respond({ ...readback(), ...patch });
    await assert.rejects(
      required(f.peer.getSkillSettings?.bind(f.peer))("profile-a", "/workspace"),
    );
  }
  for (const result of [
    { status: "updated", revision: 6, scope: "project" },
    { status: "updated", revision: 5, scope: "global" },
    { status: "unknown", revision: 5, scope: "project" },
  ]) {
    f.respond(result);
    await assert.rejects(
      required(f.peer.setSkillSettings?.bind(f.peer))("project", 4, { enabled: { beta: false } }),
    );
  }
  f.respond(readback());
  f.mismatch();
  await assert.rejects(required(f.peer.getSkillSettings?.bind(f.peer))("profile-a", "/workspace"));
  const before = f.requests.length;
  await assert.rejects(
    required(f.peer.setSkillSettings?.bind(f.peer))("project", 4, {
      selectedSkillIds: ["beta", "beta"],
    }),
  );
  assert.equal(f.requests.length, before);
});

function profileView(profileId = "profile-a") {
  const section = { values: {}, provenance: {} };
  return {
    profile: {
      profileId,
      sections: {
        authReferences: section,
        appearance: section,
        permissionRequests: section,
        pluginConfiguration: section,
        instructions: section,
        skills: { values: { selectedSkillIds: ["café"] }, provenance: {} },
      },
      warnings: [],
    },
    draftName: "Profile A",
    hasUnsavedChanges: true,
    authReferencesSourceKind: "none",
    authReferencesFollowSourceId: null,
    appearanceSourceKind: "none",
    appearanceFollowSourceId: null,
    pluginConfigurationSourceKind: "none",
    pluginConfigurationFollowSourceId: null,
    instructionsSourceKind: "none",
    instructionsFollowSourceId: null,
    skillsSourceKind: "follow",
    skillsFollowSourceId: "source-a",
  };
}

test("profile Skills RPC preserves identity, selection and section-only mutations", async () => {
  const f = fixture();
  f.respond({ ...profileView(), result: { status: "updated" } });
  assert.equal(
    (await required(f.peer.setSkillsFollowSource?.bind(f.peer))("profile-a", "source-a")).status,
    "updated",
  );
  assert.deepEqual(f.peer.resolveDraft("profile-a").sections.skills.values["selectedSkillIds"], [
    "café",
  ]);
  assert.equal(required(f.peer.getSkillsFollowSourceId?.bind(f.peer))("profile-a"), "source-a");
  f.respond({
    ...profileView(),
    skillsSourceKind: "snapshot",
    skillsFollowSourceId: null,
    result: { status: "frozen" },
  });
  assert.equal(
    (await required(f.peer.freezeFollowedSkills?.bind(f.peer))("profile-a")).status,
    "frozen",
  );
  assert.equal(required(f.peer.getSkillsSourceKind?.bind(f.peer))("profile-a"), "snapshot");
  f.respond(profileView());
  await required(f.peer.setSkillsSelection?.bind(f.peer))("profile-a", ["beta", "café"]);
  await required(f.peer.clearSkillsSelection?.bind(f.peer))("profile-a");
  assert.deepEqual(
    f.requests.map((request) => request.method),
    [
      "client.profile.skills.follow",
      "client.profile.skills.freeze",
      "client.profile.skills.set",
      "client.profile.skills.clear",
    ],
  );
  assert.deepEqual(f.requests[2]?.params, {
    profileId: "profile-a",
    selectedSkillIds: ["beta", "café"],
  });
  f.respond({ ...profileView("other"), result: { status: "detached" } });
  await assert.rejects(required(f.peer.detachSkillsSource?.bind(f.peer))("profile-a"));
  assert.equal(required(f.peer.getSkillsSourceKind?.bind(f.peer))("profile-a"), "follow");
  f.respond({ ...profileView(), result: { status: "invalid", reason: "cycle", error: "cycle" } });
  assert.equal(
    (await required(f.peer.setSkillsFollowSource?.bind(f.peer))("profile-a", "profile-a")).status,
    "invalid",
  );
  f.mismatch();
  await assert.rejects(required(f.peer.clearSkillsSelection?.bind(f.peer))("profile-a"));
});

test("profile Skills late response cannot replace a newer draft projection", async () => {
  let release!: () => void;
  const releasePromise = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let count = 0;
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("request required");
      const first = ++count === 1;
      if (first) {
        entered();
        await releasePromise;
      }
      const result = {
        ...profileView(),
        skillsSourceKind: first ? "follow" : "none",
        skillsFollowSourceId: first ? "source-a" : null,
        result: { status: first ? "updated" : "detached" },
      };
      return new TextEncoder().encode(
        JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n",
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  };
  const peer = createRemoteProfilePeer(connection);
  const older = required(peer.setSkillsFollowSource?.bind(peer))("profile-a", "source-a");
  const rejected = assert.rejects(older, /superseded/);
  await enteredPromise;
  assert.equal(
    (await required(peer.detachSkillsSource?.bind(peer))("profile-a")).status,
    "detached",
  );
  release();
  await rejected;
  assert.equal(required(peer.getSkillsSourceKind?.bind(peer))("profile-a"), "none");
  assert.equal(required(peer.getSkillsFollowSourceId?.bind(peer))("profile-a"), undefined);
});

test("profile Skills fences a response superseded between transport and draft publication", async () => {
  let beginNewer!: () => void;
  const newerStarted = new Promise<void>((resolve) => {
    beginNewer = resolve;
  });
  let newer!: ReturnType<NonNullable<typeof peer.detachSkillsSource>>;
  let peer!: ReturnType<typeof createRemoteProfilePeer>;
  const transport: string[] = [];
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("request required");
      transport.push(request.method);
      const first = request.method === "client.profile.skills.follow";
      if (first) {
        // Two microtasks let call() accept the reply before detach wins the draft-publication race.
        queueMicrotask(() => {
          queueMicrotask(() => {
            newer = required(peer.detachSkillsSource?.bind(peer))("profile-a");
            beginNewer();
          });
        });
      }
      const reply = new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: request.id,
          result: {
            ...profileView(),
            skillsSourceKind: first ? "follow" : "none",
            skillsFollowSourceId: first ? "source-a" : null,
            result: { status: first ? "updated" : "detached" },
          },
        }) + "\n",
      );
      transport.push(first ? "follow reply delivered" : "detach reply delivered");
      return reply;
    },
    onFrame: () => () => {},
    close: async () => {},
  };
  peer = createRemoteProfilePeer(connection);
  const older = required(peer.setSkillsFollowSource?.bind(peer))("profile-a", "source-a");
  const rejected = assert.rejects(older, {
    message: "superseded Skills profile response",
  });
  await newerStarted;
  await rejected;
  assert.equal((await newer).status, "detached");
  assert.deepEqual(transport, [
    "client.profile.skills.follow",
    "follow reply delivered",
    "client.profile.skills.detach",
    "detach reply delivered",
  ]);
  assert.equal(required(peer.getSkillsSourceKind?.bind(peer))("profile-a"), "none");
  assert.equal(required(peer.getSkillsFollowSourceId?.bind(peer))("profile-a"), undefined);
});

test("profile Skills projection permits old peers but rejects supplied malformed sections", async () => {
  const f = fixture();
  const oldView = profileView();
  Reflect.deleteProperty(oldView.profile.sections, "skills");
  Reflect.deleteProperty(oldView, "skillsSourceKind");
  Reflect.deleteProperty(oldView, "skillsFollowSourceId");
  f.respond(oldView);
  const oldProfile = await f.peer.loadDraft("profile-a");
  assert.equal(oldProfile.profileId, "profile-a");
  assert.equal(oldProfile.sections.skills, undefined);
  for (const skills of [
    null,
    {},
    { values: {}, provenance: null },
    { values: { selectedSkillIds: ["INVALID"] }, provenance: {} },
  ]) {
    f.respond({
      ...profileView(),
      profile: {
        ...profileView().profile,
        sections: { ...profileView().profile.sections, skills },
      },
    });
    await assert.rejects(f.peer.loadDraft("profile-a"), /invalid Skill/);
  }
  f.respond(profileView());
  assert.deepEqual(
    (await f.peer.loadDraft("profile-a")).sections.skills.values["selectedSkillIds"],
    ["café"],
  );
});

test("profile Skills RPC reports missing sources and conflicts without publishing other drafts", async () => {
  const f = fixture();
  f.respond({ ...profileView(), result: { status: "updated" } });
  assert.equal(
    (await required(f.peer.setSkillsFollowSource?.bind(f.peer))("profile-a", "source-a")).status,
    "updated",
  );
  for (const result of [
    { status: "invalid", reason: "missing-source", error: "source unavailable" },
    { status: "conflict", changedProfileIds: ["source-a"] },
  ]) {
    const view = profileView();
    Object.assign(view.profile.sections.instructions.values, { text: "Keep draft instructions" });
    view.draftName = "Keep draft name";
    f.respond({ ...view, result });
    const response = await required(f.peer.setSkillsFollowSource?.bind(f.peer))(
      "profile-a",
      "missing-source",
    );
    assert.equal(response.status, result.status);
    assert.equal(f.peer.getDraftName("profile-a"), "Keep draft name");
    assert.equal(
      f.peer.resolveDraft("profile-a").sections.instructions.values["text"],
      "Keep draft instructions",
    );
  }
  assert.ok(f.requests.length > 0, "follow requests were sent");
  assert.ok(f.requests.every((request) => request.method === "client.profile.skills.follow"));
  f.respond({ ...profileView(), result: { status: "conflict", changedProfileIds: "source-a" } });
  await assert.rejects(
    required(f.peer.freezeFollowedSkills?.bind(f.peer))("profile-a"),
    /invalid Skills mutation/,
  );
});
