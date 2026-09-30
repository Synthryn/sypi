import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal, type JournalScope } from "../storage/journal.ts";
import {
  createManagedFileTools,
  type ManagedFileApprovalRequest,
  type ManagedFileOwnerPort,
} from "./managed-files.ts";

it("runtime file tools enforce user grants and preserve stale edits", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-managed-files-"));
  const workspace = join(root, "workspace");
  const filePath = join(workspace, "notes.txt");
  const databasePath = join(root, "journal.sqlite");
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
    isRevoked: (grantId) => revoked.has(grantId),
  };

  try {
    mkdirSync(workspace);
    writeFileSync(filePath, "owner text\n");
    await journal.admit({ scope, payload: { message: "read and edit workspace file" } });
    const makeTools = (toolScope = scope) =>
      createManagedFileTools({
        root: workspace,
        execution,
        scope: toolScope,
        policy: {
          grants: [
            { id: "workspace-read", directory: ".", operations: ["read"] },
            { id: "workspace-edit", directory: ".", operations: ["edit"] },
          ],
        },
        owner,
        journal,
      });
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
    await expect(tools.read({ callId: "read-original", path: "notes.txt" })).resolves.toMatchObject(
      {
        status: "reconcile",
        reason: "prior-effect",
        recovery: "completed",
      },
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
    await expect(replayTools.edit(receiptFailureInput)).resolves.toMatchObject({
      status: "reconcile",
      reason: "outcome-unknown",
      recovery: "outcome-unknown",
    });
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
    await journal.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});
