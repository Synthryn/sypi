import { isRecord, oneOf } from "../../protocol/src/value-guards.ts";
import { randomUUID } from "node:crypto";
import { encodeRpcRequest, parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../protocol/src/session-contract.ts";
import type { ContributionMode } from "../../protocol/src/plugin-contribution-contract.ts";
import {
  encodePublicRequest,
  parsePublicResult,
  parsePublicNotification,
  type PublicDecodeContext,
} from "../../protocol/src/public-session-contract.ts";
import {
  type PublicMethod,
  type PublicParams,
  type PublicResult,
} from "../../protocol/src/public-session-methods.ts";
import type { PrivateLocalConnection } from "./local-connection.ts";
import { pluginManagementMethods } from "./plugins.ts";

/** How an admitted plugin command ended, as the runtime reports it after the admission reply. */
export interface CommandOutcome {
  readonly invocationId: string;
  readonly status: "completed" | "cancelled" | "failed" | "unknown";
  readonly reason?: string;
  /** The package's own answer as JSON text, when the runtime carried it. */
  readonly output?: string;
  /** What the person decided about the command's request to keep working: allowed, denied or refused. */
  readonly continuation?: "armed" | "denied" | "refused";
}

const OUTCOME_STATUSES = ["completed", "cancelled", "failed", "unknown"] as const;

/** The outcome a `runtime.command.outcome` frame carries; `undefined` for any other or malformed frame. */
function parseCommandOutcome(frame: Uint8Array): CommandOutcome | undefined {
  const envelope = parseRpcEnvelope(frame);
  if (envelope.kind !== "notification" || envelope.method !== "runtime.command.outcome") return;
  const fields: Record<string, unknown> = isRecord(envelope.params) ? envelope.params : {};
  const { invocationId, status, reason, output, continuation } = fields;
  if (typeof invocationId !== "string" || !oneOf(OUTCOME_STATUSES, status)) return;
  return {
    invocationId,
    status,
    ...(typeof reason === "string" ? { reason } : {}),
    ...(typeof output === "string" ? { output } : {}),
    ...(continuation === "armed" || continuation === "denied" || continuation === "refused"
      ? { continuation }
      : {}),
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

/** A registry read again after it moved mid-read at most this often, and read in at most this many pages. */
const MAX_SNAPSHOT_READS = 3;
const MAX_SNAPSHOT_PAGES = 64;

/** The runtime's refusal a reply to `id` carries, if it is one; its message says what to do. */
function refusalOf(frame: Uint8Array, id: string): Error | undefined {
  try {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind === "response" && envelope.id === id && "error" in envelope)
      return new Error(envelope.error.message);
  } catch {
    // Not an envelope: the schema failure stands.
  }
  return undefined;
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
    const reply = await connection.sendFrame(frame);
    try {
      return parsePublicResult(method, reply, id, undefined, context);
    } catch (cause) {
      // A refusal (a stale configuration, a gone attachment) has no result: report it as itself.
      throw refusalOf(reply, id) ?? cause;
    }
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
  type Replacement = PublicResult<"client.contributions.snapshot">;
  /**
   * The whole registry, read page by page until an empty page ends it. Pages are cut from one
   * read, so a page that names other revisions means the registry moved: read again.
   */
  async function readSnapshot(attachmentId: string): Promise<Replacement> {
    for (let attempt = 0; attempt < MAX_SNAPSHOT_READS; attempt++) {
      const first = await request("client.contributions.snapshot", { attachmentId, richKinds });
      let merged: Replacement = first;
      for (let page = 1; page < MAX_SNAPSHOT_PAGES; page++) {
        const next = await request("client.contributions.snapshot", {
          attachmentId,
          richKinds,
          page,
        });
        const { snapshot } = next;
        if (snapshot.records.length === 0 && snapshot.deliveries.length === 0) return merged;
        if (
          snapshot.registryRevision !== first.snapshot.registryRevision ||
          snapshot.configRevision !== first.snapshot.configRevision
        )
          break;
        merged = {
          snapshot: {
            ...merged.snapshot,
            records: [...merged.snapshot.records, ...snapshot.records],
            deliveries: [...merged.snapshot.deliveries, ...snapshot.deliveries],
          },
          viewBindings: [...merged.viewBindings, ...next.viewBindings],
        };
      }
    }
    throw new Error("the plugin registry kept changing while it was read");
  }
  return {
    ...management,
    contributionSnapshot: readSnapshot,
    async listPluginCommands(attachmentId: string) {
      const { snapshot } = await readSnapshot(attachmentId);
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
      // The runtime may speak (a repair above all) before the subscribe reply is read; those
      // frames are held and handled once the subscription is known, never dropped.
      const early: Uint8Array[] = [];
      // Counts the registry changes heard: a re-read lands only if no later change overtook it.
      let heard = 0;
      const handle = (frame: Uint8Array): void => {
        try {
          const envelope = parseRpcEnvelope(frame);
          if (
            envelope.kind !== "notification" ||
            ![
              "runtime.contributions.changed",
              "runtime.contributions.stale",
              "runtime.session.repair",
            ].includes(envelope.method)
          )
            return;
          const notification = parsePublicNotification(frame, undefined, context);
          if (notification.params.subscriptionId !== subscriptionId) return;
          if (notification.method === "runtime.contributions.changed") {
            heard++;
            listener(notification.params);
          } else if (notification.method === "runtime.contributions.stale") {
            const turn = ++heard;
            // A read that failed because the registry moved was overtaken: the runtime sent the
            // move's notice before the page that showed it, and that notice reads again.
            readSnapshot(params.attachmentId)
              .then((replacement) => (turn === heard ? listener(replacement) : undefined))
              .catch((error: unknown) => (turn === heard ? onError(error) : undefined));
          } else onError(new Error("contribution subscription requires repair"));
        } catch (error) {
          onError(error);
        }
      };
      const remove = connection.onFrame((frame) => {
        if (subscriptionId === undefined) early.push(frame);
        else handle(frame);
      });
      try {
        const subscribed = await request("client.session.subscribe", params);
        subscriptionId = subscribed.subscriptionId;
        for (const frame of early.splice(0)) handle(frame);
        // Subscribe first so the initial replacement cannot miss a registry transition.
        const turn = heard;
        try {
          const initial = await readSnapshot(params.attachmentId);
          if (turn === heard) listener(initial);
        } catch (error) {
          if (turn === heard) throw error;
        }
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
