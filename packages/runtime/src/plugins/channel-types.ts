import type { PluginHostNotification } from "../../../protocol/src/plugin-host-contract.ts";
import type { PluginManifestChannel } from "../../../protocol/src/schemas/plugin-manifest.ts";

type Notice<M extends PluginHostNotification["method"]> = Extract<
  PluginHostNotification,
  { method: M }
>["params"];
type FromPlugin = Extract<
  PluginHostNotification,
  {
    method:
      | "plugin.channel.connect"
      | "plugin.channel.send"
      | "plugin.channel.close"
      | "plugin.channel.inbound"
      | "plugin.channel.answer";
  }
>;
/** What a package sends about its channel; the instance is the one that sent it. */
export type ChannelFrame = FromPlugin;
/** What the host tells a package about its channel, without the instance id the host fills in. */
export type ChannelNotice =
  | { method: "plugin.channel.event"; params: Omit<Notice<"plugin.channel.event">, "instanceId"> }
  | { method: "plugin.channel.wake"; params: Omit<Notice<"plugin.channel.wake">, "instanceId"> }
  | { method: "plugin.channel.reply"; params: Omit<Notice<"plugin.channel.reply">, "instanceId"> }
  | {
      method: "plugin.channel.approval";
      params: Omit<Notice<"plugin.channel.approval">, "instanceId">;
    };

export interface ChannelInstance {
  readonly instanceId: string;
  readonly digest: string;
  readonly profileId: string;
  readonly origin: string;
  readonly packageId: string;
}

/** One thing the channel surface did, for the person to read: never a message text, token or address. */
export interface ChannelRecord {
  readonly at: number;
  readonly profileId: string;
  readonly package: string;
  readonly channel: string;
  readonly sender?: string;
  readonly event:
    | "connected"
    | "closed"
    | "connect-refused"
    | "dropped"
    | "routed"
    | "approval-offered"
    | "approval-answered"
    | "approval-refused";
  readonly detail: string;
}

/** Records one entry of {@link ChannelRecord} for the instance's channel. */
export type ChannelNote = (
  instance: ChannelInstance,
  channel: string,
  event: ChannelRecord["event"],
  detail: string,
  sender?: string,
) => void;

/** The far end of the host's outbound connection (the platform WebSocket, or a test's). */
export interface ChannelSocket {
  send(data: string): void;
  close(): void;
  /** Registers the three things a link can tell: it opened, a text frame came, it ended (with the WebSocket close code, when there is one). */
  listen(handlers: { open(): void; message(data: string): void; close(code?: number): void }): void;
}

export interface ChannelDelivery {
  readonly instance: ChannelInstance;
  readonly channel: string;
  readonly sender: string;
  /** The routed message, marked with where it came from. */
  readonly text: string;
}

export interface ChannelPorts {
  now(): number;
  /** The channels the instance's reviewed manifest declares. */
  declared(instance: ChannelInstance): readonly PluginManifestChannel[];
  /** The profile's package settings for the instance's package, as saved now. */
  settings(instance: ChannelInstance): unknown;
  /** Runs the message as a turn of the instance's profile; `started` names its submission. */
  deliver(
    input: ChannelDelivery,
    started: (submissionId: string) => void,
  ): Promise<string | undefined>;
  /** Answers a waiting approval once, as allow-once or deny; false when it is no longer waiting. */
  decide(approvalId: string, decision: "approve" | "deny"): Promise<boolean>;
  notify(instanceId: string, notice: ChannelNotice): void;
  /** A short-lived effect occurrence the package may use for one wake, reply or offer. */
  occurrence(instanceId: string, ms: number): string | undefined;
  /** `listed` is false for a refusal past the cap: audit it, but add no line to the person's tray. */
  record(entry: ChannelRecord, listed: boolean): void;
  open(url: URL): ChannelSocket;
  /** Takes secrets out of text the host sends into a channel; the same redaction the screen gets. */
  redact(text: string): string;
  /** Development only: a plain `ws:` link to this machine is allowed. Never on in production. */
  readonly loopbackDevelopment: boolean;
}

/** How long an occurrence the host hands a package stays usable. */
export const OCCURRENCE_MS = 60_000;
