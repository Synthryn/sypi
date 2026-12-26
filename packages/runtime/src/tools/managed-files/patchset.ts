import type { ControlValue } from "../../../../protocol/src/session-contract.ts";
import { runEditGuards } from "../edit-formats/index.ts";
import { parsePatchSet, type PatchSection } from "../edit-formats/patchset.ts";
import type { ManagedFileContext } from "./context.ts";
import { NO_CHANGE, planEdit } from "./edit.ts";
import { generatedVerdict } from "./generated.ts";
import { digest, filePath, nonEmptyText, targetExists, validateCall } from "./identity.ts";
import { cancelIntent, finish, priorEffect } from "./intent.ts";
import { readSnapshot } from "./snapshot.ts";
import type { FileSnapshot, ManagedFileToolResult } from "./types.ts";

type Step = {
  readonly section: Exclude<PatchSection, { op: "delete" }>;
  readonly callId: string;
  readonly path: string;
  readonly revision?: string;
};

const locate = (root: string, path: string): { path: string; relativePath: string } | undefined => {
  try {
    return filePath(root, path);
  } catch {
    return undefined;
  }
};

const rejected = (reason: string): ManagedFileToolResult => ({ status: "rejected", reason });

const failure = (path: string, result: ManagedFileToolResult): ManagedFileToolResult =>
  result.status === "rejected" ? { ...result, reason: `${path}: ${result.reason}` } : result;

const describe = (result: ManagedFileToolResult): string =>
  result.status === "rejected"
    ? result.reason
    : result.status === "denied"
      ? `denied (${result.reason})`
      : result.status === "stale"
        ? "the file changed since it was checked"
        : result.status;

/**
 * The patch-set edit: one call that adds and updates several files. Every file is checked first
 * (nothing is applied if any is refused); then each is applied through the single-file edit or
 * write, so each asks for its own approval, and the first one that does not complete stops the rest.
 */
export function createPatchSetOperation(
  ctx: ManagedFileContext,
  operations: {
    readonly edit: (input: {
      readonly callId: string;
      readonly path: string;
      readonly expectedRevision: string;
      readonly replacement: string;
    }) => Promise<ManagedFileToolResult>;
    readonly write?: (input: {
      readonly callId: string;
      readonly path: string;
      readonly mode: "create";
      readonly expectedRevision: null;
      readonly content: string;
    }) => Promise<ManagedFileToolResult>;
  },
) {
  const { options, root, execution, scope, grantFor, withCall } = ctx;
  return async (untrustedInput: {
    readonly callId: string;
    readonly path: string;
    readonly expectedRevision: string;
    readonly replacement: string;
  }): Promise<ManagedFileToolResult> => {
    const args = validateCall(untrustedInput, [
      "callId",
      "path",
      "expectedRevision",
      "replacement",
    ]);
    const callId = nonEmptyText(args["callId"], "tool call id");
    const payload = args["replacement"];
    if (typeof payload !== "string") throw new TypeError("replacement must be text");
    const parsed = parsePatchSet(payload);
    if (!parsed.ok) return rejected(parsed.reason);
    const guards = runEditGuards(execution.runId);
    const steps: Step[] = [];
    const named = new Set<string>();
    for (const [index, section] of parsed.sections.entries()) {
      if (section.op === "delete") {
        return rejected(
          `${section.path}: deleting a file is not available in a patch set; use the command tool, which asks first`,
        );
      }
      const resource = locate(root, section.path);
      if (!resource) return rejected(`${section.path}: not a path inside the workspace`);
      const denied = ctx.deniedRefusal(resource.path);
      if (denied) return failure(section.path, denied);
      const envRefused = await ctx.envFileRefusal(resource.path);
      if (envRefused) return failure(section.path, envRefused);
      if (named.has(resource.path))
        return rejected(`${section.path}: the same file is named twice in one patch`);
      named.add(resource.path);
      const stepId = `${callId}#${index + 1}`;
      if (section.op === "add") {
        if (!operations.write || !grantFor("write", resource.path, stepId))
          return { status: "denied", reason: "policy" };
        if (await targetExists(resource.path)) return rejected(`${section.path}: already exists`);
        const generated = generatedVerdict(guards, resource.path, section.path);
        if (generated?.block)
          return {
            status: "rejected",
            reason: `${section.path}: refused: ${generated.notice}`,
            forbidden: true,
          };
        steps.push({ section, callId: stepId, path: section.path });
        continue;
      }
      if (!grantFor("edit", resource.path, stepId)) return { status: "denied", reason: "policy" };
      let current: FileSnapshot;
      try {
        current = await readSnapshot(root, resource.path);
      } catch {
        return rejected(`${section.path}: the file could not be read`);
      }
      const plan = planEdit({
        format: "patchset",
        execution,
        scope,
        resource,
        current,
        expectedRevision: current.revision,
        payload: section.body,
      });
      if ("status" in plan) return failure(section.path, plan);
      if (plan.unchanged) return failure(section.path, NO_CHANGE);
      steps.push({ section, callId: stepId, path: section.path, revision: current.revision });
    }

    const operation: ControlValue = {
      kind: "managed-file-patchset",
      workspaceRoot: root,
      profileId: execution.profileId,
      runId: execution.runId,
      generation: execution.generation,
      configRevision: execution.configRevision,
      journalRuntimeId: scope.identity.runtimeId,
      journalHistoryId: scope.identity.historyId,
      journalSessionId: scope.identity.sessionId,
      journalClientId: scope.clientId,
      journalSubmissionId: scope.submissionId,
      files: steps.map((step) => ({ op: step.section.op, path: step.path })),
      patchDigest: digest(Buffer.from(payload)),
    };
    const signature = digest(Buffer.from(JSON.stringify({ callId, operation })));
    return withCall(callId, signature, async () => {
      const prior = priorEffect(await options.journal.recordIntent(scope, callId, operation));
      if (prior) return prior;
      const applied: string[] = [];
      const notices: string[] = [];
      let lastRevision = "";
      let stopped: { readonly index: number; readonly result: ManagedFileToolResult } | undefined;
      for (const [index, step] of steps.entries()) {
        const { section } = step;
        const result =
          section.op === "add"
            ? await operations.write?.({
                callId: step.callId,
                path: step.path,
                mode: "create",
                expectedRevision: null,
                content: section.content,
              })
            : await operations.edit({
                callId: step.callId,
                path: step.path,
                expectedRevision: step.revision as string,
                replacement: section.body,
              });
        if (result === undefined) {
          stopped = { index, result: { status: "denied", reason: "policy" } };
          break;
        }
        if (result.status === "reconcile") return result;
        if (
          result.status === "completed" &&
          (result.operation === "edit" || result.operation === "write")
        ) {
          applied.push(
            `${section.op === "add" ? "created" : "updated"} ${step.path} (${result.revision})`,
          );
          lastRevision = result.revision;
          if (result.notice !== undefined) notices.push(result.notice);
          continue;
        }
        stopped = { index, result };
        break;
      }
      if (applied.length === 0 && stopped) {
        const step = steps[stopped.index] as Step;
        return (
          (await cancelIntent(options.journal, scope, callId)) ?? failure(step.path, stopped.result)
        );
      }
      if (!(await finish(options.journal, scope, callId, "completed"))) {
        return { status: "reconcile", reason: "result-unavailable" };
      }
      const rest = stopped ? steps.slice(stopped.index).map((step) => step.path) : [];
      const review = [
        `Applied ${applied.length} of ${steps.length}: ${applied.join("; ")}.`,
        ...(stopped
          ? [
              `Stopped at ${steps[stopped.index]?.path}: ${describe(stopped.result)}. Not applied: ${rest.join(", ")}.`,
            ]
          : []),
      ].join(" ");
      return {
        status: "completed",
        operation: "edit",
        revision: lastRevision,
        review,
        ...(notices.length === 0 ? {} : { notice: notices.join(" ") }),
      };
    });
  };
}
