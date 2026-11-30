import {
  channelHostAllowed,
  channelKey,
  declaration,
  listed,
  live,
  loopback,
} from "./channel-policy.ts";
import {
  type ChannelInstance,
  type ChannelNote,
  type ChannelPorts,
  type ChannelSocket,
} from "./channel-types.ts";

const MAX_DATA = 32768;
const BACKOFF_MS = [2_000, 10_000, 30_000, 60_000, 120_000];

interface Link {
  readonly socket: ChannelSocket;
  readonly instance: ChannelInstance;
  open: boolean;
}

/** The host's outbound connections for channel packages, with their reconnect backoff. */
export class ChannelLinks {
  private readonly ports: ChannelPorts;
  private readonly note: ChannelNote;
  private readonly wakeChannel: (instance: ChannelInstance, channel: string) => void;
  private readonly links = new Map<string, Link>();
  private readonly retries = new Map<
    string,
    { attempts: number; timer?: NodeJS.Timeout | undefined }
  >();

  constructor(
    ports: ChannelPorts,
    note: ChannelNote,
    wakeChannel: (instance: ChannelInstance, channel: string) => void,
  ) {
    this.ports = ports;
    this.note = note;
    this.wakeChannel = wakeChannel;
  }

  /** Whether the channel has a link, open or still connecting. */
  has(instance: ChannelInstance, channel: string): boolean {
    return this.links.has(channelKey(instance, channel));
  }

  /** A frame the package asked to send over its link; a channel no longer allowed ends the link. */
  send(instance: ChannelInstance, channel: string, data: string): void {
    const key = channelKey(instance, channel);
    const link = this.links.get(key);
    if (!live(this.ports, instance, channel)) this.drop(key);
    else if (link?.open) link.socket.send(data);
  }

  close(instance: ChannelInstance, channel: string): void {
    this.drop(channelKey(instance, channel));
  }

  connect(instance: ChannelInstance, channel: string, address: string): void {
    const refuse = (detail: string) => this.note(instance, channel, "connect-refused", detail);
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      refuse("address is not valid");
      return;
    }
    const secure = url.protocol === "wss:";
    if (
      (!secure &&
        !(url.protocol === "ws:" && this.ports.loopbackDevelopment && loopback(url.hostname))) ||
      url.username ||
      url.password
    ) {
      refuse("only wss: addresses without credentials are allowed");
      return;
    }
    const declared = declaration(this.ports, instance, channel);
    if (!declared || !channelHostAllowed(url.hostname, declared.hosts)) {
      refuse(`host ${url.hostname} is not declared by the package`);
      return;
    }
    if (listed(this.ports, instance, channel, "Senders").length === 0) {
      refuse("no sender is allowed for this channel");
      return;
    }
    const key = channelKey(instance, channel);
    this.drop(key);
    const socket = this.ports.open(url);
    const link: Link = { socket, instance, open: false };
    this.links.set(key, link);
    socket.listen({
      open: () => {
        link.open = true;
        this.retries.delete(key);
        this.note(instance, channel, "connected", `connected to ${url.hostname}`);
        this.ports.notify(instance.instanceId, {
          method: "plugin.channel.event",
          params: { channelId: channel, kind: "open" },
        });
      },
      message: (data) => {
        if (this.links.get(key) !== link) return;
        // Revoked, disabled or emptied since the link opened: it ends here, nothing is relayed.
        if (!live(this.ports, instance, channel)) {
          this.drop(key);
          this.note(instance, channel, "closed", "channel is no longer allowed");
          return;
        }
        if (Buffer.byteLength(data) > MAX_DATA) {
          this.note(instance, channel, "dropped", "a frame over the size limit was discarded");
          return;
        }
        this.ports.notify(instance.instanceId, {
          method: "plugin.channel.event",
          params: { channelId: channel, kind: "message", data },
        });
      },
      close: () => {
        if (this.links.get(key) !== link) return;
        this.links.delete(key);
        this.note(instance, channel, "closed", "connection ended");
        this.ports.notify(instance.instanceId, {
          method: "plugin.channel.event",
          params: { channelId: channel, kind: "closed" },
        });
        this.retry(instance, channel);
      },
    });
  }

  /** The next wake after a backoff; stops after the last step until the package is attached again. */
  private retry(instance: ChannelInstance, channel: string): void {
    const key = channelKey(instance, channel);
    const state = this.retries.get(key) ?? { attempts: 0 };
    const delay = BACKOFF_MS[state.attempts];
    if (delay === undefined) {
      this.retries.delete(key);
      return;
    }
    clearTimeout(state.timer);
    state.attempts += 1;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (!this.links.has(key)) this.wakeChannel(instance, channel);
    }, delay);
    state.timer.unref();
    this.retries.set(key, state);
  }

  private drop(key: string): void {
    const link = this.links.get(key);
    if (!link) return;
    this.links.delete(key);
    link.socket.close();
  }

  /** A package ended: its connections close and its retries stop. */
  closeInstance(instanceId: string): void {
    for (const [key, link] of this.links)
      if (link.instance.instanceId === instanceId) this.drop(key);
    for (const [key, state] of this.retries)
      if (key.startsWith(`${instanceId}\u0000`)) {
        clearTimeout(state.timer);
        this.retries.delete(key);
      }
  }
}
