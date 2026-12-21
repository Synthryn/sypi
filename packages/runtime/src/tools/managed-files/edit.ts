import type { createWriteOperations } from "./write.ts";
import type { ManagedFileContext } from "./context.ts";
import { redactStructured } from "../../redaction/structured.ts";
import {
  type EditFormat,
  runEditFormat,
  runEditGuards,
  runEditOptions,
} from "../edit-formats/index.ts";
import { resolveEdit } from "../edit-formats/resolve.ts";
import {
  type FileSnapshot,
  type ManagedFileApprovalRequest,
  type ManagedFileExecution,
  type ManagedFileToolResult,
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
import type { JournalScope } from "../../storage/journal.ts";
import { generatedVerdict } from "./generated.ts";
import { noteEdited, noteSeenAll, seenKey, unseenChange } from "./seen.ts";
import { readSnapshot } from "./snapshot.ts";
import {
  cancelIntent,
  finish,
  inputJournalIntent,
  operationIdentity,
  priorEffect,
} from "./intent.ts";

/** Unchanged lines kept on each side of a saved edit diff. */
const DIFF_CONTEXT = 3;

/** Unchanged lines `from..from+count` as unified-diff context lines. */
function contextLines(lines: readonly string[], from: number, count: number): string[] {
  return lines.slice(from, from + count).map((line) => ` ${line}`);
}

export const NO_CHANGE: ManagedFileToolResult = {
  status: "rejected",
  reason: "no change: the file already has exactly this content",
};

interface CheckedText {
  readonly text: string;
  readonly bytes: Buffer;
}

type EditPlan =
  | ManagedFileToolResult
  | { readonly text: CheckedText; readonly notice?: string; readonly unchanged?: true };

/** Everything an edit is checked for before anyone is asked: its new text, no-change, generated and unread-line guards. */
export function planEdit(input: {
  readonly format: EditFormat;
  readonly execution: ManagedFileExecution;
  readonly scope: JournalScope;
  readonly resource: { readonly path: string; readonly relativePath: string };
  readonly current: FileSnapshot | undefined;
  readonly expectedRevision: string;
  readonly payload: string;
}): EditPlan {
  const { format, execution, scope, resource, current, payload } = input;
  const guards = runEditGuards(execution.runId);
  let text: CheckedText;
  try {
    if (format === "whole") text = checkText(payload);
    else {
      if (!current) return { status: "rejected", reason: "the file could not be read" };
      const resolved = resolveEdit({
        format,
        current: current.bytes,
        currentRevision: current.revision,
        expectedRevision: input.expectedRevision,
        payload,
        options: runEditOptions(execution.runId),
      });
      if (resolved.status !== "resolved") return resolved;
      text = checkText(resolved.text);
    }
  } catch {
    return { status: "rejected", reason: "the edited file is too large or not valid text" };
  }
  const oldText = current?.bytes.toString("utf8");
  if (current && text.bytes.equals(current.bytes)) return { text, unchanged: true };
  let notice: string | undefined;
  const generated = generatedVerdict(guards, resource.path, resource.relativePath, oldText);
  if (generated) {
    if (generated.block) return { status: "rejected", reason: `refused: ${generated.notice}` };
    notice = generated.notice;
  }
  if (guards.requireRead && format !== "whole" && current && oldText !== undefined) {
    const unseen = unseenChange(
      seenKey(scope.identity.sessionId, resource.path),
      current.revision,
      oldText,
      text.text,
    );
    if (unseen !== undefined) return { status: "rejected", reason: unseen };
  }
  return notice === undefined ? { text } : { text, notice };
}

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
    const denied = ctx.deniedRefusal(resource.path);
    if (denied) return denied;
    const envRefused = await ctx.envFileRefusal(resource.path);
    if (envRefused) return envRefused;
    const expectedRevision = args["expectedRevision"];
    if (typeof expectedRevision !== "string" || !REVISION.test(expectedRevision)) {
      throw new TypeError("expected revision must be a SHA-256 file revision");
    }
    const format = runEditFormat(execution.runId);
    const payload = args["replacement"];
    if (typeof payload !== "string") throw new TypeError("replacement must be text");
    const grant = grantFor("edit", resource.path, callId);
    if (!grant) return { status: "denied", reason: "policy" } as const;
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    const identity = await identifyResource(root, resource.path);
    if (await revoked(grant.id)) return { status: "denied", reason: "revoked" } as const;
    let current: FileSnapshot | undefined;
    try {
      current = await readSnapshot(root, resource.path);
    } catch {
      // A whole-file edit of a file that cannot be read fails at its own checks below.
    }
    const plan = planEdit({
      format,
      execution,
      scope,
      resource,
      current,
      expectedRevision,
      payload,
    });
    if ("status" in plan) return plan;
    // Nothing to change: answer before anyone is asked, unless this call id is already journaled
    // (a replay must reach the journal, which refuses or reports it).
    if (
      plan.unchanged &&
      !(await options.journal.readSubmission(scope))?.effects.some(
        (effect) => effect.effectId === callId,
      )
    ) {
      return NO_CHANGE;
    }
    const { notice } = plan;
    const replacement = plan.text;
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
          const sessionKey = seenKey(scope.identity.sessionId, resource.path);
          if (format === "whole") noteSeenAll(sessionKey, replaced.revision);
          else
            noteEdited(
              sessionKey,
              latest.revision,
              replaced.revision,
              latest.bytes.toString("utf8"),
              final.text,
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
            // Unchanged lines around the change, so a card can show where it sits; the file's trailing newline is no line.
            const ctxBefore = Math.min(DIFF_CONTEXT, prefix);
            const trailing = newLines.length - newEnd - (final.text.endsWith("\n") ? 1 : 0);
            const ctxAfter = Math.max(0, Math.min(DIFF_CONTEXT, trailing));
            const start = prefix - ctxBefore;
            const diff = [
              `--- ${resource.relativePath}`,
              `+++ ${resource.relativePath}`,
              `@@ -${start + 1},${ctxBefore + removed + ctxAfter} +${start + 1},${ctxBefore + added + ctxAfter} @@`,
              ...contextLines(safeNewLines, start, ctxBefore),
              ...safeOldLines.slice(prefix, oldEnd).map((line) => `-${line}`),
              ...safeNewLines.slice(prefix, newEnd).map((line) => `+${line}`),
              ...contextLines(safeNewLines, newEnd, ctxAfter),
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
            ...(notice === undefined ? {} : { notice }),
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
