import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { parseControlFrame, type ControlObject } from "../../../protocol/src/session-contract.ts";
import { createOriginalStore } from "../artifacts/originals.ts";
import { ORIGINAL_DAY_MS } from "../artifacts/retention.ts";
import { openJournal, type Journal, type JournalScope } from "../storage/journal.ts";
import { createManagedFileTools } from "../tools/managed-files.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

function object(value: unknown): ControlObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("expected text");
  return value;
}

it("persists user pins and settings and reports expired originals to user and model without replay", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-retention-service-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const source = join(workspaceDirectory, "notes.txt");
  writeFileSync(source, "find me");
  const policy = { grants: [{ id: "read", directory: ".", operations: ["read" as const] }] };
  let now = 0;
  const options = {
    stateDirectory,
    workspaceDirectory,
    grants: policy.grants,
    originalRetentionClock: () => now,
  };
  let app = await startPrivateRuntimeApplication(options);
  let connection: PrivateLocalConnection | undefined;
  let journal: Journal | undefined;
  const connect = () =>
    connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "retention-user",
    });
  try {
    connection = await connect();
    let peer = createRemoteProfilePeer(connection);
    const opened = await peer.openWorkspace();
    const projection = object(parseControlFrame(opened.snapshotFrame).value);
    const identity = object(projection["identity"]);
    const scope: JournalScope = {
      identity: {
        runtimeId: text(identity["runtimeId"]),
        historyId: text(identity["historyId"]),
        sessionId: text(identity["sessionId"]),
      },
      clientId: "retention-user",
      submissionId: "ordinary",
    };
    const execution = {
      profileId: opened.runtime.profile.id,
      runId: "retention-run",
      generation: "retention-generation",
      configRevision: "retention-config",
    };
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const args = {
      callId: "search",
      path: "notes.txt",
      query: "find",
      range: { offset: 0, length: 16 },
      maxResults: 2,
    };
    const toolsFor = (currentScope: JournalScope, currentJournal: Journal) =>
      createManagedFileTools({
        root: workspaceDirectory,
        execution,
        scope: currentScope,
        policy,
        owner: {
          requestEdit: async () => undefined,
          isRevoked: () => false,
          isRevokedNow: () => false,
        },
        journal: currentJournal,
        originalStore: createOriginalStore({
          directory: join(stateDirectory, "originals"),
          scope: currentScope,
          journal: currentJournal,
          now: () => now,
        }),
      });
    for (const submissionId of ["ordinary", "pinned"]) {
      const fixtureScope = { ...scope, submissionId };
      await journal.admit({ scope: fixtureScope, payload: { text: "find" } });
      expect(await (await toolsFor(fixtureScope, journal)).search(args)).toMatchObject({
        status: "completed",
        matches: [0],
      });
      expect(await peer.getSessionOriginal?.(submissionId, "search")).toMatchObject({
        status: "available",
      });
    }
    expect(await peer.pinSessionOriginal?.("pinned", "search", true)).toMatchObject({
      status: "pinned",
    });
    expect(await peer.getOriginalRetentionSettings?.()).toEqual({ revision: 0, retentionDays: 7 });
    expect(await peer.setOriginalRetentionSettings?.(0, 8)).toMatchObject({
      status: "updated",
      revision: 1,
      retentionDays: 8,
    });
    expect(await peer.setOriginalRetentionSettings?.(0, 1)).toMatchObject({
      status: "conflict",
      revision: 1,
      retentionDays: 8,
    });
    await journal.close();
    journal = undefined;
    await connection.close();
    connection = undefined;
    await app.close();
    now = 7 * ORIGINAL_DAY_MS;
    app = await startPrivateRuntimeApplication(options);
    connection = await connect();
    peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    expect(await peer.getOriginalRetentionSettings?.()).toEqual({ revision: 1, retentionDays: 8 });
    expect(await peer.getSessionOriginal?.("ordinary", "search")).toMatchObject({
      status: "available",
    });
    expect(await peer.getSessionOriginalLifetime?.("pinned", "search")).toMatchObject({
      status: "available",
      pinned: true,
    });
    await connection.close();
    connection = undefined;
    await app.close();
    now = 8 * ORIGINAL_DAY_MS;
    unlinkSync(source);
    app = await startPrivateRuntimeApplication(options);
    connection = await connect();
    peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    expect(await peer.getSessionOriginal?.("ordinary", "search")).toMatchObject({
      status: "expired",
    });
    expect(await peer.getSessionOriginalRange?.("ordinary", "search", 0, 16)).toMatchObject({
      status: "expired",
    });
    expect(await peer.pinSessionOriginal?.("ordinary", "search", true)).toMatchObject({
      status: "expired",
    });
    expect(await peer.getSessionOriginal?.("pinned", "search")).toMatchObject({
      status: "available",
    });
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    expect(await (await toolsFor(scope, journal)).search(args)).toEqual({ status: "expired" });
    expect(
      await (await toolsFor({ ...scope, submissionId: "pinned" }, journal)).search(args),
    ).toMatchObject({ status: "completed", matches: [0] });
    expect(await journal.readSubmission(scope)).toMatchObject({
      effects: [{ outcome: "completed" }],
    });
    expect(await peer.pinSessionOriginal?.("pinned", "search", false)).toMatchObject({
      status: "unpinned",
    });
    expect(
      parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest("client.file.grant.revoke", "revoke", { grantId: "read" }),
        ),
      ),
    ).toMatchObject({ result: { revoked: true } });
    expect(await peer.getSessionOriginal?.("ordinary", "search")).toMatchObject({
      status: "unavailable",
    });
  } finally {
    await journal?.close();
    await connection?.close();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
