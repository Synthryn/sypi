import { setTimeout as delay } from "node:timers/promises";
import { afterEach } from "vitest";
import {
  ChannelHub,
  openWebSocket,
  type ChannelNotice,
  type ChannelRecord,
} from "../../../packages/runtime/src/plugins/channels.ts";
import { CHANNEL, DiscordChannel } from "../src/channel.ts";
import { type ToHost } from "../src/text.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { fakeGateway, type FakeGateway } from "./gateway-server.ts";
import { createHarness, SETTINGS, type Harness } from "./harness.ts";
import { POSTED } from "./fixtures.ts";

export const BOT = "900000000000000001";
export const DM = "400000000000000001";
export const GUILD = "100000000000000001";
export const ROOM = "200000000000000001";
export const instance = {
  instanceId: "i",
  digest: "d",
  profileId: "p",
  origin: "local:sypi-discord",
  packageId: "discord",
};

export interface Rig {
  readonly h: Harness;
  readonly server: FakeGateway;
  readonly hub: ChannelHub;
  readonly records: ChannelRecord[];
  readonly delivered: string[];
  readonly decisions: [string, string][];
  readonly errors: unknown[];
  answer: string;
  hold: boolean;
  finish: (() => void) | undefined;
  settings: Record<string, string>;
}
export const INTERVAL = 60_000;
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) {
    rig.hub.closeInstance("i");
    await rig.server.close();
  }
});

/** The package, the real host-side hub with its real WebSocket, and a fake Gateway between. */
export async function startRig(
  options: { settings?: Record<string, string>; config?: Record<string, unknown> } = {},
) {
  // No beat is due unless a test advances a fake clock: a slow ack must not look like a dead link.
  const server = await fakeGateway(INTERVAL);
  const reply = { body: POSTED };
  const h = createHarness({
    settings: { ...SETTINGS, gateway: server.url, discordApprovers: "111", ...options.config },
    routes: {
      [`POST /channels/${DM}/messages`]: reply,
      [`POST /channels/${ROOM}/messages`]: reply,
      "POST /interactions/i1/tok/callback": { status: 204, body: "" },
    },
  });
  const toHost: ToHost = (call) =>
    full.hub.handle(instance, {
      jsonrpc: "2.0",
      method: call.method,
      params: { instanceId: "i", channelId: CHANNEL, ...call.params },
    } as never);
  const channel = new DiscordChannel(h.host, toHost, { jitter: () => 0.25, settle: () => 0 });
  const failed = (error: unknown) => void full.errors.push(error);
  const notify = (_id: string, notice: ChannelNotice) => {
    if (notice.method === "plugin.channel.wake") channel.wake(notice.params).catch(failed);
    else if (notice.method === "plugin.channel.reply") channel.reply(notice.params).catch(failed);
    else if (notice.method === "plugin.channel.approval")
      channel.approval(notice.params).catch(failed);
    else if (notice.params.kind === "message" && notice.params.data)
      channel.receive(notice.params.data);
    else if (notice.params.kind === "closed") channel.closed(notice.params.code);
  };
  const hosts = manifest.channels.map((entry) => ({
    ...entry,
    hosts: [...entry.hosts, "127.0.0.1"],
  }));
  const full: Rig = {
    h,
    server,
    records: [],
    delivered: [],
    decisions: [],
    errors: [],
    answer: "done",
    hold: false,
    finish: undefined,
    settings: options.settings ?? { discordSenders: "111 222", discordApprovers: "111" },
    hub: new ChannelHub({
      now: Date.now,
      declared: () => hosts,
      settings: () => full.settings,
      deliver: (input, started) => {
        full.delivered.push(input.text);
        started("s1");
        if (!full.hold) return Promise.resolve(full.answer);
        return new Promise<string>((resolve) => {
          full.finish = () => resolve(full.answer);
        });
      },
      decide: (id, decision) => {
        full.decisions.push([id, decision]);
        return Promise.resolve(true);
      },
      notify,
      occurrence: () => "occ",
      record: (entry) => void full.records.push(entry),
      open: openWebSocket,
      redact: (text) => text,
      loopbackDevelopment: true,
    }),
  };
  rigs.push(full);
  return full;
}
export const until = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await delay(10);
  }
  throw new Error(`timed out waiting for ${what}`);
};
export const ready = (seq = 1) => ({
  op: 0,
  t: "READY",
  s: seq,
  d: { session_id: "sess", user: { id: BOT }, resume_gateway_url: "" },
});
export const connect = async (r: Rig) => {
  r.hub.attach(instance);
  await until(() => r.server.received.some((f) => (f as { op: number }).op === 2), "identify");
  r.server.push(ready());
};
let serial = 0;
export const dispatch = (t: string, d: Record<string, unknown>) => ({
  op: 0,
  t,
  s: 10 + ++serial,
  d,
});
export const dm = (user: string, content: string, over: Record<string, unknown> = {}) =>
  dispatch("MESSAGE_CREATE", {
    id: `m-${content}`,
    type: 0,
    channel_id: DM,
    author: { id: user },
    content,
    mentions: [],
    ...over,
  });
export const mention = (user: string, content: string, over: Record<string, unknown> = {}) =>
  dm(user, content, {
    guild_id: GUILD,
    channel_id: ROOM,
    mentions: [{ id: BOT }],
    ...over,
  });
export const pressed = (
  user: string,
  id: string,
  where: { channel?: string; reference?: string } = {},
) =>
  dispatch("INTERACTION_CREATE", {
    type: 3,
    id: "i1",
    token: "tok",
    channel_id: where.channel ?? DM,
    user: { id: user },
    data: { component_type: 2, custom_id: id },
    message: where.reference ? { message_reference: { message_id: where.reference } } : {},
  });
export const press = (r: Rig, ...args: Parameters<typeof pressed>) =>
  r.server.push(pressed(...args));
export const posts = (r: Rig, channel = DM) => r.h.calls(`POST /channels/${channel}/messages`);
export const ops = (r: Rig, op: number) =>
  r.server.received.filter((f) => (f as { op: number }).op === op) as {
    op: number;
    d: Record<string, unknown> | number | null;
  }[];
export const refused = (r: Rig) => r.records.filter((e) => e.event === "approval-refused").length;
export const offer = async (r: Rig, summary: string, approvalId = "a1") => {
  r.hold = true;
  r.server.push(dm("111", "write the file", { id: `m-${approvalId}` }));
  await until(() => r.delivered.length >= 1, "the delivery");
  r.hub.offerApproval({ submissionId: "s1", approvalId, summary });
  await until(() => posts(r).length >= 1, "the offer");
  return posts(r).at(-1)?.body as {
    content: string;
    components?: { components: { custom_id: string; label: string }[] }[];
  };
};
