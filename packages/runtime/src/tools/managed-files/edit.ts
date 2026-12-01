import type { createWriteOperations } from "./write.ts";
import type { ManagedFileContext } from "./context.ts";
import { redactStructured } from "../../redaction/structured.ts";
import { runEditFormat } from "../edit-formats/index.ts";
import { resolveEdit } from "../edit-formats/resolve.ts";
import {
  type FileSnapshot,
  type ManagedFileApprovalRequest,
  type ManagedFileSelected,
} from "./types.ts";
import {
  REVISION,
  RevokedManagedFileError,
  StaleManagedFileError,
  checkText,
  digest,
  filePath,
  identifyResource,
  nonEmptyText,
  resourceLockKey,
  sameResource,
  validateCall,
} from "./identity.ts";
import { readSnapshot } from "./snapshot.ts";
import {
  cancelIntent,
  finish,
  inputJournalIntent,
  operationIdentity,
  priorEffect,
} from "./intent.ts";

export function createEditOperation(
  ctx: ManagedFileContext,
  replace: ReturnType<typeof createWriteOperations>["replace"],
) {
  const {
    options,
    root,
    execution,
    scope,
    grantFor,
    approve,
    revoked,
    hasCurrentAuthority,
    withCall,
    withWriteLock,
  } = ctx;
  const edit = async (untrustedInput: {
    readonly callId: string;
    readonly path: string;
    readonly expectedRevision: string;
    readonly replacement: string;
  }) => {
    const args = validateCall(untrustedInput, [
      "callId",
      "path",
      "expectedRevision",
      "replacement",
    ]);
    const callId = nonEmptyText(args["callId"], "tool call id");
    const resource = filePath(root, args["path"]);
    const expectedRevision = args["expectedRevision"];
    if (typeof expectedRevision !== "string" || !REVISION.test(expectedRevision)) {
      throw new TypeError("expected revision must be a SHA-256 file revision");
    }
    const format = runEditFormat(execution.runId);
    const payload = args["replacement"];
    if (typeof payload !== "string") throw new TypeError("replacement must be text");
    let pending = format === "whole" ? checkText(payload) : undefined;
    const grant = grantFor("edit", resource.path, callId);
    if (!grant) return { status: "denied", reason: "policy" } as const;
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    const identity = await identifyResource(root, resource.path);
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    if (pending === undefined) {
      let current: FileSnapshot;
      try {
        current = await readSnapshot(root, resource.path);
      } catch {
        return { status: "rejected", reason: "the file could not be read" } as const;
      }
      const resolved = resolveEdit({
        format,
        current: current.bytes,
        currentRevision: current.revision,
        expectedRevision,
        payload,
      });
      if (resolved.status !== "resolved") return resolved;
      try {
        pending = checkText(resolved.text);
      } catch {
        return {
          status: "rejected",
          reason: "the edited file is too large or not valid text",
        } as const;
      }
    }
    const replacement = pending;
    const replacementDigest = digest(replacement.bytes);
    const signature = digest(
      Buffer.from(
        JSON.stringify({
          callId,
          workspaceRoot: root,
          resourcePath: resource.path,
          relativePath: resource.relativePath,
          expectedRevision,
          replacementDigest,
          execution,
          journalScope: scope,
          grantId: grant.id,
        }),
      ),
    );
    return withCall(callId, signature, () =>
      withWriteLock(resourceLockKey(identity), async () => {
        if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
        const operation = {
          kind: "managed-file-edit",
          ...operationIdentity({ root, resource, identity, execution, scope, grantId: grant.id }),
          expectedRevision,
          replacementDigest,
        };
        const approvalBinding = digest(Buffer.from(JSON.stringify({ callId, operation })));
        const intent = await inputJournalIntent(options.journal, scope, callId, operation);
        const prior = priorEffect(intent);
        if (prior) return prior;
        if (await revoked(grant.id)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        }
        let snapshot: FileSnapshot;
        try {
          snapshot = await readSnapshot(root, resource.path);
        } catch (error) {
          if (!(await finish(options.journal, scope, callId, "failed"))) {
            return { status: "reconcile", reason: "result-unavailable" };
          }
          throw error;
        }
        if (await revoked(grant.id)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        }
        if (snapshot.revision !== expectedRevision) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "stale",
              revision: snapshot.revision,
            }
          );
        }
        if (!sameResource(snapshot.identity, identity)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "stale",
              revision: snapshot.revision,
            }
          );
        }
        if (await revoked(grant.id)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        }
        const approvalRequest: ManagedFileApprovalRequest = Object.freeze({
          approvalBinding,
          callId,
          execution,
          grantId: grant.id,
          path: resource.relativePath,
          workspaceRoot: root,
          resourcePath: resource.path,
          resourceIdentity: identity,
          journalScope: scope,
          expectedRevision,
          replacement: replacement.text,
        });
        let approval:
          | { readonly approvalId: string; readonly selected?: ManagedFileSelected }
          | undefined;
        try {
          approval = await approve(
            grant.id,
            () => options.owner.requestEdit(approvalRequest),
            () => ({ approvalId: grant.id }),
            approvalBinding,
          );
        } catch {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "approval",
            }
          );
        }
        if (
          !approval ||
          typeof approval.approvalId !== "string" ||
          approval.approvalId.length === 0
        ) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "approval",
            }
          );
        }
        try {
          nonEmptyText(approval.approvalId, "approval id");
        } catch {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "approval",
            }
          );
        }
        if (await revoked(grant.id, approval.approvalId)) {
          return (
            (await cancelIntent(options.journal, scope, callId)) ?? {
              status: "denied",
              reason: "revoked",
            }
          );
        }
        try {
          const latest = await readSnapshot(root, resource.path);
          if (await revoked(grant.id, approval.approvalId)) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          }
          if (!sameResource(latest.identity, identity) || latest.revision !== expectedRevision) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "stale",
                revision: latest.revision,
              }
            );
          }
          const active = async () => !(await revoked(grant.id, approval.approvalId));
          // A hunk-by-hunk review wrote its own text; it is checked like the model's.
          const final =
            approval.selected === undefined
              ? replacement
              : checkText(approval.selected.replacement);
          const replaced = await replace(resource.path, latest, final.bytes, active, () =>
            hasCurrentAuthority(grant.id, approval.approvalId),
          );
          if (options.originalStore && intent.effect) {
            const oldLines = latest.bytes.toString("utf8").split("\n");
            const newLines = final.text.split("\n");
            let prefix = 0;
            while (
              prefix < oldLines.length &&
              prefix < newLines.length &&
              oldLines[prefix] === newLines[prefix]
            )
              prefix++;
            let oldEnd = oldLines.length;
            let newEnd = newLines.length;
            while (
              oldEnd > prefix &&
              newEnd > prefix &&
              oldLines[oldEnd - 1] === newLines[newEnd - 1]
            ) {
              oldEnd--;
              newEnd--;
            }
            const removed = oldEnd - prefix;
            const added = newEnd - prefix;
            // Detect multiline secrets before unchanged delimiters leave the hunk.
            const safeOldLines = redactStructured(latest.bytes.toString("utf8"), {
              preserveLines: true,
            }).value.split("\n");
            const safeNewLines = redactStructured(final.text, {
              preserveLines: true,
            }).value.split("\n");
            const diff = [
              `--- ${resource.relativePath}`,
              `+++ ${resource.relativePath}`,
              `@@ -${prefix + 1},${removed} +${prefix + 1},${added} @@`,
              ...safeOldLines.slice(prefix, oldEnd).map((line) => `-${line}`),
              ...safeNewLines.slice(prefix, newEnd).map((line) => `+${line}`),
            ].join("\n");
            try {
              await options.originalStore.capture(intent.effect, {
                operation,
                result: {
                  status: "completed",
                  operation: "edit",
                  revision: replaced.revision,
                  diff: redactStructured(diff).value,
                  files: [resource.relativePath],
                  added,
                  removed,
                },
              });
            } catch {
              return { status: "reconcile", reason: "result-unavailable" };
            }
          }
          if (!(await finish(options.journal, scope, callId, "completed"))) {
            return { status: "reconcile", reason: "result-unavailable" };
          }
          if (replaced.revokedAfterCommit || !(await active())) {
            return { status: "reconcile", reason: "prior-effect" };
          }
          return {
            status: "completed",
            operation: "edit",
            revision: replaced.revision,
            ...(approval.selected === undefined ? {} : { review: approval.selected.review }),
          } as const;
        } catch (error) {
          if (error instanceof StaleManagedFileError) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "stale",
                revision: error.revision,
              }
            );
          }
          if (
            error instanceof RevokedManagedFileError ||
            (await revoked(grant.id, approval.approvalId))
          ) {
            return (
              (await cancelIntent(options.journal, scope, callId)) ?? {
                status: "denied",
                reason: "revoked",
              }
            );
          }
          if (!(await finish(options.journal, scope, callId, "failed"))) {
            return { status: "reconcile", reason: "result-unavailable" };
          }
          throw error;
        }
      }),
    );
  };

  return edit;
}
