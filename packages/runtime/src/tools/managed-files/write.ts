import type { ManagedFileContext } from "./context.ts";
import { redactStructured } from "../../redaction/structured.ts";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { ControlObject } from "../../../../protocol/src/session-contract.ts";
import {
  type FileSnapshot,
  type ManagedFileResourceIdentity,
  type ManagedFileToolResult,
  type ManagedFileWriteApproval,
  type ManagedFileWriteApprovalRequest,
} from "./types.ts";
import {
  ChangedManagedFileParentError,
  ExistingManagedFileError,
  REVISION,
  RevokedManagedFileError,
  StaleManagedFileError,
  checkPathComponents,
  checkText,
  digest,
  filePath,
  hasNodeErrorCode,
  identifyParentDirectory,
  identifyResource,
  nonEmptyText,
  pathLockKey,
  resourceLockKey,
  sameResource,
  targetExists,
  validateCall,
} from "./identity.ts";
import { runEditGuards } from "../edit-formats/index.ts";
import { generatedVerdict } from "./generated.ts";
import { noteSeenAll, seenKey } from "./seen.ts";
import { readSnapshot } from "./snapshot.ts";
import { cleanup, finish, priorEffect } from "./intent.ts";

export function createWriteOperations(ctx: ManagedFileContext) {
  const {
    options,
    root,
    execution,
    scope,
    grantFor,
    approve,
    revoked,
    hasCurrentAuthority,
    cancelWrite,
    withCall,
    withWriteLock,
  } = ctx;
  const replace = async (
    path: string,
    snapshot: FileSnapshot,
    bytes: Buffer,
    stillAllowed: () => Promise<boolean>,
    currentAuthority: () => boolean,
  ): Promise<{ readonly revision: string; readonly revokedAfterCommit: boolean }> => {
    // Same-directory rename is atomic where supported; Node has no conditional replace primitive, so an external writer can race the final check.
    const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
    let created = false;
    try {
      await checkPathComponents(root, path);
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      const handle = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        snapshot.mode,
      );
      created = true;
      try {
        // The mode given to open went through the umask; the old file's is kept exactly.
        await handle.chmod(snapshot.mode);
        if (!(await stillAllowed())) throw new RevokedManagedFileError();
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      const latest = await readSnapshot(root, path);
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      if (
        !sameResource(latest.identity, snapshot.identity) ||
        latest.revision !== snapshot.revision
      ) {
        throw new StaleManagedFileError(latest.revision);
      }
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      if (!currentAuthority()) throw new RevokedManagedFileError();
      await rename(temporary, path);
      created = false;
      return { revision: digest(bytes), revokedAfterCommit: !(await stillAllowed()) };
    } finally {
      if (created) await cleanup(temporary);
    }
  };

  const create = async (
    path: string,
    expectedParent: ManagedFileResourceIdentity,
    bytes: Buffer,
    stillAllowed: () => Promise<boolean>,
    currentAuthority: () => boolean,
  ): Promise<{ readonly revision: string; readonly revokedAfterCommit: boolean }> => {
    const parent = dirname(path);
    const temporary = join(parent, `.${basename(path)}.${randomUUID()}.tmp`);
    let temporaryExists = false;
    try {
      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      const parentIdentity = await identifyParentDirectory(root, path);
      if (!sameResource(parentIdentity, expectedParent)) throw new ChangedManagedFileParentError();
      if (await targetExists(path)) throw new ExistingManagedFileError();

      const handle = await open(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        0o666,
      );
      temporaryExists = true;
      try {
        if (!(await stillAllowed())) throw new RevokedManagedFileError();
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }

      if (!(await stillAllowed())) throw new RevokedManagedFileError();
      const latestParent = await identifyParentDirectory(root, path);
      if (!sameResource(latestParent, expectedParent)) throw new ChangedManagedFileParentError();
      if (await targetExists(path)) throw new ExistingManagedFileError();
      if (!currentAuthority()) throw new RevokedManagedFileError();
      try {
        await link(temporary, path);
      } catch (error) {
        if (hasNodeErrorCode(error, "EEXIST")) throw new ExistingManagedFileError();
        throw error;
      }
      await cleanup(temporary);
      temporaryExists = false;
      return { revision: digest(bytes), revokedAfterCommit: !(await stillAllowed()) };
    } finally {
      if (temporaryExists) await cleanup(temporary);
    }
  };

  const write = async (untrustedInput: {
    readonly callId: string;
    readonly path: string;
    readonly mode: "create" | "replace";
    readonly expectedRevision: string | null;
    readonly content: string;
  }): Promise<ManagedFileToolResult> => {
    const args = validateCall(untrustedInput, [
      "callId",
      "path",
      "mode",
      "expectedRevision",
      "content",
    ]);
    const callId = nonEmptyText(args["callId"], "tool call id");
    const resource = filePath(root, args["path"]);
    const denied = ctx.deniedRefusal(resource.path);
    if (denied) return denied;
    const envRefused = await ctx.envFileRefusal(resource.path);
    if (envRefused) return envRefused;
    let mode: "create" | "replace";
    let expectedRevision: string | null;
    if (args["mode"] === "create" && args["expectedRevision"] === null) {
      mode = "create";
      expectedRevision = null;
    } else if (
      args["mode"] === "replace" &&
      typeof args["expectedRevision"] === "string" &&
      REVISION.test(args["expectedRevision"])
    ) {
      mode = "replace";
      expectedRevision = args["expectedRevision"];
    } else {
      throw new TypeError("file write mode and expected revision do not match");
    }
    const content = checkText(args["content"]);
    const grant = grantFor("write", resource.path, callId);
    if (!grant) return { status: "denied", reason: "policy" } as const;
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    const requestWrite = options.owner.requestWrite?.bind(options.owner);
    if (!requestWrite) return { status: "denied", reason: "approval" } as const;
    let lockIdentity: ManagedFileResourceIdentity | undefined;
    if (mode === "replace") {
      if (!(await targetExists(resource.path)))
        return { status: "denied", reason: "missing" } as const;
      lockIdentity = await identifyResource(root, resource.path);
      if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    }
    const writeLockKey =
      lockIdentity === undefined ? pathLockKey(resource.path) : resourceLockKey(lockIdentity);
    const contentDigest = digest(content.bytes);
    const signature = digest(
      Buffer.from(
        JSON.stringify({
          callId,
          workspaceRoot: root,
          resourcePath: resource.path,
          relativePath: resource.relativePath,
          mode,
          expectedRevision,
          contentDigest,
          execution,
          journalScope: scope,
          grantId: grant.id,
        }),
      ),
    );
    return withCall(callId, signature, () =>
      withWriteLock(writeLockKey, async () => {
        if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
        const parentIdentity = await identifyParentDirectory(root, resource.path);
        if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
        let snapshot: FileSnapshot | undefined;

        const operation: ControlObject = {
          kind: "managed-file-write",
          workspaceRoot: root,
          resourcePath: resource.path,
          path: resource.relativePath,
          parentDevice: parentIdentity.device,
          parentInode: parentIdentity.inode,
          profileId: execution.profileId,
          runId: execution.runId,
          generation: execution.generation,
          configRevision: execution.configRevision,
          journalRuntimeId: scope.identity.runtimeId,
          journalHistoryId: scope.identity.historyId,
          journalSessionId: scope.identity.sessionId,
          journalClientId: scope.clientId,
          journalSubmissionId: scope.submissionId,
          grantId: grant.id,
          mode,
          expectedRevision,
          contentDigest,
        };
        const intent = await options.journal.recordIntent(scope, callId, operation);
        const prior = priorEffect(intent);
        if (prior) return prior;
        if (await revoked(grant.id))
          return cancelWrite(callId, { status: "denied", reason: "revoked" });

        if (mode === "create") {
          if (await targetExists(resource.path))
            return cancelWrite(callId, { status: "denied", reason: "exists" });
        } else {
          if (!(await targetExists(resource.path)))
            return cancelWrite(callId, { status: "denied", reason: "missing" });
          if (await revoked(grant.id))
            return cancelWrite(callId, { status: "denied", reason: "revoked" });
          if (!lockIdentity) throw new TypeError("replacement target identity is unavailable");
          snapshot = await readSnapshot(root, resource.path);
          // Nothing to change: answer before anyone is asked to approve it.
          if (snapshot.bytes.equals(content.bytes)) {
            return cancelWrite(callId, {
              status: "rejected",
              reason: "no change: the file already has exactly this content",
            });
          }
          if (
            !sameResource(snapshot.identity, lockIdentity) ||
            snapshot.revision !== expectedRevision
          ) {
            return cancelWrite(callId, { status: "stale", revision: snapshot.revision });
          }
        }

        let notice: string | undefined;
        const generated = generatedVerdict(
          runEditGuards(execution.runId),
          resource.path,
          resource.relativePath,
          snapshot?.bytes.toString("utf8"),
        );
        if (generated) {
          notice = generated.notice;
          if (generated.block)
            return cancelWrite(callId, {
              status: "rejected",
              reason: `refused: ${notice}`,
              forbidden: true,
            });
        }

        const approvalBinding = digest(
          Buffer.from(
            JSON.stringify({
              callId,
              operation,
              ...(snapshot === undefined ? {} : { resourceIdentity: snapshot.identity }),
            }),
          ),
        );

        let approvalRequest: ManagedFileWriteApprovalRequest;
        if (mode === "create") {
          approvalRequest = Object.freeze({
            operation: "create",
            approvalBinding,
            callId,
            execution,
            grantId: grant.id,
            path: resource.relativePath,
            workspaceRoot: root,
            resourcePath: resource.path,
            parentIdentity,
            journalScope: scope,
            expectedRevision: null,
            replacement: content.text,
          });
        } else {
          if (!snapshot || typeof expectedRevision !== "string") {
            throw new TypeError("replacement target snapshot is unavailable");
          }
          approvalRequest = Object.freeze({
            operation: "replace",
            approvalBinding,
            callId,
            execution,
            grantId: grant.id,
            path: resource.relativePath,
            workspaceRoot: root,
            resourcePath: resource.path,
            parentIdentity,
            resourceIdentity: snapshot.identity,
            journalScope: scope,
            expectedRevision,
            replacement: content.text,
          });
        }
        let approval: ManagedFileWriteApproval | undefined;
        try {
          approval = await approve(
            grant.id,
            () => requestWrite(approvalRequest),
            () => ({
              approvalId: grant.id,
              approvalBinding,
            }),
            approvalBinding,
          );
        } catch {
          return cancelWrite(callId, { status: "denied", reason: "approval" });
        }
        if (
          !approval ||
          typeof approval.approvalId !== "string" ||
          approval.approvalId.length === 0 ||
          approval.approvalBinding !== approvalBinding
        ) {
          return cancelWrite(callId, { status: "denied", reason: "approval" });
        }
        try {
          nonEmptyText(approval.approvalId, "approval id");
        } catch {
          return cancelWrite(callId, { status: "denied", reason: "approval" });
        }
        if (await revoked(grant.id, approval.approvalId))
          return cancelWrite(callId, { status: "denied", reason: "revoked" });

        const approvalId = approval.approvalId;

        try {
          const latestParent = await identifyParentDirectory(root, resource.path);
          if (!sameResource(latestParent, parentIdentity))
            return cancelWrite(callId, { status: "denied", reason: "approval" });
          if (mode === "create") {
            if (await targetExists(resource.path))
              return cancelWrite(callId, { status: "denied", reason: "exists" });
          } else {
            if (!snapshot) throw new TypeError("replacement target snapshot is unavailable");
            const latest = await readSnapshot(root, resource.path);
            if (
              !sameResource(latest.identity, snapshot.identity) ||
              latest.revision !== expectedRevision
            ) {
              return cancelWrite(callId, { status: "stale", revision: latest.revision });
            }
          }
          const active = async () => !(await revoked(grant.id, approvalId));
          let written: { readonly revision: string; readonly revokedAfterCommit: boolean };
          let writtenText = content.text;
          if (mode === "create") {
            written = await create(resource.path, parentIdentity, content.bytes, active, () =>
              hasCurrentAuthority(grant.id, approvalId),
            );
          } else {
            if (!snapshot) throw new TypeError("replacement target snapshot is unavailable");
            // A hunk-by-hunk review wrote its own text; it is checked like the model's.
            const final =
              approval.selected === undefined ? content : checkText(approval.selected.replacement);
            written = await replace(resource.path, snapshot, final.bytes, active, () =>
              hasCurrentAuthority(grant.id, approvalId),
            );
            writtenText = final.text;
          }
          noteSeenAll(seenKey(scope.identity.sessionId, resource.path), written.revision);
          if (options.originalStore && intent.effect) {
            try {
              await options.originalStore.capture(intent.effect, {
                operation,
                result: {
                  status: "completed",
                  operation: "write",
                  revision: written.revision,
                  content: redactStructured(writtenText, { preserveLines: true }).value,
                },
              });
            } catch {
              return { status: "reconcile", reason: "result-unavailable" };
            }
          }
          if (!(await finish(options.journal, scope, callId, "completed"))) {
            return { status: "reconcile", reason: "result-unavailable" };
          }
          if (written.revokedAfterCommit || !(await active())) {
            return { status: "reconcile", reason: "prior-effect" };
          }
          return {
            status: "completed",
            operation: "write",
            mode,
            revision: written.revision,
            ...(mode === "replace" && approval.selected !== undefined
              ? { review: approval.selected.review }
              : {}),
            ...(notice === undefined ? {} : { notice }),
          } as const;
        } catch (error) {
          if (error instanceof ExistingManagedFileError) {
            return cancelWrite(callId, { status: "denied", reason: "exists" });
          }
          if (error instanceof ChangedManagedFileParentError) {
            return cancelWrite(callId, { status: "denied", reason: "approval" });
          }
          if (error instanceof StaleManagedFileError) {
            return cancelWrite(callId, { status: "stale", revision: error.revision });
          }
          if (error instanceof RevokedManagedFileError || (await revoked(grant.id, approvalId)))
            return cancelWrite(callId, { status: "denied", reason: "revoked" });
          if (!(await finish(options.journal, scope, callId, "failed"))) {
            return { status: "reconcile", reason: "result-unavailable" };
          }
          throw error;
        }
      }),
    );
  };
  return { replace, write };
}
