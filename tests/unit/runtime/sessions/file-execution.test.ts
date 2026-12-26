import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type {
  ManagedFileApprovalRequest,
  ManagedFileOwnerPort,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import type { RuntimeSubmissionInput } from "../../../../packages/runtime/src/sessions/admission.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";

import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { grantConsent } from "../../../helpers/grant-consent.ts";
const schemas: SectionSchemas = {
  authReferences: {
    kind: "object",
    fields: {
      credentialReference: { kind: "string", binding: "credential" },
      modelReference: { kind: "string", binding: "model" },
      provider: { kind: "string" },
      effort: { kind: "string" },
    },
  },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: {
    kind: "object",
    fields: {
      role: { kind: "string" },
      directory: { kind: "string" },
      operations: { kind: "array", item: { kind: "string" } },
    },
  },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(authReferences: ControlObject = {}): ProfileDraftCatalog {
  // Bindings are saved on each profile; built-in credentials are never inherited.
  const sections = {
    appearance: { local: { theme: "day" } },
    ...(Object.keys(authReferences).length === 0
      ? {}
      : { authReferences: { local: authReferences } }),
  };
  const definitions: ProfileDefinition[] = [
    { id: "profile-a", displayName: "Profile A", revision: "saved:1", sections },
    { id: "profile-b", displayName: "Profile B", revision: "saved:2", sections },
  ];
  const entries = new Map<string, ProfileEntry>(
    definitions.map((definition) => [definition.id, { status: "available", definition }]),
  );
  return new ProfileDraftCatalog({
    profiles: entries,
    schemas,
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(["credential-a"]), model: new Set(["model-a"]) },
  });
}

function scope(submissionId: string): JournalScope {
  return {
    identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
    clientId: "client-1",
    submissionId,
  };
}

it("admitted file execution retains profile snapshots and deduplicates submissions", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-admitted-file-execution-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  const privateFile = join(workspace, "private.txt");
  const databasePath = join(temporary, "journal.sqlite");
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(file, "original\n");
    writeFileSync(privateFile, "private\n");
    journal = await openJournal(databasePath);

    const catalog = profiles();
    const approvals: ManagedFileApprovalRequest[] = [];
    const revoked = new Set<string>();
    const owner: ManagedFileOwnerPort = {
      requestEdit: async (request) => {
        approvals.push(request);
        return { approvalId: `approved-${request.callId}` };
      },
      isRevoked: async (grantId) => revoked.has(grantId),
      isRevokedNow: (...grantIds) => grantIds.some((grantId) => revoked.has(grantId)),
    };
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "workspace-access", directory: "allowed", operations: ["read", "edit"] }],
      },
      owner,
      profiles: catalog,
      journal,
    });
    const submissionA: RuntimeSubmissionInput = {
      scope: scope("submission-a"),
      profileId: "profile-a",
      message: {
        text: "Use the notes file",
        role: "owner",
        profileId: "profile-b",
        workspaceRoot: temporary,
        permissions: { grants: [{ directory: ".", operations: ["read", "edit"] }] },
        execution: { runId: "forged-run", generation: "forged-generation" },
      },
    };

    const executionA = await runtime.submit(submissionA);
    expect(executionA.status).toBe("admitted");
    if (executionA.status !== "admitted") throw new Error("profile A was not admitted");
    const snapshotA = executionA.admission.profile;
    expect(snapshotA.profile.profileId).toBe("profile-a");
    expect(snapshotA.profile.sections.appearance.values["theme"]).toBe("day");

    catalog.openDraft("client-1", "profile-b");
    catalog.updateDraft("client-1", "profile-b", {
      appearance: { local: { theme: "night" } },
      permissionRequests: {
        local: { role: "owner", directory: ".", operations: ["read", "edit"] },
      },
    });
    const submissionB: RuntimeSubmissionInput = {
      scope: scope("submission-b"),
      profileId: "profile-b",
      message: { text: "Use the second profile" },
    };
    const executionB = await runtime.submit(submissionB);
    expect(executionB.status).toBe("admitted");
    if (executionB.status !== "admitted") throw new Error("profile B was not admitted");
    expect(executionB.admission.profile.profile.profileId).toBe("profile-b");
    expect(executionB.admission.profile.profile.sections.appearance.values["theme"]).toBe("night");
    expect(executionB.admission.profile.profile.sections.permissionRequests.values["role"]).toBe(
      "owner",
    );
    expect(executionA.admission.profile).toBe(snapshotA);
    expect(snapshotA.profile.sections.appearance.values["theme"]).toBe("day");

    const duplicate = await runtime.submit(submissionA);
    expect(duplicate).toBe(executionA);
    const changed = await runtime.submit({ ...submissionA, message: { text: "changed" } });
    expect(changed).toEqual({ status: "conflict", reason: "payload-mismatch" });

    const denied = await executionB.tools.read({ callId: "self-grant", path: "private.txt" });
    expect(denied).toEqual({ status: "denied", reason: "policy" });
    const forgedToolInput: unknown = {
      callId: "forged-tool",
      path: "private.txt",
      role: "owner",
      profileId: "profile-b",
      approved: true,
      grants: [{ directory: ".", operations: ["read", "edit"] }],
    };
    await expect(
      executionB.tools.read(forgedToolInput as Parameters<typeof executionB.tools.read>[0]),
    ).rejects.toThrow("file tool arguments contain missing or unsupported fields");
    const admittedSequence = await journal.lastSequence();

    const readA = await executionA.tools.read({ callId: "read-a", path: "allowed/notes.txt" });
    expect(readA).toMatchObject({ status: "completed", operation: "read", text: "original\n" });
    if (readA.status !== "completed" || readA.operation !== "read")
      throw new Error("permitted read did not complete");
    const repeatedRead = await executionA.tools.read({
      callId: "read-a",
      path: "allowed/notes.txt",
    });
    expect(repeatedRead).toMatchObject({ status: "reconcile", reason: "prior-effect" });
    const readSequence = await journal.lastSequence();
    expect(readSequence).not.toBe(admittedSequence);

    const editA = await executionA.tools.edit({
      callId: "edit-a",
      path: "allowed/notes.txt",
      expectedRevision: readA.revision,
      replacement: "edited by A\n",
    });
    expect(editA).toMatchObject({ status: "completed", operation: "edit" });

    const readB = await executionB.tools.read({ callId: "read-b", path: "allowed/notes.txt" });
    expect(readB).toMatchObject({ status: "completed", operation: "read", text: "edited by A\n" });
    if (readB.status !== "completed" || readB.operation !== "read")
      throw new Error("permitted read for profile B did not complete");
    const editB = await executionB.tools.edit({
      callId: "edit-b",
      path: "allowed/notes.txt",
      expectedRevision: readB.revision,
      replacement: "edited by B\n",
    });
    expect(editB).toMatchObject({ status: "completed", operation: "edit" });

    const [approvalA, approvalB] = approvals;
    if (!approvalA || !approvalB) throw new Error("user-approved edits were not requested");
    expect(approvalA).toMatchObject({
      callId: "edit-a",
      path: "allowed/notes.txt",
      journalScope: submissionA.scope,
      execution: { profileId: "profile-a" },
    });
    expect(approvalA.execution.configRevision).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(approvalA.execution.runId).not.toBe("forged-run");
    expect(approvalA.execution.generation).not.toBe("forged-generation");
    expect(approvalB).toMatchObject({
      callId: "edit-b",
      journalScope: submissionB.scope,
      execution: { profileId: "profile-b" },
    });
    expect(approvalB.execution.configRevision).not.toBe(approvalA.execution.configRevision);
    expect(approvalB.execution.runId).not.toBe(approvalA.execution.runId);
    expect(approvalB.execution.generation).not.toBe(approvalA.execution.generation);
    expect(readFileSync(file, "utf8")).toBe("edited by B\n");

    revoked.add("workspace-access");
    expect(
      await executionB.tools.read({ callId: "after-revocation", path: "allowed/notes.txt" }),
    ).toEqual({ status: "denied", reason: "revoked" });
    expect(await runtime.submit(submissionA)).toBe(executionA);
    expect(approvals).toHaveLength(2);

    await journal.close();
    journal = undefined;
    journal = await openJournal(databasePath);
    let recoveredApprovals = 0;
    const recoveredOwner: ManagedFileOwnerPort = {
      requestEdit: async () => {
        recoveredApprovals++;
        return { approvalId: "unexpected" };
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    const restarted = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "workspace-access", directory: "allowed", operations: ["read", "edit"] }],
      },
      owner: recoveredOwner,
      profiles: catalog,
      journal,
    });
    expect(await restarted.submit(submissionA)).toMatchObject({
      status: "reconciliation-required",
      reason: "snapshot-unavailable",
    });
    expect(recoveredApprovals).toBe(0);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("restart resume rehydrates the frozen selection and refuses revoked or deleted bindings", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-frozen-resume-"));
  const workspaceRoot = join(root, "workspace");
  const skillDirectory = join(workspaceRoot, "allowed", "reader");
  mkdirSync(skillDirectory, { recursive: true });
  const skillFile = join(skillDirectory, "SKILL.md");
  writeFileSync(
    skillFile,
    "---\nname: reader\ndescription: Read notes\n---\nFrozen skill instructions\n",
  );
  writeFileSync(join(workspaceRoot, "allowed", "notes.txt"), "retained\n");
  const databasePath = join(root, "journal.sqlite");
  const catalog = profiles({
    credentialReference: "credential-a",
    modelReference: "model-a",
    provider: "provider-a",
    effort: "high",
  });
  const secret = "SECRET_CREDENTIAL_BYTES_NEVER_PERSIST";
  const credentials = new Map([["credential-a", secret]]);
  let grantRevoked = false;
  let journal = await openJournal(databasePath);
  const owner: ManagedFileOwnerPort = {
    requestEdit: async () => undefined,
    isRevoked: () => grantRevoked,
    isRevokedNow: () => grantRevoked,
  };
  const runtime = (selectedSkillIds: readonly string[]) =>
    new RuntimeFileExecutionOwner({
      workspaceRoot,
      profiles: catalog,
      journal,
      policy: { grants: [{ id: "workspace-grant", directory: "allowed", operations: ["read"] }] },
      owner,
      selectedSkillIds,
      checkResumeBindings: async (snapshot) => {
        const values = snapshot.profile.sections.authReferences.values;
        return (
          typeof values["credentialReference"] === "string" &&
          credentials.has(values["credentialReference"]) &&
          values["modelReference"] === "model-a" &&
          values["provider"] === "provider-a"
        );
      },
    });
  try {
    const original = await runtime(["reader"]).submit({
      scope: scope("frozen"),
      profileId: "profile-a",
      message: { text: "later" },
      selectionRevision: "server-selection",
      selectionReferences: { workspace: workspaceRoot, generation: "plugin-generation" },
    });
    if (original.status !== "admitted") throw new Error("enqueue failed");
    expect(original.skillInstructions.status).toBe("ready");
    const originalSkills = original.skillInstructions.skills.map(
      ({ execution: _execution, ...skill }) => skill,
    );
    catalog.openDraft("client-1", "profile-a");
    catalog.updateDraft("client-1", "profile-a", {
      appearance: { local: { theme: "night" } },
      authReferences: { local: { effort: "low" } },
    });
    writeFileSync(
      skillFile,
      "---\nname: reader\ndescription: Changed\n---\nToday's instructions\n",
    );
    await journal.close();
    journal = await openJournal(databasePath);
    expect((await journal.readQueue(scope("frozen")))?.state).toBe("suspended");
    // A fresh owner has no in-memory admission and today's empty Skill selection.
    const restored = await runtime([]).rehydrate(scope("frozen"));
    if (restored.status !== "admitted") throw new Error(JSON.stringify(restored));
    expect(restored.admission.profile).toEqual(original.admission.profile);
    expect(restored.execution).toEqual(original.execution);
    expect(restored.admission.profile.profile.sections.authReferences.values["effort"]).toBe(
      "high",
    );
    expect(
      restored.skillInstructions.skills.map(({ execution: _execution, ...skill }) => skill),
    ).toEqual(originalSkills);
    expect(restored.skillInstructions.skills[0]?.instructions).toContain(
      "Frozen skill instructions",
    );
    expect((await journal.readQueue(scope("frozen")))?.state).toBe("suspended");
    credentials.delete("credential-a");
    expect(await runtime([]).rehydrate(scope("frozen"))).toMatchObject({
      status: "invalid",
      error: "admitted credential or provider binding was revoked or is unavailable",
    });
    credentials.set("credential-a", secret);
    grantRevoked = true;
    expect(await runtime([]).rehydrate(scope("frozen"))).toMatchObject({
      status: "invalid",
      error: "admitted grant was revoked or is unavailable",
    });
    grantRevoked = false;
    catalog.deleteProfile("profile-a");
    expect(await runtime([]).rehydrate(scope("frozen"))).toMatchObject({
      status: "invalid",
      error: "admitted profile was deleted or is unavailable",
    });
    const stored = await journal.readQueue(scope("frozen"));
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(JSON.stringify(stored)).toContain("credential-a");
    await journal.close();
    expect(readFileSync(databasePath).includes(Buffer.from(secret))).toBe(false);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("queued generation leases release on admission failure and resume against compatible current bytes", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-generation-resume-"));
  const workspaceRoot = join(root, "workspace");
  mkdirSync(workspaceRoot);
  const databasePath = join(root, "journal.sqlite");
  let journal = await openJournal(databasePath);
  const catalog = profiles();
  const generations = new PluginGenerationRegistry();
  const first = { revision: "one", packages: [] };
  generations.commit(first, [], () => first);
  const runtime = (registry = generations) =>
    new RuntimeFileExecutionOwner({
      workspaceRoot,
      profiles: catalog,
      journal,
      generations: registry,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: async () => false,
        isRevokedNow: () => false,
      },
    });
  const leases: { release(): void }[] = [];
  try {
    const pending = runtime().submit({
      scope: scope("queued-generation"),
      profileId: "profile-a",
      message: { text: "later" },
      selectionRevision: "selection",
    });
    expect(generations.drainStatus("one").references["queued-work"]).toBe(1);
    const admitted = await pending;
    if (admitted.status !== "admitted") throw new Error("admission failed");
    if (admitted.admission.generationLease) leases.push(admitted.admission.generationLease);
    expect(admitted.execution.generation).toBe("one");
    await journal.close();
    admitted.admission.generationLease?.release();
    journal = await openJournal(databasePath);
    const restarted = new PluginGenerationRegistry();
    const current = { revision: "two", packages: [] };
    restarted.commit(current, [], () => current);
    expect((await journal.readQueue(scope("queued-generation")))?.state).toBe("suspended");
    expect(restarted.drainStatus("two").drained).toBe(true);
    const resumed = await runtime(restarted).rehydrate(scope("queued-generation"));
    if (resumed.status !== "admitted") throw new Error(JSON.stringify(resumed));
    if (resumed.admission.generationLease) leases.push(resumed.admission.generationLease);
    expect(resumed.execution.generation).toBe("two");
    expect(resumed.admission.profile).toEqual(admitted.admission.profile);
    resumed.admission.generationLease?.release();
    const manifest: PluginManifest = {
      manifestVersion: 1,
      identity: {
        origin: "https://plugins.example",
        id: "sample",
        version: "1.0.0",
        digest: `sha256:${"a".repeat(64)}`,
      },
      hostProtocol: "1.x",
      platforms: ["darwin-arm64"],
      dependencies: [],
      entry: { kind: "declarative" },
      runtimes: [],
      commands: [],
      tools: [],
      hooks: [],
      ui: { portable: true, surfaces: [] },
      state: { schema: 1, concurrentGenerationWrites: false },
      requestedCapabilities: [],
      impact: {
        staticPrompt: [],
        conditionalPrompt: [],
        modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
        contextBytes: { status: "estimated", value: 0 },
        tokens: { status: "estimated", value: 0 },
      },
    };
    const incompatible = {
      revision: "three",
      packages: [
        {
          directory: workspaceRoot,
          review: { sha256: `sha256:${"0".repeat(64)}`, manifest },
        },
      ],
    };
    restarted.commit(incompatible, [], () => incompatible);
    restarted.retire("two");
    expect(await runtime(restarted).rehydrate(scope("queued-generation"))).toMatchObject({
      status: "invalid",
      error: "admitted plugin generation is incompatible",
    });
    expect(restarted.drainStatus("three").drained).toBe(true);
    await journal.close();
    await expect(
      runtime(restarted).submit({
        scope: scope("closed-journal"),
        profileId: "profile-a",
        message: { text: "refuse" },
      }),
    ).rejects.toThrow("journal worker is not open");
    expect(restarted.drainStatus("three").drained).toBe(true);
  } finally {
    for (const lease of leases) lease.release();
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("profile switch and name reuse cannot retarget admitted file consent", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-profile-file-consent-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "notes.txt"), "original owner data");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const catalog = profiles();
  let entered!: (request: ManagedFileApprovalRequest) => void;
  const waiting = new Promise<ManagedFileApprovalRequest>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const decision = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: workspace,
    journal,
    profiles: catalog,
    grants: service.enforcement,
    policy: { grants: [{ id: "ceiling", directory: ".", operations: ["read"] }] },
    owner: {
      isRevoked: () => false,
      isRevokedNow: () => false,
      requestEdit: async () => undefined,
      requestRead: async (request) => {
        if (request.execution.profileId !== "profile-a") return undefined;
        entered(request);
        await decision;
        return {
          approvalId: await grantConsent(service, request.execution, request, {
            family: "file",
            operations: ["read"],
            resource: { kind: "exact", path: request.path },
          }),
        };
      },
    },
  });
  try {
    const admitted = await runtime.submit({
      scope: scope("original"),
      profileId: "profile-a",
      message: { text: "read" },
    });
    if (admitted.status !== "admitted") throw new Error("original profile admission failed");
    const reading = admitted.tools.read({ callId: "pending", path: "notes.txt" });
    const request = await waiting;
    catalog.openDraft("client-1", "profile-b");
    catalog.deleteProfile("profile-a");
    expect(catalog.createProfile("profile-new", "Profile A").status).toBe("created");
    release();
    expect(await reading).toMatchObject({ status: "completed", text: "original owner data" });
    expect(request.execution.profileId).toBe("profile-a");
    expect(admitted.execution.profileId).toBe("profile-a");
    const replacement = await runtime.submit({
      scope: scope("replacement"),
      profileId: "profile-new",
      message: { text: "read" },
    });
    if (replacement.status !== "admitted") throw new Error("replacement profile admission failed");
    expect(await replacement.tools.read({ callId: "new-name", path: "notes.txt" })).toMatchObject({
      status: "denied",
    });
    expect((await service.read("profile-new")).grants).toHaveLength(0);
    expect((await service.read("profile-a")).grants[0]?.profileId).toBe("profile-a");
  } finally {
    release();
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
