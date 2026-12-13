import { createOriginalStore, isExpiredOriginal } from "../../artifacts/originals.ts";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { ControlObject } from "../../../../protocol/src/session-contract.ts";
import {
  retainedSearchOriginal,
  retainedWorkspaceSearchOriginal,
  retainedFileReadOriginal,
  retainedFileEditOriginal,
} from "../../tools/managed-files/retained.ts";
import type { SessionContext } from "./runtime-state.ts";
import type { RuntimeContext } from "./context.ts";
import { ownersOfAdmitted } from "./folder-owners.ts";

export function installRetainedOriginals(ctx: RuntimeContext): void {
  const readRetainedOriginal = async (
    submissionId: string,
    effectId: string,
    from: string | { readonly identity: SessionContext["identity"]; readonly profileId: string },
  ) => {
    const captured = typeof from === "string" ? undefined : from;
    const selected = typeof from === "string" ? ctx.windowOf(from).session : ctx.seed;
    const current = () => typeof from !== "string" || ctx.windows.get(from)?.session === selected;
    const profileId = captured?.profileId ?? selected.execution.profileId;
    const submission = await ctx.journal.readUserSubmission(
      captured?.identity ?? selected.identity,
      submissionId,
    );
    if (!submission) return undefined;
    const scope = submission.scope;
    const effect = submission?.effects.find((item) => item.effectId === effectId);
    if (!current() || !effect || (effect.outcome !== "completed" && effect.outcome !== null))
      return undefined;
    const value = await createOriginalStore({
      directory: join(ctx.stateDirectory, "originals"),
      scope,
      journal: ctx.journal,
    }).read(effect);
    if (!current() || value === undefined) return undefined;
    // The original is checked against the folder its run worked in, under that folder's grants.
    const folder = await ownersOfAdmitted(
      ctx,
      (await ctx.journal.readQueue(scope))?.enqueue.frozenSelection,
    ).catch(() => undefined);
    if (!current() || folder === undefined) return undefined;
    const retainedInput = {
      value,
      effect,
      scope,
      profileId: profileId,
      root: realpathSync(folder.workspace.directory),
      policy: ctx.filePolicy,
    };
    const workspace = retainedWorkspaceSearchOriginal(retainedInput);
    if (workspace) {
      const authorities: (() => boolean)[] = [];
      for (const child of submission.effects) {
        if (!child.effectId.startsWith(`${effectId}:file:`) || child.outcome !== "completed")
          continue;
        const childValue = await createOriginalStore({
          directory: join(ctx.stateDirectory, "originals"),
          scope,
          journal: ctx.journal,
        }).read(child);
        if (childValue === undefined) return undefined;
        const source = retainedSearchOriginal({
          ...retainedInput,
          value: childValue,
          effect: child,
        });
        if (!source || source.operation["diagnoseEncoding"] !== true) return undefined;
        const consent = source.operation["grantId"];
        const claim =
          typeof consent === "string" && consent.startsWith("consent:")
            ? await folder.grants.enforcement.retained(
                {
                  profileId,
                  runId: source.operation["runId"] as string,
                  generation: source.operation["generation"] as string,
                  configRevision: source.operation["configRevision"] as string,
                },
                consent,
                { family: "file", operation: "read", path: source.operation["path"] as string },
              )
            : undefined;
        authorities.push(
          () =>
            !ctx.revokedFileGrantIds.has(source.grantId) &&
            (!(typeof consent === "string" && consent.startsWith("consent:")) ||
              claim?.current() === true),
        );
      }
      const isCurrent = () => authorities.every((check) => check());
      if (!current() || !isCurrent()) return undefined;
      return {
        bytes: Buffer.from(JSON.stringify(value), "utf8"),
        origin: workspace,
        reference: { submissionId: scope.submissionId, effectId: effect.effectId },
        selected,
        isCurrent,
        expired: isExpiredOriginal(value),
      };
    }
    const retained =
      retainedSearchOriginal(retainedInput) ??
      retainedFileReadOriginal(retainedInput) ??
      retainedFileEditOriginal(retainedInput);
    const command = retained
      ? undefined
      : folder.commands.retainedOriginal({
          value,
          effect,
          profileId: profileId,
        });
    const retainedId = retained?.operation["grantId"];
    const consentBound = typeof retainedId === "string" && retainedId.startsWith("consent:");
    const consentClaim =
      retained && consentBound
        ? await folder.grants.enforcement.retained(
            {
              profileId: profileId,
              runId: retained.operation["runId"] as string,
              generation: retained.operation["generation"] as string,
              configRevision: retained.operation["configRevision"] as string,
            },
            retained.operation["grantId"] as string,
            {
              family: "file",
              operation: retained.operation["kind"] === "managed-file-edit" ? "edit" : "read",
              path: retained.operation["path"] as string,
            },
          )
        : undefined;
    const origin = retained?.operation ?? command?.operation;
    const isCurrent = retained
      ? () =>
          !ctx.revokedFileGrantIds.has(retained.grantId) &&
          (!consentBound || consentClaim?.current() === true)
      : command?.isCurrent;
    if (!origin || !isCurrent || !isCurrent()) return undefined;
    const bytes = Buffer.from(JSON.stringify(value), "utf8");
    if (!current() || !isCurrent()) return undefined;
    const storedResult =
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as ControlObject)["result"]
        : undefined;
    const capture =
      storedResult && typeof storedResult === "object" && !Array.isArray(storedResult)
        ? (storedResult as ControlObject)
        : undefined;
    return {
      bytes,
      origin,
      reference: { submissionId: scope.submissionId, effectId: effect.effectId },
      selected,
      isCurrent,
      expired: isExpiredOriginal(value),
      ...(capture?.["captureStatus"] === "partial"
        ? {
            captureStatus: "partial",
            storageLimitBytes:
              typeof capture["storageLimitBytes"] === "number"
                ? capture["storageLimitBytes"]
                : null,
          }
        : {}),
    };
  };
  ctx.readRetainedOriginal = readRetainedOriginal;
}
