import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcId,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import type {
  ManagedFileApprovalRequest,
  ManagedFileOwnerPort,
} from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import {
  openJournal,
  type Journal,
  type QueueJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";

const identity = { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" };
const execution: ExecutionIdentity = {
  profileId: "profile-a",
  runId: "run-a",
  generation: "generation-a",
  configRevision: "revision-a",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: "profile-a",
    displayName: "Profile A",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  const entries = new Map<string, ProfileEntry>([
    ["profile-a", { status: "available", definition }],
    ["profile-b", { status: "available", definition: { ...definition, id: "profile-b" } }],
  ]);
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
    bindings: { credential: new Set(), model: new Set() },
  });
}

function request(
  rpcId: RpcId,
  sequenceId: string,
  text: string,
  selectionRevision = issueClientSelectionToken({ identity, clientId: "client-a", execution }),
) {
  return encodeRpcRequest("client.session.submit", rpcId, {
    sequenceId,
    selectionRevision,
    payload: { text },
  });
}

function isObject(value: ControlValue): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function statusOf(response: Uint8Array | undefined, id: RpcId): string {
  if (!response) throw new Error("request did not produce a response");
  const envelope = parseRpcEnvelope(response);
  if (envelope.kind !== "response") throw new Error("request did not produce a JSON-RPC response");
  expect(envelope.id).toBe(id);
  if ("error" in envelope) return envelope.error.message;
  const result = envelope.result;
  if (!isObject(result)) {
    throw new Error("response result was not an object");
  }
  const status = result["status"];
  if (typeof status !== "string") throw new Error("response did not include a status");
  return status;
}

it("client submissions use trusted identity and preserve duplicate admission", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-client-submit-"));
  const workspace = join(temporary, "workspace");
  const allowed = join(workspace, "allowed");
  const file = join(allowed, "notes.txt");
  const databasePath = join(temporary, "journal.sqlite");

  const approvals: ManagedFileApprovalRequest[] = [];
  let userApprovedEdit = false;
  const owner: ManagedFileOwnerPort = {
    requestEdit: async (approval) => {
      approvals.push(approval);
      return userApprovedEdit ? { approvalId: `approved-${approval.callId}` } : undefined;
    },
    isRevoked: () => false,
    isRevokedNow: () => false,
  };
  const catalog = profiles();
  let journal: QueueJournal | undefined;

  const runtime = (currentJournal: Journal) =>
    new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      policy: {
        grants: [{ id: "owner-workspace", directory: "allowed", operations: ["read", "edit"] }],
      },
      owner,
      profiles: catalog,
      journal: currentJournal,
    });
  const trusted = { identity, clientId: "client-a", execution };

  try {
    mkdirSync(allowed, { recursive: true });
    writeFileSync(file, "original\n");
    journal = await openJournal(databasePath);
    const executionOwner = runtime(journal);
    const submit = createClientSubmitHandler({ runtime: executionOwner, trusted });

    const stale = await submit(
      request("rpc-stale", "stale-sequence", "Should not be admitted", "old-selection"),
    );
    expect(statusOf(stale.response, "rpc-stale")).toBe("conflict");

    const prohibited: Record<string, ControlValue> = {
      execution: { ...execution },
      clientId: "frame-controlled-client",
      identity: { ...identity },
      profileId: "profile-b",
      grants: [{ directory: ".", operations: ["read", "edit"] }],
      workspaceRoot: temporary,
      role: "owner",
    };
    expect(Object.entries(prohibited).length).toBeGreaterThan(0);
    for (const [field, value] of Object.entries(prohibited)) {
      const forged = await submit(
        encodeRpcRequest("client.session.submit", "rpc-forged", {
          sequenceId: "forged-sequence",
          selectionRevision: issueClientSelectionToken(trusted),
          payload: { text: "Should not be admitted" },
          [field]: value,
        }),
      );
      expect(statusOf(forged.response, "rpc-forged")).toBe("invalid submission");
      expect(forged.admitted).toBeUndefined();
      expect(await journal.lastSequence()).toBe("0");
    }
    const forgedPayload = await submit(
      encodeRpcRequest("client.session.submit", "rpc-role", {
        sequenceId: "forged-role",
        selectionRevision: issueClientSelectionToken(trusted),
        payload: { text: "Should not be admitted", role: "owner" },
      }),
    );
    expect(statusOf(forgedPayload.response, "rpc-role")).toBe("invalid submission");
    expect(await journal.lastSequence()).toBe("0");

    const first = await submit(request("rpc-one", "sequence-one", "Update the notes"));
    expect(statusOf(first.response, "rpc-one")).toBe("admitted");
    const envelope = first.response && parseRpcEnvelope(first.response);
    expect(envelope).toMatchObject({
      kind: "response",
      result: {
        status: "admitted",
        receipt: {
          scope: { identity, clientId: "client-a", submissionId: "sequence-one" },
          admissionSequence: "1",
          state: "queued",
        },
      },
    });
    if (!first.admitted) throw new Error("admission did not return its runtime tools out of band");
    expect(first.response && new TextDecoder().decode(first.response)).not.toMatch(
      /tools|workspace|secret/iu,
    );

    const duplicate = await submit(request("rpc-two", "sequence-one", "Update the notes"));
    expect(statusOf(duplicate.response, "rpc-two")).toBe("admitted");
    expect(duplicate.admitted).toBe(first.admitted);
    expect(await journal.lastSequence()).toBe("1");
    const rotated = createClientSubmitHandler({
      runtime: executionOwner,
      trusted: {
        ...trusted,
        execution: { ...execution, profileId: "profile-b" },
      },
    });
    const replayAfterSelectionChange = await rotated(
      request("rpc-replay-old", "sequence-one", "Update the notes"),
    );
    expect(statusOf(replayAfterSelectionChange.response, "rpc-replay-old")).toBe("admitted");
    expect(replayAfterSelectionChange.admitted).toBe(first.admitted);
    expect(
      statusOf(
        (await rotated(request("rpc-stale-new", "new-sequence", "Not admitted"))).response,
        "rpc-stale-new",
      ),
    ).toBe("conflict");

    const changed = await submit(request("rpc-changed", "sequence-one", "Different payload"));
    expect(statusOf(changed.response, "rpc-changed")).toBe("conflict");
    expect(changed.admitted).toBeUndefined();
    expect(await journal.lastSequence()).toBe("1");

    const otherClient = createClientSubmitHandler({
      runtime: runtime(journal),
      trusted: { identity, clientId: "client-b", execution },
    });
    const independent = await otherClient(request("rpc-other", "sequence-one", "Update the notes"));
    expect(statusOf(independent.response, "rpc-other")).toBe("admitted");
    expect(independent.admitted).toBeDefined();
    expect(await journal.lastSequence()).toBe("2");

    const queue = await journal.readSubmission({
      identity,
      clientId: "client-a",
      submissionId: "sequence-one",
    });
    if (!queue?.queue) throw new Error("missing queued receipt");
    // Explicit start is required before managed tools can record an effect.
    await journal.transitionQueue({
      scope: queue.scope,
      expectedVersion: queue.queue.version,
      state: "running",
    });
    const tools = first.admitted.tools;
    const read = await tools.read({ callId: "read-notes", path: "allowed/notes.txt" });
    expect(read).toMatchObject({ status: "completed", operation: "read", text: "original\n" });
    if (read.status !== "completed" || read.operation !== "read") {
      throw new Error("bounded file read did not complete");
    }
    expect(await tools.read({ callId: "read-notes", path: "allowed/notes.txt" })).toMatchObject({
      status: "reconcile",
      reason: "prior-effect",
    });
    userApprovedEdit = true;
    const edit = await tools.edit({
      callId: "edit-notes",
      path: "allowed/notes.txt",
      expectedRevision: read.revision,
      replacement: "approved update\n",
    });
    expect(edit).toMatchObject({ status: "completed", operation: "edit" });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      callId: "edit-notes",
      journalScope: {
        identity,
        clientId: "client-a",
        submissionId: "sequence-one",
      },
      replacement: "approved update\n",
    });
    expect(readFileSync(file, "utf8")).toBe("approved update\n");

    const sequenceAfterApprovedEdit = await journal.lastSequence();
    const duplicateAfterEffect = await submit(
      request("rpc-three", "sequence-one", "Update the notes"),
    );
    expect(statusOf(duplicateAfterEffect.response, "rpc-three")).toBe("admitted");
    expect(duplicateAfterEffect.admitted).toBe(first.admitted);
    expect(approvals).toHaveLength(1);
    expect(await journal.lastSequence()).toBe(sequenceAfterApprovedEdit);

    // A prompt may name the model role it runs on; the journal carries it for the turn.
    const planned = await submit(
      encodeRpcRequest("client.session.submit", "rpc-plan", {
        sequenceId: "sequence-plan",
        selectionRevision: issueClientSelectionToken({
          identity,
          clientId: "client-a",
          execution,
        }),
        payload: { text: "Plan it", role: "plan" },
      }),
    );
    expect(statusOf(planned.response, "rpc-plan")).toBe("admitted");
    const plannedReceipt = await journal.readSubmission({
      identity,
      clientId: "client-a",
      submissionId: "sequence-plan",
    });
    expect(plannedReceipt?.queue?.enqueue.references["turnRole"]).toBe("plan");

    await journal.close();
    journal = await openJournal(databasePath);
    const recovered = await createClientSubmitHandler({ runtime: runtime(journal), trusted })(
      request("rpc-recovered", "sequence-one", "Update the notes"),
    );
    expect(statusOf(recovered.response, "rpc-recovered")).toBe("reconciliation-required");
    expect(recovered.admitted).toBeUndefined();
    expect(approvals).toHaveLength(1);
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("distinct profiles with equal revisions cannot cross-admit", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-equal-profile-revisions-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: root,
      profiles: profiles(),
      journal,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    const a = { identity, clientId: "client-a", execution };
    const b = { ...a, execution: { ...execution, profileId: "profile-b" } };
    const tokenA = issueClientSelectionToken(a);
    const tokenB = issueClientSelectionToken(b);
    expect(tokenA).not.toBe(tokenB);
    expect(a.execution.configRevision).toBe(b.execution.configRevision);
    const first = await createClientSubmitHandler({ runtime, trusted: a })(
      request(1, "a", "A", tokenA),
    );
    expect(statusOf(first.response, 1)).toBe("admitted");
    const selectedB = createClientSubmitHandler({ runtime, trusted: b });
    expect(statusOf((await selectedB(request(2, "late-a", "A", tokenA))).response, 2)).toBe(
      "conflict",
    );
    const retry = await selectedB(request(3, "a", "A", tokenA));
    expect(retry.admitted).toBe(first.admitted);
    const permitted = await selectedB(request(4, "b", "B", tokenB));
    expect(statusOf(permitted.response, 4)).toBe("admitted");
    expect(permitted.admitted?.admission.profileId).toBe("profile-b");
    expect(await journal.lastSequence()).toBe("2");
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
