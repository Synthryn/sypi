import { randomUUID } from "node:crypto";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../../../protocol/src/rpc-envelope.ts";
import { issueClientSelectionToken } from "../../../sessions/client-submit.ts";
import { resolveChildWork } from "../../../profiles/child-work.ts";
import { allowsUnattendedPackage, unattendedRunsOf } from "../../../profiles/unattended.ts";
import { takeRefusals } from "../../../sessions/unattended-refusals.ts";
import { controlValue } from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import type { neutralUsage } from "../../../usage/reported.ts";
import type { DispatchRequest } from "./request.ts";

/** What a running package command needs from the connection that invoked it. */
// shortcut: child runs of a submitted turn are not summed; add them when such a turn may delegate.
export function addCall(
  spent: { tokens: number; costUsd: number; unpriced: boolean },
  call: ReturnType<typeof neutralUsage>,
): void {
  spent.tokens += (call.inputTokens ?? 0) + (call.outputTokens ?? 0);
  spent.costUsd += call.costUsd ?? 0;
  spent.unpriced ||= call.costUsd === null;
}

export interface InvokeEnv {
  readonly ctx: RuntimeContext;
  readonly connectionId: string;
  readonly sendFrame: DispatchRequest["sendFrame"];
  readonly captured: Extract<
    ReturnType<RuntimeContext["admitPluginConfig"]>,
    { status: "admitted" }
  >;
  readonly commandSession: RuntimeContext["seed"];
  readonly commandSelection: ReturnType<RuntimeContext["trustedSelection"]>;
  readonly commandSkillSettings: ReturnType<RuntimeContext["skillSettingsStore"]["read"]>;
  readonly commandApprovalSettings: ReturnType<RuntimeContext["commandApprovalOptionsFor"]>;
}
type Route = NonNullable<RuntimeContext["options"]["pluginRoute"]>;
type Invoke = Route["dispatcher"]["invoke"];

/** Runs a package command's model request as a turn of the session and answers with the assistant's text. */
export function packageSubmitter({
  ctx,
  connectionId,
  sendFrame,
  captured,
  commandSession,
  commandSelection,
}: InvokeEnv): Parameters<Invoke>[3] {
  const { packageSubmissions, activeTurns, stopActiveTurn, queue, dispatchCore, views } = ctx;
  const { trustedSelection } = ctx;
  return async (text, signal, instance, scope, role) => {
    if (
      signal.aborted ||
      ctx.windows.get(connectionId)?.session !== commandSession ||
      issueClientSelectionToken(trustedSelection(commandSession, connectionId)) !==
        issueClientSelectionToken(commandSelection)
    )
      throw new Error("Package submission is no longer current");
    const submissionId = randomUUID();
    let settled!: () => void;
    const completed = new Promise<void>((finish) => {
      settled = finish;
    });
    const usage = { tokens: 0, costUsd: 0, unpriced: false };
    packageSubmissions.set(submissionId, {
      usage,
      ...(role === undefined ? {} : { role }),
      settle: settled,
      owner: {
        operationId: scope.operationId,
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
      },
    });
    const cancel = () => {
      void (async () => {
        const active = activeTurns.get(submissionId);
        if (active) {
          await stopActiveTurn(active);
          return;
        }
        const entry = [...queue.values()].find(
          ({ receipt }) => receipt.scope.submissionId === submissionId,
        );
        if (entry) {
          await dispatchCore(
            encodeRpcRequest("client.queue.remove", randomUUID(), {
              scope: controlValue(entry.receipt.scope),
              expectedVersion: entry.receipt.version,
            }),
            "user",
            sendFrame,
            connectionId,
            true,
          );
        }
        settled();
      })().catch(settled);
    };
    try {
      const submitted = await dispatchCore(
        encodeRpcRequest("client.session.submit", submissionId, {
          sequenceId: submissionId,
          selectionRevision: issueClientSelectionToken(
            trustedSelection(commandSession, connectionId),
          ),
          payload: {
            text: `[Package ${instance.package.origin}/${instance.package.id}]\n${text}`,
            // Nobody is at a wake, so it runs unattended only for a package the person listed in the
            // profile; every other wake stays read-only.
            admission:
              connectionId.startsWith("runtime-wake-") &&
              allowsUnattendedPackage(
                unattendedRunsOf(
                  captured.snapshot.profile.sections.pluginConfiguration.values["hostUnattended"],
                ),
                instance.package.origin,
                instance.package.id,
              )
                ? "unattended"
                : "read-only",
          },
        }),
        "user",
        sendFrame,
        connectionId,
        true,
      );
      const result = submitted && parseRpcEnvelope(submitted);
      if (!result || result.kind !== "response" || "error" in result)
        throw new Error("Package model submission was refused");
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      await completed;
      if (
        signal.aborted ||
        views.readSessionView(commandSession.identity, commandSelection.clientId, submissionId)
          ?.status !== "completed"
      )
        throw new Error("Package model submission did not complete");
      const saved = await ctx.journal.conversation.readLatestAssistantText({
        identity: commandSession.identity,
        clientId: commandSelection.clientId,
        submissionId,
        profileId: instance.profileId,
      });
      // Refusals are part of the result rather than left to the model to mention.
      const refused = takeRefusals(submissionId);
      if (!saved && refused.length === 0)
        throw new Error("Package model submission produced no assistant text");
      return { text: [...refused, saved ?? ""].join("\n\n").trim(), usage };
    } finally {
      takeRefusals(submissionId);
      signal.removeEventListener("abort", cancel);
      packageSubmissions.delete(submissionId);
    }
  };
}

/** Runs a package command's delegation or handoff as a child run and answers with its outcome. */
export function packageDelegator({
  ctx,
  connectionId,
  sendFrame,
  captured,
  commandSession,
  commandSelection: selection,
  commandSkillSettings,
  commandApprovalSettings,
}: InvokeEnv): Parameters<Invoke>[4] {
  const { packageDelegations, activeTurns, stopActiveTurn, queue, dispatchCore, views } = ctx;
  return async (request, signal, instance, contributionId) => {
    if (signal.aborted || selection.execution.profileId !== instance.profileId)
      return { value: null, completed: false, retirement: "quiescent" };
    const handoff = "tool" in request ? request : undefined;
    const roleId = handoff ? "" : (request as { roleId: string }).roleId;
    const task = handoff
      ? `[Package ${instance.package.origin}/${instance.package.id}; ${handoff.tool}]\n${JSON.stringify(handoff.input)}`.slice(
          0,
          16384,
        )
      : (request as { task: string }).task;
    const roles = resolveChildWork(
      captured.snapshot.profile.sections.pluginConfiguration.values["hostChildWork"],
    ).roles;
    const role = handoff
      ? { revision: "" }
      : roles.find(
          (candidate) =>
            candidate.roleId === roleId &&
            candidate.origin === instance.package.origin &&
            candidate.packageId === instance.package.id &&
            candidate.contributionId === contributionId,
        );
    if (!role) return { value: null, completed: false, retirement: "quiescent" };
    const submissionId = randomUUID();
    let settle!: () => void;
    const completed = new Promise<void>((finish) => {
      settle = finish;
    });
    packageDelegations.set(submissionId, {
      roleId,
      roleRevision: role.revision,
      session: commandSession,
      selection,
      captured: { profile: captured.snapshot, skillSettings: commandSkillSettings },
      approvalSettings: commandApprovalSettings,
      // A handed-off run lives by its own Stop, not by the command's effect ending.
      signal: handoff ? new AbortController().signal : signal,
      task,
      ...(handoff ? { handoff: { tool: handoff.tool, input: handoff.input } } : {}),
      retirement: "quiescent",
      settle,
      caller: {
        origin: instance.package.origin,
        packageId: instance.package.id,
        contributionId,
      },
    });
    const cancel = () => {
      void (async () => {
        const active = activeTurns.get(submissionId);
        if (active) {
          await stopActiveTurn(active);
          return;
        }
        const entry = [...queue.values()].find(
          ({ receipt }) => receipt.scope.submissionId === submissionId,
        );
        if (entry) {
          const removed = await dispatchCore(
            encodeRpcRequest("client.queue.remove", randomUUID(), {
              scope: controlValue(entry.receipt.scope),
              expectedVersion: entry.receipt.version,
            }),
            "user",
            sendFrame,
            connectionId,
            true,
          );
          const result = removed && parseRpcEnvelope(removed);
          if (result && result.kind === "response" && !("error" in result)) settle();
        }
      })().catch(settle);
    };
    let detached = false;
    try {
      const submitted = await dispatchCore(
        encodeRpcRequest("client.session.submit", submissionId, {
          sequenceId: submissionId,
          selectionRevision: issueClientSelectionToken(selection),
          payload: {
            text: handoff
              ? task
              : `[Package ${instance.package.origin}/${instance.package.id}; delegate ${roleId}]\n${task}`,
          },
        }),
        "user",
        sendFrame,
        connectionId,
        true,
      );
      const result = submitted && parseRpcEnvelope(submitted);
      if (!result || result.kind !== "response" || "error" in result)
        throw new Error("Delegation admission was refused");
      if (handoff) {
        // The run outlives the command: Stop on the run, not the command ending, cancels it.
        detached = true;
        void completed.finally(() => packageDelegations.delete(submissionId));
        return { value: { status: "started" }, completed: true, retirement: "quiescent" };
      }
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      await completed;
      const view = views.readSessionView(commandSession.identity, selection.clientId, submissionId);
      return {
        value: { text: view?.text ?? "" },
        completed: !signal.aborted && view?.status === "completed",
        retirement: packageDelegations.get(submissionId)?.retirement ?? "unknown",
      };
    } catch {
      return {
        value: null,
        completed: false,
        retirement: packageDelegations.get(submissionId)?.retirement ?? "unknown",
      };
    } finally {
      signal.removeEventListener("abort", cancel);
      if (!detached) packageDelegations.delete(submissionId);
    }
  };
}
