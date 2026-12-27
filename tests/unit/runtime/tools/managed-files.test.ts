import { createHash } from "node:crypto";
import {
  symlinkSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  JournalConflictError,
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import { retainedCall } from "../../../../packages/runtime/src/sessions/retained-call.ts";
import { retainedFileReadOriginal } from "../../../../packages/runtime/src/tools/managed-files/retained.ts";
import {
  type ManagedFileApprovalRequest,
  type ManagedFileOwnerPort,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";

it("runtime file tools enforce user grants and preserve stale edits", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-managed-files-"));
  const workspace = join(root, "workspace");
  const filePath = join(workspace, "notes.txt");
  const databasePath = join(root, "journal.sqlite");
  let secondaryJournal: Awaited<ReturnType<typeof openJournal>> | undefined;
  const scope: JournalScope = {
    identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
    clientId: "client-1",
    submissionId: "submission-1",
  };
  const execution = {
    profileId: "profile-1",
    runId: "run-1",
    generation: "generation-1",
    configRevision: "revision-1",
  };
  let journal = await openJournal(databasePath);
  const revoked = new Set<string>();
  const approvals: ManagedFileApprovalRequest[] = [];
  let releaseRevocation!: (value: { readonly approvalId: string }) => void;
  let signalRevocationApproval!: () => void;
  const revocationEntered = new Promise<void>((resolve) => {
    signalRevocationApproval = resolve;
  });
  const revocationDecision = new Promise<{ readonly approvalId: string }>((resolve) => {
    releaseRevocation = resolve;
  });
  let releaseSerial!: (value: { readonly approvalId: string }) => void;
  let signalSerialApproval!: () => void;
  const serialEntered = new Promise<void>((resolve) => {
    signalSerialApproval = resolve;
  });
  const serialDecision = new Promise<{ readonly approvalId: string }>((resolve) => {
    releaseSerial = resolve;
  });
  let releaseFinalApprovalCheck!: (isRevoked: boolean) => void;
  let signalFinalApprovalCheck!: () => void;
  let finalApprovalCheckCount = 0;
  const finalApprovalCheckEntered = new Promise<void>((resolve) => {
    signalFinalApprovalCheck = resolve;
  });
  const finalApprovalCheckDecision = new Promise<boolean>((resolve) => {
    releaseFinalApprovalCheck = resolve;
  });
  const owner: ManagedFileOwnerPort = {
    requestEdit: async (request) => {
      approvals.push(request);
      if (request.callId === "edit-unapproved") return undefined;
      if (request.callId === "edit-revoked") {
        signalRevocationApproval();
        return revocationDecision;
      }
      if (request.callId === "edit-serial-first") {
        signalSerialApproval();
        return serialDecision;
      }
      if (request.callId === "edit-result-journal-failure") {
        await journal.close();
      }
      return { approvalId: `approval-${request.callId}` };
    },
    isRevoked: async (grantId) => {
      if (grantId === "approval-edit-final-check" && ++finalApprovalCheckCount === 7) {
        signalFinalApprovalCheck();
        return finalApprovalCheckDecision;
      }
      return revoked.has(grantId);
    },
    isRevokedNow: (...grantIds) => grantIds.some((grantId) => revoked.has(grantId)),
  };

  try {
    mkdirSync(workspace);
    writeFileSync(filePath, "owner text\n");
    await journal.admit({ scope, payload: { message: "read and edit workspace file" } });
    const makeToolsAt = (toolRoot: string, toolScope = scope, toolJournal = journal) =>
      createManagedFileTools({
        root: toolRoot,
        execution,
        scope: toolScope,
        policy: {
          grants: [
            { id: "workspace-read", directory: ".", operations: ["read"] },
            { id: "workspace-edit", directory: ".", operations: ["edit"] },
          ],
        },
        owner,
        journal: toolJournal,
      });
    const makeTools = (toolScope = scope) => makeToolsAt(workspace, toolScope, journal);
    const tools = await makeTools();

    const noGrants = await createManagedFileTools({
      root: workspace,
      execution,
      scope,
      policy: { grants: [] },
      owner,
      journal,
    });
    await expect(
      noGrants.read({ callId: "read-without-grant", path: "notes.txt" }),
    ).resolves.toEqual({
      status: "denied",
      reason: "policy",
    });

    const initial = await tools.read({ callId: "read-original", path: "notes.txt" });
    expect(initial).toMatchObject({ status: "completed", operation: "read", text: "owner text\n" });
    if (initial.status !== "completed" || initial.operation !== "read")
      throw new Error("read control failed");
    await expect(tools.read({ callId: "read-original", path: "notes.txt" })).resolves.toMatchObject(
      {
        status: "reconcile",
        reason: "prior-effect",
        recovery: "completed",
      },
    );

    const forgedInput: unknown = {
      callId: "edit-self-grant",
      path: "notes.txt",
      expectedRevision: initial.revision,
      replacement: "forged\n",
      role: "owner",
      approved: true,
    };
    await expect(tools.edit(forgedInput as Parameters<typeof tools.edit>[0])).rejects.toThrow(
      "unsupported fields",
    );
    expect(readFileSync(filePath, "utf8")).toBe("owner text\n");
    expect(approvals).toHaveLength(0);

    const approvedEdit = await tools.edit({
      callId: "edit-approved",
      path: "notes.txt",
      expectedRevision: initial.revision,
      replacement: "approved edit\n",
    });
    expect(approvedEdit).toMatchObject({ status: "completed", operation: "edit" });
    expect(readFileSync(filePath, "utf8")).toBe("approved edit\n");
    expect(approvals[0]).toMatchObject({
      approvalBinding: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
      callId: "edit-approved",
      execution,
      grantId: "workspace-edit",
      path: "notes.txt",
      expectedRevision: initial.revision,
      replacement: "approved edit\n",
    });
    await expect(tools.read({ callId: "read-original", path: "notes.txt" })).rejects.toBeInstanceOf(
      JournalConflictError,
    );

    const current = await tools.read({ callId: "read-before-cases", path: "notes.txt" });
    if (current.status !== "completed" || current.operation !== "read")
      throw new Error("read control failed");
    const unapproved = await tools.edit({
      callId: "edit-unapproved",
      path: "notes.txt",
      expectedRevision: current.revision,
      replacement: "must not write\n",
    });
    expect(unapproved).toEqual({ status: "denied", reason: "approval" });
    expect(readFileSync(filePath, "utf8")).toBe("approved edit\n");

    const liveRevocation = tools.edit({
      callId: "edit-revoked",
      path: "notes.txt",
      expectedRevision: current.revision,
      replacement: "revoked edit\n",
    });
    await revocationEntered;
    revoked.add("approval-edit-revoked");
    releaseRevocation({ approvalId: "approval-edit-revoked" });
    await expect(liveRevocation).resolves.toEqual({ status: "denied", reason: "revoked" });
    expect(readFileSync(filePath, "utf8")).toBe("approved edit\n");

    const serialFirst = tools.edit({
      callId: "edit-serial-first",
      path: "notes.txt",
      expectedRevision: current.revision,
      replacement: "first edit wins\n",
    });
    await serialEntered;
    const serialSecond = tools.edit({
      callId: "edit-serial-second",
      path: "notes.txt",
      expectedRevision: current.revision,
      replacement: "second edit must be stale\n",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseSerial({ approvalId: "approval-edit-serial-first" });
    const [firstResult, secondResult] = await Promise.all([serialFirst, serialSecond]);
    expect(firstResult).toMatchObject({ status: "completed", operation: "edit" });
    expect(secondResult).toMatchObject({ status: "stale" });
    expect(readFileSync(filePath, "utf8")).toBe("first edit wins\n");

    const beforeExternalWrite = await tools.read({
      callId: "read-before-external",
      path: "notes.txt",
    });
    if (beforeExternalWrite.status !== "completed" || beforeExternalWrite.operation !== "read") {
      throw new Error("read control failed");
    }
    writeFileSync(filePath, "external writer\n");
    const approvalsBeforeStale = approvals.length;
    const stale = await tools.edit({
      callId: "edit-stale",
      path: "notes.txt",
      expectedRevision: beforeExternalWrite.revision,
      replacement: "do not overwrite external writer\n",
    });
    expect(stale).toMatchObject({ status: "stale" });
    expect(readFileSync(filePath, "utf8")).toBe("external writer\n");
    expect(approvals).toHaveLength(approvalsBeforeStale);

    const copiedWorkspace = join(root, "workspace-copy");
    const copiedFilePath = join(copiedWorkspace, "notes.txt");
    mkdirSync(copiedWorkspace);
    writeFileSync(filePath, "same root baseline\n");
    writeFileSync(copiedFilePath, "same root baseline\n");
    const rootScope = { ...scope, submissionId: "submission-root-binding" };
    const rootPayload = { message: "bind tools to exact workspace resource" };
    await journal.admit({ scope: rootScope, payload: rootPayload });
    secondaryJournal = await openJournal(join(root, "journal-copy.sqlite"));
    await secondaryJournal.admit({ scope: rootScope, payload: rootPayload });
    const rootTools = await makeToolsAt(workspace, rootScope, journal);
    const copiedTools = await makeToolsAt(copiedWorkspace, rootScope, secondaryJournal);
    const [rootRead, copiedRead] = await Promise.all([
      rootTools.read({ callId: "read-root-binding", path: "notes.txt" }),
      copiedTools.read({ callId: "read-root-binding", path: "notes.txt" }),
    ]);
    if (
      rootRead.status !== "completed" ||
      rootRead.operation !== "read" ||
      copiedRead.status !== "completed" ||
      copiedRead.operation !== "read"
    ) {
      throw new Error("two-root read control failed");
    }
    expect(copiedRead.revision).toBe(rootRead.revision);
    const sameArguments = {
      callId: "edit-root-binding",
      path: "notes.txt",
      expectedRevision: rootRead.revision,
      replacement: "same root edit\n",
    };
    await expect(rootTools.edit(sameArguments)).resolves.toMatchObject({ status: "completed" });
    await expect(
      copiedTools.edit({ ...sameArguments, expectedRevision: copiedRead.revision }),
    ).resolves.toMatchObject({ status: "completed" });
    const rootApprovals = approvals.filter((request) => request.callId === sameArguments.callId);
    expect(rootApprovals).toHaveLength(2);
    expect(rootApprovals[0]?.approvalBinding).not.toBe(rootApprovals[1]?.approvalBinding);
    expect(rootApprovals[0]?.workspaceRoot).not.toBe(rootApprovals[1]?.workspaceRoot);
    expect(rootApprovals[0]?.resourceIdentity).not.toEqual(rootApprovals[1]?.resourceIdentity);
    expect(rootApprovals[0]?.journalScope).toEqual(rootScope);
    expect(rootApprovals[1]?.journalScope).toEqual(rootScope);
    const changedResourceReplay = await makeToolsAt(copiedWorkspace, rootScope, journal);
    const approvalsBeforeConflict = approvals.length;
    await expect(
      changedResourceReplay.edit({
        ...sameArguments,
        expectedRevision: copiedRead.revision,
        // Differs from what the file holds now, so the no-change check does not answer first.
        replacement: "replayed against a changed resource\n",
      }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    expect(approvals).toHaveLength(approvalsBeforeConflict);
    expect(readFileSync(copiedFilePath, "utf8")).toBe("same root edit\n");

    writeFileSync(filePath, "before final revocation check\n");
    const beforeFinalCheck = await tools.read({
      callId: "read-before-final-revocation-check",
      path: "notes.txt",
    });
    if (beforeFinalCheck.status !== "completed" || beforeFinalCheck.operation !== "read") {
      throw new Error("final revocation read control failed");
    }
    const finalCheckFileBefore = readFileSync(filePath, "utf8");
    const revokedDuringFinalCheck = tools.edit({
      callId: "edit-final-check",
      path: "notes.txt",
      expectedRevision: beforeFinalCheck.revision,
      replacement: "must not pass final revocation check\n",
    });
    await finalApprovalCheckEntered;
    revoked.add("workspace-edit");
    releaseFinalApprovalCheck(false);
    await expect(revokedDuringFinalCheck).resolves.toEqual({
      status: "denied",
      reason: "revoked",
    });
    expect(readFileSync(filePath, "utf8")).toBe(finalCheckFileBefore);
    revoked.delete("workspace-edit");

    const receipts = await journal.readSubmission(scope);
    expect(receipts?.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ effectId: "read-original", outcome: "completed" }),
        expect.objectContaining({ effectId: "edit-approved", outcome: "completed" }),
        expect.objectContaining({ effectId: "edit-unapproved", outcome: "cancelled" }),
        expect.objectContaining({ effectId: "edit-revoked", outcome: "cancelled" }),
        expect.objectContaining({ effectId: "edit-serial-first", outcome: "completed" }),
        expect.objectContaining({ effectId: "edit-serial-second", outcome: "cancelled" }),
        expect.objectContaining({ effectId: "edit-stale", outcome: "cancelled" }),
        expect.objectContaining({ effectId: "edit-final-check", outcome: "cancelled" }),
      ]),
    );

    const resultFailureScope = { ...scope, submissionId: "submission-result-failure" };
    await journal.admit({
      scope: resultFailureScope,
      payload: { message: "result receipt failure" },
    });
    const resultFailureTools = await makeTools(resultFailureScope);
    const beforeReceiptFailure = await resultFailureTools.read({
      callId: "read-result-failure-input",
      path: "notes.txt",
    });
    if (beforeReceiptFailure.status !== "completed" || beforeReceiptFailure.operation !== "read") {
      throw new Error("read control failed");
    }
    const receiptFailureInput = {
      callId: "edit-result-journal-failure",
      path: "notes.txt",
      expectedRevision: beforeReceiptFailure.revision,
      replacement: "effect happened, receipt missing\n",
    };
    await expect(resultFailureTools.edit(receiptFailureInput)).resolves.toEqual({
      status: "reconcile",
      reason: "result-unavailable",
    });
    expect(readFileSync(filePath, "utf8")).toBe("effect happened, receipt missing\n");

    journal = await openJournal(databasePath);
    const unknown = await journal.readSubmission(resultFailureScope);
    expect(unknown?.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          effectId: "edit-result-journal-failure",
          recovery: "outcome-unknown",
          outcome: null,
        }),
      ]),
    );
    const replayTools = await makeTools(resultFailureScope);
    const approvalsForReplay = approvals.filter(
      (request) => request.callId === receiptFailureInput.callId,
    ).length;
    await expect(replayTools.edit(receiptFailureInput)).rejects.toBeInstanceOf(
      JournalConflictError,
    );
    expect(
      approvals.filter((request) => request.callId === receiptFailureInput.callId),
    ).toHaveLength(approvalsForReplay);
    expect(readFileSync(filePath, "utf8")).toBe("effect happened, receipt missing\n");

    await journal.close();
    const intentFailureTools = await makeTools(resultFailureScope);
    await expect(
      intentFailureTools.edit({
        callId: "edit-intent-journal-failure",
        path: "notes.txt",
        expectedRevision: beforeReceiptFailure.revision,
        replacement: "no effect without intent\n",
      }),
    ).rejects.toThrow("journal worker is not open");
    expect(readFileSync(filePath, "utf8")).toBe("effect happened, receipt missing\n");
  } finally {
    await secondaryJournal?.close().catch(() => undefined);
    await journal.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

it("managed read ranges preserve whole-read and edit authority", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-managed-range-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  const path = join(workspace, "allowed", "large.txt");
  const window = Buffer.from("🦊/λ", "utf8");
  const prefix = Buffer.alloc(70_000, 97);
  writeFileSync(path, Buffer.concat([prefix, window]));
  writeFileSync(join(workspace, "allowed", "small.txt"), "whole file");
  writeFileSync(join(workspace, "private.txt"), "private sentinel");
  symlinkSync(path, join(workspace, "allowed", "alias.txt"));
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const scope: JournalScope = {
    identity: {
      runtimeId: "range-runtime",
      historyId: "range-history",
      sessionId: "range-session",
    },
    clientId: "range-client",
    submissionId: "range-submission",
  };
  const revoked = new Set<string>();
  let approvals = 0;
  let replaceAtFence = false;
  const owner: ManagedFileOwnerPort = {
    requestEdit: async () => {
      approvals++;
      return { approvalId: "approved-edit" };
    },
    isRevoked: (id) => revoked.has(id),
    isRevokedNow: (...ids) => {
      if (replaceAtFence) {
        replaceAtFence = false;
        renameSync(path, path + ".old");
        writeFileSync(path, "replacement identity");
      }
      return ids.some((id) => revoked.has(id));
    },
  };
  try {
    await journal.admit({ scope, payload: { message: "read byte windows" } });
    const tools = await createManagedFileTools({
      root: workspace,
      scope,
      journal,
      owner,
      execution: {
        profileId: "range-profile",
        runId: "range-run",
        generation: "range-generation",
        configRevision: "range-config",
      },
      policy: { grants: [{ id: "access", directory: "allowed", operations: ["read", "edit"] }] },
    });
    const range = { offset: prefix.length, length: window.length };
    const result = await tools.read({ callId: "window", path: "allowed/large.txt", range });
    expect(result).toEqual({
      status: "completed",
      operation: "read-range",
      offset: prefix.length,
      requestedBytes: window.length,
      bytesRead: window.length,
      eof: true,
      encoding: "utf-8",
      text: "🦊/λ",
    });
    expect(result).not.toHaveProperty("revision");
    await expect(tools.read({ callId: "whole-large", path: "allowed/large.txt" })).rejects.toThrow(
      "must not exceed",
    );
    await expect(
      tools.read({
        callId: "split",
        path: "allowed/large.txt",
        range: { offset: prefix.length + 1, length: 2 },
      }),
    ).resolves.toMatchObject({
      operation: "read-range",
      encoding: "binary",
      diagnostic: { code: "invalid-utf-8" },
    });
    await expect(
      tools.read({
        callId: "eof",
        path: "allowed/large.txt",
        range: { offset: prefix.length, length: 20 },
      }),
    ).resolves.toMatchObject({ requestedBytes: 20, bytesRead: window.length, eof: true });
    for (const [index, invalid] of [
      { offset: -1, length: 1 },
      { offset: 0, length: 0 },
      { offset: 0, length: 65_537 },
      { offset: 0.5, length: 1 },
      { offset: Infinity, length: 1 },
      { offset: Number.MAX_SAFE_INTEGER, length: 1 },
    ].entries()) {
      await expect(
        tools.read({ callId: `invalid-${index}`, path: "allowed/large.txt", range: invalid }),
      ).rejects.toThrow("file read range");
    }
    await expect(tools.read({ callId: "private", path: "private.txt", range })).resolves.toEqual({
      status: "denied",
      reason: "policy",
    });
    await expect(tools.read({ callId: "alias", path: "allowed/alias.txt", range })).rejects.toThrow(
      "symlinks",
    );
    revoked.add("access");
    await expect(
      tools.read({ callId: "revoked", path: "allowed/large.txt", range }),
    ).resolves.toEqual({ status: "denied", reason: "revoked" });
    revoked.clear();
    await expect(
      tools.read({ callId: "control", path: "allowed/large.txt", range }),
    ).resolves.toEqual(result);
    const whole = await tools.read({ callId: "whole", path: "allowed/small.txt" });
    if (whole.status !== "completed" || whole.operation !== "read")
      throw new Error("whole-read control failed");
    expect(whole.text).toBe("whole file");
    const partial = await tools.read({
      callId: "partial",
      path: "allowed/small.txt",
      range: { offset: 0, length: 5 },
    });
    expect(partial).not.toHaveProperty("revision");
    const partialDigest = `sha256:${createHash("sha256").update("whole").digest("hex")}`;
    await expect(
      tools.edit({
        callId: "partial-edit",
        path: "allowed/small.txt",
        expectedRevision: partialDigest,
        replacement: "forbidden",
      }),
    ).resolves.toMatchObject({ status: "stale" });
    expect(approvals).toBe(0);
    await expect(
      tools.edit({
        callId: "whole-edit",
        path: "allowed/small.txt",
        expectedRevision: whole.revision,
        replacement: "permitted",
      }),
    ).resolves.toMatchObject({ status: "completed", operation: "edit" });
    expect(readFileSync(join(workspace, "allowed", "small.txt"), "utf8")).toBe("permitted");
    writeFileSync(path, "changed after completed read");
    await expect(
      tools.read({ callId: "window", path: "allowed/large.txt", range }),
    ).resolves.toMatchObject({ status: "reconcile", reason: "prior-effect" });
    await expect(
      tools.read({ callId: "window", path: "allowed/large.txt", range: { offset: 0, length: 1 } }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    await expect(
      tools.read({ callId: "window", path: "allowed/large.txt" }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    replaceAtFence = true;
    await expect(
      tools.read({
        callId: "changed-identity",
        path: "allowed/large.txt",
        range: { offset: 0, length: 1 },
      }),
    ).rejects.toThrow("changed before range read");
    await expect(
      tools.read({
        callId: "replacement-control",
        path: "allowed/large.txt",
        range: { offset: 0, length: 1 },
      }),
    ).resolves.toMatchObject({ status: "completed", text: "r" });
    expect(readFileSync(join(workspace, "private.txt"), "utf8")).toBe("private sentinel");
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("once and persistent file consent preserve revision and path boundaries after revocation", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-consent-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "notes.txt"), "original");
  writeFileSync(join(temporary, "outside.txt"), "private");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const scope: JournalScope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "files",
  };
  const execution = {
    profileId: "original-profile",
    runId: "run",
    generation: "g",
    configRevision: "config",
  };
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  let reads = 0;
  let writes = 0;
  const owner: ManagedFileOwnerPort = {
    isRevoked: () => false,
    isRevokedNow: () => false,
    requestEdit: async () => undefined,
    requestRead: async (request) => {
      reads++;
      if (reads > 1) return undefined;
      return {
        approvalId: await grantConsent(
          service,
          execution,
          request,
          {
            family: "file",
            operations: ["read"],
            resource: { kind: "exact", path: request.path },
          },
          "allow-once",
        ),
      };
    },
    requestWrite: async (request) => {
      writes++;
      return {
        approvalBinding: request.approvalBinding,
        approvalId: await grantConsent(service, execution, request, {
          family: "file",
          operations: ["write"],
          resource: { kind: "exact", path: request.path },
        }),
      };
    },
  };
  const originalStore = createOriginalStore({
    directory: join(temporary, "originals"),
    scope,
    journal,
  });
  const make = async () =>
    createManagedFileTools({
      root: workspace,
      execution,
      scope,
      journal,
      originalStore,
      owner,
      policy: {
        grants: [{ id: "ceiling", directory: ".", operations: ["read", "write", "edit"] }],
      },
      consent: {
        enforcement: service.enforcement,
        authority: await service.enforcement.capture(execution.profileId),
      },
    });
  try {
    await journal.admit({ scope, payload: { text: "files" } });
    const once = await make();
    const read = await once.read({ callId: "once", path: "notes.txt" });
    expect(read).toMatchObject({ status: "completed", text: "original" });
    if (read.status !== "completed" || read.operation !== "read")
      throw new Error("read control failed");
    const effect = (await journal.readSubmission(scope))?.effects.find(
      (candidate) => candidate.effectId === "once",
    );
    if (!effect) throw new Error("completed read receipt missing");
    const value = await originalStore.read(effect);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("retained read missing");
    const retained = retainedFileReadOriginal({
      value,
      effect,
      scope,
      profileId: execution.profileId,
      root: workspace,
      policy: { grants: [{ id: "ceiling", directory: ".", operations: ["read"] }] },
    });
    expect(retained?.grantId).toBe("ceiling");
    // The saved transcript hands the read's text to the card so it can start open with a preview.
    expect(
      retainedCall(
        { retainedOriginal: () => undefined } as never,
        {
          value,
          effect,
          scope,
          profileId: execution.profileId,
          root: workspace,
          policy: { grants: [{ id: "ceiling", directory: ".", operations: ["read"] }] },
        } as never,
      ),
    ).toMatchObject({ tool: "read", output: (value as { result: { text: string } }).result.text });
    const consentId = retained?.operation["grantId"];
    if (typeof consentId !== "string") throw new Error("retained consent identity missing");
    const operation = { family: "file", operation: "read", path: "notes.txt" } as const;
    const claim = await service.enforcement.retained(execution, consentId, operation);
    expect(claim?.current()).toBe(true);
    expect(
      await service.enforcement.retained(
        { ...execution, runId: "other-run" },
        consentId,
        operation,
      ),
    ).toBeUndefined();
    expect(
      await service.enforcement.retained(
        { ...execution, profileId: "other" },
        consentId,
        operation,
      ),
    ).toBeUndefined();
    const reopened = createGrantService({
      store: journal.grants,
      workspaceId: workspace,
      notify() {},
    });
    expect(await reopened.enforcement.retained(execution, consentId, operation)).toBeUndefined();
    expect(
      await once.read({
        callId: "changed-range",
        path: "notes.txt",
        range: { offset: 1, length: 2 },
      }),
    ).toMatchObject({ status: "denied" });
    if (!once.write) throw new Error("write control unavailable");
    expect(
      await once.write({
        callId: "remember",
        path: "notes.txt",
        mode: "replace",
        expectedRevision: read.revision,
        content: "remembered",
      }),
    ).toMatchObject({ status: "completed" });
    expect(claim?.current()).toBe(false);
    expect(await service.enforcement.retained(execution, consentId, operation)).toBeUndefined();
    const remembered = await make();
    if (!remembered.write) throw new Error("persistent write control unavailable");
    expect(
      await remembered.write({
        callId: "stale",
        path: "notes.txt",
        mode: "replace",
        expectedRevision: read.revision,
        content: "must not replace",
      }),
    ).toMatchObject({ status: "stale" });
    const revision = `sha256:${createHash("sha256").update("remembered").digest("hex")}`;
    expect(
      await remembered.write({
        callId: "persistent",
        path: "notes.txt",
        mode: "replace",
        expectedRevision: revision,
        content: "permitted",
      }),
    ).toMatchObject({ status: "completed" });
    expect(writes).toBe(1);
    symlinkSync(join(temporary, "outside.txt"), join(workspace, "link.txt"));
    await expect(remembered.read({ callId: "symlink", path: "link.txt" })).rejects.toThrow(
      "managed file tools do not follow symlinks",
    );
    await expect(remembered.read({ callId: "escape", path: "../outside.txt" })).rejects.toThrow(
      "file path must not contain empty, dot, or parent segments",
    );
    const authority = await service.read(execution.profileId);
    const grant = authority.grants.find((item) => item.status === "active");
    if (!grant) throw new Error("write grant missing");
    const revoking = service.revoke({
      profileId: execution.profileId,
      incarnation: authority.incarnation,
      expectedEpoch: authority.epoch,
      grantId: grant.id,
      expectedRevision: grant.revision,
      revokedAt: "2026-10-22",
    });
    expect(
      await remembered.write({
        callId: "queued-revoked",
        path: "notes.txt",
        mode: "replace",
        expectedRevision: `sha256:${createHash("sha256").update("permitted").digest("hex")}`,
        content: "forbidden",
      }),
    ).toMatchObject({ status: "denied" });
    await revoking;
    expect(readFileSync(join(workspace, "notes.txt"), "utf8")).toBe("permitted");
    expect(readFileSync(join(temporary, "outside.txt"), "utf8")).toBe("private");
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("retained edit diffs redact rotated PEM bodies while preserving ordinary hunks and counts", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-edit-diff-"));
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "client",
    submissionId: "submission",
  };
  const journal = await openJournal(join(root, "journal.sqlite"));
  const originalStore = createOriginalStore({ directory: join(root, "originals"), scope, journal });
  try {
    await journal.admit({ scope, payload: { text: "rotate key and edit notes" } });
    const tools = await createManagedFileTools({
      root,
      scope,
      journal,
      originalStore,
      execution: {
        profileId: "profile",
        runId: "run",
        generation: "generation",
        configRevision: "revision",
      },
      policy: { grants: [{ id: "edit", directory: ".", operations: ["edit"] }] },
      owner: {
        requestEdit: async () => ({ approvalId: "approved" }),
        isRevoked: async () => false,
        isRevokedNow: () => false,
      },
    });
    for (const [callId, before, after, expected] of [
      [
        "pem",
        "heading\n-----BEGIN PRIVATE KEY-----\noldOpaqueBody\noldSecondLine\n-----END PRIVATE KEY-----\n",
        "heading\n-----BEGIN PRIVATE KEY-----\nnewOpaqueBody\nnewSecondLine\n-----END PRIVATE KEY-----\n",
        "@@ -1,5 +1,5 @@\n heading\n [redacted]\n-[redacted]\n-[redacted]\n+[redacted]\n+[redacted]\n [redacted]",
      ],
      [
        "assigned-pem",
        "heading\nsecret=-----BEGIN PRIVATE KEY-----\noldOpaqueBody\noldSecondLine\n-----END PRIVATE KEY-----\n",
        "heading\nsecret=-----BEGIN PRIVATE KEY-----\nnewOpaqueBody\nnewSecondLine\n-----END PRIVATE KEY-----\n",
        "@@ -1,5 +1,5 @@\n heading\n secret=[redacted]\n-[redacted]\n-[redacted]\n+[redacted]\n+[redacted]\n [redacted]",
      ],
      [
        "below-multiline-credential",
        'password="first private line\nsecond private line"\nheading\nold prose\nold second line\nfooter\n',
        'password="first private line\nsecond private line"\nheading\nnew prose\nnew second line\nfooter\n',
        "@@ -1,6 +1,6 @@\n password=[redacted]\n \n heading\n-old prose\n-old second line\n+new prose\n+new second line\n footer",
      ],
      [
        "ordinary",
        "heading\nold prose\nold second line\nfooter\n",
        "heading\nnew prose\nnew second line\nfooter\n",
        "@@ -1,4 +1,4 @@\n heading\n-old prose\n-old second line\n+new prose\n+new second line\n footer",
      ],
      [
        "context-capped",
        "a\nb\nc\nd\nold1\nold2\ne\nf\ng\nh\n",
        "a\nb\nc\nd\nnew1\nnew2\ne\nf\ng\nh\n",
        "@@ -2,8 +2,8 @@\n b\n c\n d\n-old1\n-old2\n+new1\n+new2\n e\n f\n g",
      ],
    ]) {
      if (!callId || !before || !after || !expected) throw new Error("missing test case");
      writeFileSync(join(root, "notes.txt"), before);
      expect(
        await tools.edit({
          callId,
          path: "notes.txt",
          expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
          replacement: after,
        }),
      ).toMatchObject({ status: "completed" });
      expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe(after);
      const effect = (await journal.readSubmission(scope))?.effects.find(
        (item) => item.effectId === callId,
      );
      if (!effect) throw new Error("missing edit effect");
      expect(await originalStore.read(effect)).toMatchObject({
        result: { diff: `--- notes.txt\n+++ notes.txt\n${expected}`, added: 2, removed: 2 },
      });
    }
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("workspace search bounds scans and discloses exclusions, denials and encoding", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-workspace-search-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  mkdirSync(join(workspace, "included"));
  mkdirSync(join(workspace, "denied"));
  mkdirSync(join(workspace, ".git"));
  writeFileSync(join(workspace, "included", "positive.txt"), "needle 🦊 needle");
  writeFileSync(join(workspace, "included", "call.txt"), "needle");
  writeFileSync(join(workspace, "included", "profile.txt"), "needle");
  writeFileSync(join(workspace, "included", "workspace.txt"), "needle");
  // Windows has no file name with a backslash in it, so there is no decoy to refuse there.
  const decoy = process.platform !== "win32";
  if (decoy) writeFileSync(join(workspace, "included\\call.txt"), "decoy");
  writeFileSync(join(workspace, "included", "binary.dat"), Buffer.from("needle\0"));
  writeFileSync(join(workspace, "included", "invalid.dat"), Buffer.from([0xff, 0x61]));
  writeFileSync(join(workspace, "included", "unicode.txt"), `${"a".repeat(65535)}🦊needle`);
  writeFileSync(join(workspace, "denied", "secret.txt"), "needle");
  writeFileSync(join(workspace, ".git", "hidden.txt"), "needle");
  writeFileSync(join(temporary, "outside.txt"), "needle");
  symlinkSync(join(temporary, "outside.txt"), join(workspace, "escape.txt"));
  symlinkSync(temporary, join(workspace, "escape-dir"));
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const scope: JournalScope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
    clientId: "client",
    submissionId: "submission",
  };
  try {
    await journal.admit({ scope, payload: { message: "search workspace" } });
    let revoked = false;
    const originals = createOriginalStore({
      directory: join(temporary, "originals"),
      scope,
      journal,
    });
    const tools = await createManagedFileTools({
      root: workspace,
      scope,
      journal,
      execution: {
        profileId: "profile",
        runId: "run",
        generation: "generation",
        configRevision: "revision",
      },
      policy: {
        grants: [{ id: "read", directory: "included", operations: ["read"] }],
        searchExcludes: { profile: ["profile.txt"], workspace: ["workspace.txt"] },
      },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => revoked,
        isRevokedNow: () => revoked,
      },
      originalStore: {
        ...originals,
        capture: async (effect, value) => {
          await originals.capture(effect, value);
          if (effect.effectId === "revoke-bound") revoked = true;
        },
      },
    });
    const request = {
      callId: "workspace-search",
      query: "needle",
      excludes: ["call.txt"],
      maxFiles: 100,
      maxBytes: 200000,
      maxResults: 100,
    };
    const result = await tools.workspaceSearch(request);
    expect(result).toMatchObject({
      status: "completed",
      operation: "workspace-search",
      truncated: false,
    });
    if (result.status !== "completed" || result.operation !== "workspace-search")
      throw new Error("search failed");
    expect(result.matches).toEqual(
      expect.arrayContaining([
        { path: "included/positive.txt", offset: 0 },
        { path: "included/positive.txt", offset: 12 },
        { path: "included/unicode.txt", offset: 65539 },
      ]),
    );
    expect(result.matches).toHaveLength(3);
    expect(result.exclusions).toEqual(
      expect.arrayContaining([".git", "call.txt", "profile.txt", "workspace.txt"]),
    );
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        { path: "escape.txt", reason: "denied:symlink" },
        { path: "escape-dir", reason: "denied:symlink" },
        { path: "denied/secret.txt", reason: "denied:policy" },
        { path: "included/binary.dat", reason: "nul-byte" },
        { path: "included/invalid.dat", reason: "invalid-utf-8" },
        ...(decoy ? [{ path: "included\\call.txt", reason: "denied:ambiguous-name" }] : []),
      ]),
    );
    const byFiles = await tools.workspaceSearch({ ...request, callId: "files-bound", maxFiles: 1 });
    expect(byFiles).toMatchObject({ truncated: true, resumeAfter: "denied/secret.txt" });
    const byBytes = await tools.workspaceSearch({ ...request, callId: "bytes-bound", maxBytes: 1 });
    expect(byBytes).toMatchObject({ truncated: true, bytesRead: 1 });
    const byResults = await tools.workspaceSearch({
      ...request,
      callId: "results-bound",
      maxResults: 1,
    });
    expect(byResults).toMatchObject({ truncated: true });
    if (byResults.status !== "completed" || byResults.operation !== "workspace-search")
      throw new Error("search failed");
    expect(byResults.matches).toHaveLength(1);
    await expect(tools.workspaceSearch(request)).resolves.toMatchObject({
      status: "reconcile",
      reason: "prior-effect",
    });
    await expect(
      tools.workspaceSearch({ ...request, callId: "revoke-bound" }),
    ).resolves.toMatchObject({
      status: "denied",
      reason: "revoked",
    });
    revoked = false;
    const cancelled = new AbortController();
    cancelled.abort(new Error("search cancelled"));
    await expect(
      tools.workspaceSearch({ ...request, callId: "cancelled" }, cancelled.signal),
    ).rejects.toThrow("search cancelled");
    renameSync(workspace, join(temporary, "old-workspace"));
    symlinkSync(join(temporary, "old-workspace"), workspace);
    await expect(tools.workspaceSearch({ ...request, callId: "root-swapped" })).rejects.toThrow(
      "real directory",
    );
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
