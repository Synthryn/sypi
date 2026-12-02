import { expect } from "vitest";
import {
  ChannelHub,
  type ChannelDelivery,
  type ChannelFrame,
  type ChannelNotice,
  type ChannelRecord,
  type ChannelSocket,
} from "../../../../packages/runtime/src/plugins/channels.ts";

const instance = {
  instanceId: "i1",
  digest: "d",
  profileId: "p1",
  origin: "local:chat",
  packageId: "chat",
};
const declared = [{ id: "chat", label: "Chat", hosts: ["*.chat.example", "127.0.0.1"] }];

class FakeSocket implements ChannelSocket {
  readonly sent: string[] = [];
  closed = false;
  handlers: Parameters<ChannelSocket["listen"]>[0] | undefined;
  readonly url: URL;
  constructor(url: URL) {
    this.url = url;
  }
  listen(handlers: Parameters<ChannelSocket["listen"]>[0]) {
    this.handlers = handlers;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

interface Harness {
  readonly hub: ChannelHub;
  readonly notices: ChannelNotice[];
  readonly records: ChannelRecord[];
  /** The records that would get a line in the Jobs tray. */
  readonly tray: ChannelRecord[];
  readonly deliveries: ChannelDelivery[];
  readonly decisions: [string, string][];
  readonly sockets: FakeSocket[];
  tick(ms: number): number;
  finish(text: string | undefined): void;
  setSubmission(id: string): string;
  setSettle(value: boolean | Error): boolean | Error;
  setHosted(value: boolean): boolean;
}

function harness(
  settings: Record<string, string> = { chatSenders: "U1 U2", chatApprovers: "U1" },
  loopbackDevelopment = true,
) {
  let hosted = true;
  let now = 1_000_000;
  const notices: ChannelNotice[] = [];
  const records: ChannelRecord[] = [];
  const tray: ChannelRecord[] = [];
  const deliveries: ChannelDelivery[] = [];
  const decisions: [string, string][] = [];
  const sockets: FakeSocket[] = [];
  let release: ((text: string | undefined) => void) | undefined;
  let submission = "s1";
  let settle: boolean | Error = true;
  const hub = new ChannelHub({
    now: () => now,
    declared: () => (hosted ? declared : []),
    redact: (text) => text.replaceAll("sk-secret", "[redacted]"),
    loopbackDevelopment,
    settings: () => settings,
    deliver: (input, started) => {
      deliveries.push(input);
      started(submission);
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    decide: (id, decision) => {
      decisions.push([id, decision]);
      return settle instanceof Error ? Promise.reject(settle) : Promise.resolve(settle);
    },
    notify: (_id, notice) => notices.push(notice),
    occurrence: () => "occ",
    record: (entry, listed) => {
      records.push(entry);
      if (listed) tray.push(entry);
    },
    open: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
  });
  return {
    hub,
    notices,
    records,
    tray,
    deliveries,
    decisions,
    sockets,
    tick: (ms: number) => (now += ms),
    finish: (text: string | undefined) => release?.(text),
    setSubmission: (id: string) => (submission = id),
    setSettle: (value: boolean | Error) => (settle = value),
    setHosted: (value: boolean) => (hosted = value),
  };
}
const inbound = (sender: string, text = "hello", channel = "chat"): ChannelFrame => ({
  jsonrpc: "2.0",
  method: "plugin.channel.inbound",
  params: { instanceId: "i1", channelId: channel, sender, conversation: "D1", text },
});
const answer = (
  over: Partial<Extract<ChannelFrame, { method: "plugin.channel.answer" }>["params"]> = {},
): ChannelFrame => ({
  jsonrpc: "2.0",
  method: "plugin.channel.answer",
  params: {
    instanceId: "i1",
    channelId: "chat",
    sender: "U1",
    conversation: "D1",
    approvalId: "a1",
    nonce: "x",
    decision: "approve",
    ...over,
  },
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
const offered = (h: Harness) => {
  const notice = h.notices.find((item) => item.method === "plugin.channel.approval");
  if (notice?.method !== "plugin.channel.approval") throw new Error("no offer");
  return notice.params;
};
/** A message from U1 is in flight and an approval of its run is offered. */
async function waiting(h: Harness) {
  h.hub.handle(instance, inbound("U1"));
  await flush();
  expect(
    h.hub.offerApproval({ submissionId: "s1", approvalId: "a1", summary: "Write a.txt" }),
  ).toBe(true);
  return offered(h);
}

const command = (text: string) => `Run ${text}`;
const connectFrame = (url: string): ChannelFrame => ({
  jsonrpc: "2.0",
  method: "plugin.channel.connect",
  params: { instanceId: "i1", channelId: "chat", url },
});

export { answer, command, connectFrame, flush, harness, inbound, instance, offered, waiting };
