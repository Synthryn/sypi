import { randomUUID } from "node:crypto";
import { parseRpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import type { PrivateLocalPrincipal } from "../local-service.ts";
import type { createClientSubmitHandler } from "../../sessions/client-submit.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { digest, controlValue, notify } from "./rpc-frames.ts";
import { type SessionContext, CLIENT_ID } from "./runtime-state.ts";
import { appendEvent } from "./session-state.ts";
import type { RuntimeContext } from "./context.ts";

export function installRequestDispatch(ctx: RuntimeContext): void {
  ctx.finishTurn = finishTurn;

  const dispatch = (
    frame: Uint8Array,
    principal: PrivateLocalPrincipal,
    sendFrame: (frame: Uint8Array) => boolean,
    connectionId: string,
  ): Promise<Uint8Array | undefined> => {
    const activity = ctx.clientActivity.get(connectionId);
    if (activity) activity.lastActiveMs = Date.now();
    try {
      const envelope = parseRpcEnvelope(frame);
      // Quit joins admitted dispatches; it must not join its own response.
      if (envelope.kind === "request" && envelope.method === "client.runtime.quit")
        return ctx.dispatchCore(frame, principal, sendFrame, connectionId);
    } catch {
      return ctx.dispatchCore(frame, principal, sendFrame, connectionId);
    }
    let configuration: { profileId: string; before: string; project: string } | undefined;
    if (
      ctx.pluginLifecycleActive &&
      (ctx.portable || ctx.options.pluginRoute?.events.hasConsumers)
    ) {
      try {
        const call = parseRpcEnvelope(frame);
        if (call.kind === "request" && /^client\.(profile|skills|mcp)\./u.test(call.method)) {
          const profileId =
            isRecord(call.params) && typeof call.params["profileId"] === "string"
              ? call.params["profileId"]
              : ctx.windowOf(connectionId).session.profile.id;
          configuration = {
            profileId,
            before: JSON.stringify(ctx.profileCatalog.admit(connectionId, profileId)),
            project: JSON.stringify([
              ctx.skillSettingsStore.read().revision,
              ctx.mcpSettingsStore.read().revision,
            ]),
          };
        }
      } catch {
        /* Invalid input has no committed configuration transition. */
      }
    }
    let release!: () => void;
    const settled = new Promise<void>((resolveSettled) => {
      release = resolveSettled;
    });
    ctx.activeDispatches.add(settled);
    ctx.updateIdle();
    return ctx
      .dispatchCore(frame, principal, sendFrame, connectionId)
      .then((result) => {
        if (configuration) {
          const captured = ctx.profileCatalog.admit(connectionId, configuration.profileId);
          const project = JSON.stringify([
            ctx.skillSettingsStore.read().revision,
            ctx.mcpSettingsStore.read().revision,
          ]);
          const changed = configuration.before !== JSON.stringify(captured);
          if (captured.status === "admitted" && (changed || configuration.project !== project)) {
            ctx.portable?.changed();
            if (!ctx.options.pluginRoute?.events.hasConsumers) return result;
            const folder = ctx.workspaceOf(connectionId).identity;
            const configRevision = `sha256:${digest(
              JSON.stringify([
                configuration.profileId,
                captured.snapshot.revisions,
                captured.snapshot.profile.sections,
                ctx.skillSettingsStore.read().revision,
                folder,
              ]),
            )}`;
            const origin = {
              profileId: configuration.profileId,
              configRevision,
              submissionId: null,
            };
            for (const phase of [
              ...(changed ? ["config.changed" as const] : []),
              ...(configuration.project !== project ? ["project.changed" as const] : []),
            ]) {
              ctx.committedPluginEvents.push({
                origin,
                admittedConfig: controlValue(captured.snapshot) as PluginHostJson,
                workspaceIdentity: folder,
                event: {
                  phase,
                  eventId: randomUUID(),
                  revision: configRevision,
                  outcome: "completed",
                  relatedId: null,
                  subject: { kind: "none" },
                  context:
                    phase === "project.changed"
                      ? {
                          kind: "project",
                          runtimeId: ctx.seed.identity.runtimeId,
                          profileId: configuration.profileId,
                          configRevision,
                          projectId: folder,
                        }
                      : {
                          kind: "configuration",
                          runtimeId: ctx.seed.identity.runtimeId,
                          profileId: configuration.profileId,
                          configRevision,
                        },
                },
              });
            }
            ctx.publishPluginEvents();
          }
        }
        return result;
      })
      .finally(() => {
        ctx.activeDispatches.delete(settled);
        release();
        ctx.updateIdle();
      });
  };
  ctx.dispatch = dispatch;

  function finishTurn(
    current: SessionContext,
    admitted: NonNullable<
      Awaited<ReturnType<ReturnType<typeof createClientSubmitHandler>>>["admitted"]
    >,
    execution: SessionContext["execution"],
    outcome: "completed" | "failed" | "cancelled",
    text: string | undefined,
    sendFrame: (frame: Uint8Array) => boolean,
    connectionId: string,
    outcomeUnknown = false,
  ): void {
    const submissionId = admitted.admission.scope.submissionId;
    appendEvent(
      current,
      {
        kind: "submission.terminal",
        clientId: admitted.admission.scope.clientId,
        submissionId,
        outcome,
      },
      sendFrame,
    );
    appendEvent(current, { kind: "stream.completed", execution }, sendFrame);
    if (outcome === "cancelled")
      ctx.pluginEvent(admitted, "run.stopped", outcomeUnknown ? "unknown" : "cancelled");
    ctx.pluginEvent(admitted, "run.settled", outcomeUnknown ? "unknown" : outcome);
    const nextExecution = Object.freeze({
      profileId: current.profile.id,
      runId: randomUUID(),
      generation: randomUUID(),
      configRevision: `sha256:${digest(current.profile.revision)}`,
    });
    const nextReadyId = `ready-${randomUUID()}`;
    appendEvent(
      current,
      {
        kind: "submission.accepted",
        submissionId: nextReadyId,
        clientId: CLIENT_ID,
        disposition: "started",
        execution: nextExecution,
      },
      sendFrame,
    );
    Object.defineProperty(current, "execution", { value: nextExecution });
    Object.defineProperty(current, "readyId", { value: nextReadyId });
    notify(sendFrame, "runtime.session.terminal", {
      identity: current.identity,
      submissionId,
      execution,
      status: outcome === "cancelled" ? "stopped" : outcome,
      ...(text === undefined ? {} : { text }),
      ...(outcomeUnknown ? { outcomeUnknown: true } : {}),
      snapshot: ctx.snapshotFor(
        current,
        ctx.profileCatalog,
        ctx.views,
        ctx.providers,
        connectionId,
        ctx.pendingApprovalSnapshot(connectionId),
        ctx.activeStopSnapshot(connectionId),
      ),
    });
  }
}
