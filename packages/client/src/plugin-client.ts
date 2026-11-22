import { randomUUID } from "node:crypto";
import { encodeRpcRequest, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../protocol/src/session-contract.ts";
import type { ContributionMode } from "../../protocol/src/plugin-contribution-contract.ts";
import {
  encodePublicRequest,
  parsePublicResult,
  parsePublicNotification,
  type PublicDecodeContext,
  type PublicMethod,
  type PublicParams,
  type PublicResult,
} from "../../protocol/src/public-session-contract.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";
import { pluginManagementMethods } from "./plugins.ts";

/** How an admitted plugin command ended, as the runtime reports it after the admission reply. */
export interface CommandOutcome {
  readonly invocationId: string;
  readonly status: "completed" | "cancelled" | "failed" | "unknown";
  readonly reason?: string;
  /** The package's own answer as JSON text, when the runtime carried it. */
  readonly output?: string;
}

const OUTCOME_STATUSES: readonly string[] = ["completed", "cancelled", "failed", "unknown"];

/** The outcome a `runtime.command.outcome` frame carries; `undefined` for any other or malformed frame. */
export function parseCommandOutcome(frame: Uint8Array): CommandOutcome | undefined {
  const envelope = parseRpcEnvelope(frame);
  if (envelope.kind !== "notification" || envelope.method !== "runtime.command.outcome") return;
  const { invocationId, status, reason, output } = (envelope.params ?? {}) as Record<
    string,
    unknown
  >;
  if (typeof invocationId !== "string" || !OUTCOME_STATUSES.includes(status as string)) return;
  return {
    invocationId,
    status: status as CommandOutcome["status"],
    ...(typeof reason === "string" ? { reason } : {}),
    ...(typeof output === "string" ? { output } : {}),
  };
}

export interface PluginContributionClient {
  invokePluginCommand(
    params: PublicParams<"client.command.invoke">,
  ): Promise<PublicResult<"client.command.invoke">>;
  pluginViewAction(
    params: PublicParams<"client.view.action">,
  ): Promise<PublicResult<"client.view.action">>;
  subscribeContributions(
    params: PublicParams<"client.session.subscribe">,
    listener: (replacement: PublicResult<"client.contributions.snapshot">) => void,
    onError: (error: unknown) => void,
  ): Promise<() => Promise<void>>;
  /** Called when a command the runtime admitted has finished, with how it ended; returns the unsubscribe. */
  onCommandOutcome?(listener: (outcome: CommandOutcome) => void): () => void;
}

/** Uses the already authenticated private connection; never imports executable plugin code. */
export function createPluginClient(
  connection: PrivateLocalConnection,
  mode: ContributionMode,
  richKinds: readonly "table"[] = [],
) {
  const context: PublicDecodeContext = {
    protocol: { major: 1, minor: 1 },
    features: ["plugin.commands.v1", "plugin.contributions.v1"],
    contributionMode: mode,
  };
  async function request<M extends PublicMethod>(
    method: M,
    params: PublicParams<M>,
  ): Promise<PublicResult<M>> {
    const id = randomUUID();
    const frame = encodePublicRequest(method, id, params, undefined, context);
    return parsePublicResult(method, await connection.sendFrame(frame), id, undefined, context);
  }
  const management = pluginManagementMethods(async (method: string, params: ControlObject) => {
    const id = randomUUID();
    const envelope = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, id, params)),
    );
    if (envelope.kind === "response" && envelope.id === id && "error" in envelope)
      throw new Error(envelope.error.message);
    if (envelope.kind !== "response" || envelope.id !== id || !("result" in envelope))
      throw new Error("invalid plugin management response");
    return structuredClone(envelope.result);
  });
  return {
    ...management,
    contributionSnapshot(attachmentId: string) {
      return request("client.contributions.snapshot", { attachmentId, richKinds });
    },
    async listPluginCommands(attachmentId: string) {
      const { snapshot } = await request("client.contributions.snapshot", {
        attachmentId,
        richKinds,
      });
      return snapshot.records.filter(
        (record) => record.state === "eligible" && record.descriptor.kind === "command",
      );
    },
    invokePluginCommand(params: PublicParams<"client.command.invoke">) {
      return request("client.command.invoke", params);
    },
    pluginViewAction(params: PublicParams<"client.view.action">) {
      return request("client.view.action", params);
    },
    onCommandOutcome(listener: (outcome: CommandOutcome) => void) {
      return connection.onFrame((frame) => {
        let outcome: CommandOutcome | undefined;
        try {
          outcome = parseCommandOutcome(frame);
        } catch {
          // A frame that is not a runtime notification is some other reader's.
        }
        if (outcome !== undefined) listener(outcome);
      });
    },
    async subscribeContributions(
      params: PublicParams<"client.session.subscribe">,
      listener: (replacement: PublicResult<"client.contributions.snapshot">) => void,
      onError: (error: unknown) => void,
    ) {
      let subscriptionId: string | undefined;
      const remove = connection.onFrame((frame) => {
        try {
          const envelope = parseRpcEnvelope(frame);
          if (
            envelope.kind !== "notification" ||
            !["runtime.contributions.changed", "runtime.session.repair"].includes(envelope.method)
          )
            return;
          const notification = parsePublicNotification(frame, undefined, context);
          if (notification.params.subscriptionId !== subscriptionId) return;
          if (notification.method === "runtime.contributions.changed")
            listener(notification.params);
          else onError(new Error("contribution subscription requires repair"));
        } catch (error) {
          onError(error);
        }
      });
      try {
        const subscribed = await request("client.session.subscribe", params);
        subscriptionId = subscribed.subscriptionId;
        // Subscribe first so the initial replacement cannot miss a registry transition.
        listener(
          await request("client.contributions.snapshot", {
            attachmentId: params.attachmentId,
            richKinds,
          }),
        );
        return async () => {
          remove();
          await request("client.session.unsubscribe", {
            subscriptionId: subscribed.subscriptionId,
          });
        };
      } catch (error) {
        remove();
        if (subscriptionId) await request("client.session.unsubscribe", { subscriptionId });
        throw error;
      }
    },
  };
}
