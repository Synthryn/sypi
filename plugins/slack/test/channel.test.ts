import { afterEach, describe, expect, it } from "vitest";
import {
  ChannelHub,
  openWebSocket,
  type ChannelNotice,
  type ChannelRecord,
} from "../../../packages/runtime/src/plugins/channels.ts";
import { CHANNEL, SlackChannel, type ToHost } from "../src/channel.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { createHarness, ENDPOINT, SETTINGS, type Harness } from "./harness.ts";
import { fakeSocketMode, type FakeSocketMode } from "./socket-server.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const SOCKET = { destinationId: "slack-socket", destinationRevision: "r1" };
const instance = {
  instanceId: "i",
  digest: "d",
  profileId: "p",
  origin: "local:sypi-slack",
  packageId: "slack",
};

interface Rig {
  readonly h: Harness;
  readonly server: FakeSocketMode;
  readonly hub: ChannelHub;
  readonly records: ChannelRecord[];
  readonly delivered: string[];
  readonly decisions: [string, string][];
  readonly errors: unknown[];
  /** What the host asked of the package, in order. */
  readonly notices: ChannelNotice["method"][];
  /** The text the next routed message is answered with. */
  answer: string;
  /** While true a routed message's turn stays open (waiting for an approval) until `finish` runs. */
  hold: boolean;
  finish: (() => void) | undefined;
  settings: Record<string, string>;
}
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) {
    rig.hub.closeInstance("i");
    await rig.server.close();
  }
});

/** The package, the real host-side hub with its real WebSocket, and a fake Socket Mode server between. */
async function startRig(
  options: { socketDestination?: boolean; settings?: Record<string, string> } = {},
) {
  const server = await fakeSocketMode();
  const h = createHarness({
    settings: {
      ...SETTINGS,
      destinations: [
        ...SETTINGS.destinations,
        ...(options.socketDestination === false
          ? []
          : [{ ...SOCKET, method: "POST", url: `${ENDPOINT}/apps.connections.open` }]),
      ],
    },
    routes: { "apps.connections.open": { body: { ok: true, url: server.url } } },
  });
  const toHost: ToHost = (call) =>
    full.hub.handle(instance, {
      jsonrpc: "2.0",
      method: call.method,
      params: { instanceId: "i", channelId: CHANNEL, ...call.params },
    } as never);
  const channel = new SlackChannel(h.host, toHost);
  const failed = (error: unknown) => void full.errors.push(error);
  const notify = (_id: string, notice: ChannelNotice) => {
    full.notices.push(notice.method);
    if (notice.method === "plugin.channel.wake") channel.wake(notice.params).catch(failed);
    else if (notice.method === "plugin.channel.reply") channel.reply(notice.params).catch(failed);
    else if (notice.method === "plugin.channel.approval")
      channel.approval(notice.params).catch(failed);
    else if (notice.params.kind === "message" && notice.params.data)
      channel.receive(notice.params.data);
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
    notices: [],
    answer: "done",
    hold: false,
    finish: undefined,
    settings: options.settings ?? { slackSenders: "U1 U2", slackApprovers: "U1" },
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
// The ack reaches the fake socket on its own path, so it can land after the reply post.
const acked = (r: Rig, envelope: string) =>
  eventually(() =>
    expect(
      JSON.stringify(r.server.received).includes(JSON.stringify({ envelope_id: envelope })),
    ).toBe(true),
  );
const connect = async (r: Rig) => {
  r.hub.attach(instance);
  await eventually(() => expect(r.records.some((entry) => entry.event === "connected")).toBe(true));
};
const dm = (user: string, text: string, over: Record<string, unknown> = {}) => ({
  type: "events_api",
  envelope_id: `e-${text}`,
  payload: {
    event_id: `ev-${text}`,
    event: {
      type: "message",
      channel_type: "im",
      user,
      channel: "D1",
      ts: "1.000001",
      text,
      ...over,
    },
  },
});
const press = (
  r: Rig,
  user: string,
  id: string,
  value: string,
  where: { channel?: string; thread?: string } = {},
) =>
  r.server.push({
    type: "interactive",
    envelope_id: `i-${user}-${id}-${where.channel ?? ""}`,
    payload: {
      type: "block_actions",
      user: { id: user },
      channel: { id: where.channel ?? "D1" },
      ...(where.thread === undefined ? {} : { container: { thread_ts: where.thread } }),
      actions: [{ action_id: id, value }],
    },
  });
const posts = (r: Rig) => r.h.calls("chat.postMessage");

describe("Socket Mode link", () => {
  it("opens the link with the host-signed app call and keeps the ticket address out of the record", async () => {
    const r = await startRig();
    await connect(r);
    const open = r.h.calls("apps.connections.open");
    expect(open).toHaveLength(1);
    expect(open[0]?.destination).toBe("slack-socket");
    expect(open[0]?.body).toBe("");
    expect(JSON.stringify(r.records)).not.toContain("fixture-ticket");
    expect(r.errors).toEqual([]);
  });

  it("says how to set up the app-level token when only the bot destination exists", async () => {
    const r = await startRig({ socketDestination: false });
    const wake = new SlackChannel(r.h.host, () => undefined).wake({
      occurrenceId: "occ",
      remainingMs: 1000,
    });
    await expect(wake).rejects.toThrow(/Connect an HTTP API.*apps\.connections\.open/u);
    expect(r.h.calls("apps.connections.open")).toEqual([]);
  });
});

describe("messages in", () => {
  it("acknowledges an envelope, routes a direct message from an allowed member and replies in the conversation", async () => {
    const r = await startRig();
    await connect(r);
    r.answer = "tests pass & <ok>";
    r.server.push(dm("U1", "run the tests"));
    await eventually(() => expect(posts(r).length === 1).toBe(true));
    await acked(r, "e-run the tests");
    expect(r.server.received).toContainEqual({ envelope_id: "e-run the tests" });
    expect(r.delivered).toEqual(["[via Slack from U1]\nrun the tests"]);
    expect(posts(r)[0]?.params).toMatchObject({
      channel: "D1",
      text: "tests pass &amp; &lt;ok&gt;",
    });
    expect(posts(r)[0]?.params["thread_ts"]).toBeUndefined();
  });

  it("routes a mention without the mention itself and answers in its thread", async () => {
    const r = await startRig();
    await connect(r);
    r.server.push({
      type: "events_api",
      envelope_id: "e2",
      payload: {
        event_id: "ev2",
        event: {
          type: "app_mention",
          user: "U2",
          channel: "C9",
          ts: "5.000002",
          text: "<@UBOT123> build it",
        },
      },
    });
    await eventually(() => expect(posts(r).length === 1).toBe(true));
    expect(r.delivered).toEqual(["[via Slack from U2]\nbuild it"]);
    expect(posts(r)[0]?.params).toMatchObject({ channel: "C9", thread_ts: "5.000002" });
  });

  it("drops a message from a member who is not listed, answering nothing", async () => {
    const r = await startRig();
    await connect(r);
    r.server.push(dm("U9", "do something"));
    await eventually(() => expect(r.records.some((entry) => entry.event === "dropped")).toBe(true));
    await acked(r, "e-do something");
    expect(r.server.received).toContainEqual({ envelope_id: "e-do something" });
    expect(r.delivered).toEqual([]);
    expect(posts(r)).toEqual([]);
    expect(r.records.at(-1)).toMatchObject({ event: "dropped", sender: "U9" });
  });

  it("ignores bots, edits, other event kinds and a repeated event", async () => {
    const r = await startRig();
    await connect(r);
    r.server.push(dm("U1", "from a bot", { bot_id: "B1" }));
    r.server.push(dm("U1", "an edit", { subtype: "message_changed" }));
    r.server.push({
      type: "events_api",
      envelope_id: "e3",
      payload: { event: { type: "reaction_added" } },
    });
    r.server.push({ type: "disconnect", reason: "refresh_requested" });
    r.server.push(dm("U1", "once"));
    r.server.push(dm("U1", "once"));
    // Frames are handled in order: once the last one is delivered, every earlier one was dropped or deduplicated.
    r.server.push(dm("U1", "last"));
    await eventually(() => expect(r.delivered.length >= 2).toBe(true));
    expect(r.delivered).toEqual(["[via Slack from U1]\nonce", "[via Slack from U1]\nlast"]);
  });

  it("delivers nothing when no member is listed", async () => {
    const r = await startRig({ settings: {} });
    // Attaching decides synchronously whether to wake the package; with no listed sender it does not.
    r.hub.attach(instance);
    expect(r.notices).toEqual([]);
    expect(r.server.connections()).toBe(0);
  });

  it("the link ending is reported to the package", async () => {
    const r = await startRig();
    await connect(r);
    r.server.hangUp();
    await eventually(() => expect(r.records.some((entry) => entry.event === "closed")).toBe(true));
    expect(r.records.at(-1)).toMatchObject({ event: "closed", channel: "slack" });
    expect(r.errors).toEqual([]);
  });
});

describe("approvals from Slack", () => {
  it("posts Approve and Deny buttons, and a press from the approver settles the approval once", async () => {
    const r = await startRig();
    await connect(r);
    r.hold = true;
    r.server.push(dm("U1", "write the file"));
    await eventually(() => expect(r.delivered.length === 1).toBe(true));
    expect(
      r.hub.offerApproval({ submissionId: "s1", approvalId: "a1", summary: "create notes.md" }),
    ).toBe(true);
    await eventually(() => expect(posts(r).length === 1).toBe(true));
    const blocks = JSON.parse(posts(r)[0]?.params["blocks"] ?? "[]") as {
      type: string;
      text?: { text: string };
      elements?: { action_id: string; value: string; text: { text: string } }[];
    }[];
    expect(blocks[0]?.text?.text).toContain("create notes.md");
    const buttons = blocks[1]?.elements ?? [];
    expect(buttons.map((b) => [b.action_id, b.text.text])).toEqual([
      ["sypi_approve", "Approve"],
      ["sypi_deny", "Deny"],
    ]);
    const value = buttons[0]?.value ?? "";
    expect(JSON.parse(value)).toEqual(["a1", expect.any(String)]);
    // Not the approver: refused, nothing decided.
    press(r, "U2", "sypi_approve", value);
    await eventually(() =>
      expect(r.records.some((entry) => entry.event === "approval-refused")).toBe(true),
    );
    expect(r.decisions).toEqual([]);
    press(r, "U1", "sypi_approve", value);
    await eventually(() => expect(r.decisions.length === 1).toBe(true));
    expect(r.decisions).toEqual([["a1", "approve"]]);
    // The same button again: the code is spent.
    press(r, "U1", "sypi_approve", value);
    await eventually(() =>
      expect(r.records.filter((entry) => entry.event === "approval-refused").length === 2).toBe(
        true,
      ),
    );
    expect(r.decisions).toHaveLength(1);
    expect(r.records.filter((entry) => entry.event === "approval-answered")).toHaveLength(1);
    r.finish?.();
  });

  it("a forged value, a wrong button or a malformed press settles nothing", async () => {
    const r = await startRig();
    await connect(r);
    r.hold = true;
    r.server.push(dm("U1", "write the file"));
    await eventually(() => expect(r.delivered.length === 1).toBe(true));
    r.hub.offerApproval({ submissionId: "s1", approvalId: "a1", summary: "create notes.md" });
    await eventually(() => expect(posts(r).length === 1).toBe(true));
    const blocks = JSON.parse(posts(r)[0]?.params["blocks"] ?? "[]") as {
      elements?: { value: string }[];
    }[];
    const value = blocks[1]?.elements?.[0]?.value ?? "";
    // Each would deny if it got through; the real Approve behind them is the ordered marker.
    press(r, "U1", "sypi_deny", "not json");
    press(r, "U1", "sypi_deny", JSON.stringify(["a1", "guess"]));
    press(r, "U1", "other_button", value);
    press(r, "U1", "sypi_approve", value);
    await eventually(() => expect(r.decisions.length).toBeGreaterThan(0));
    expect(r.decisions).toEqual([["a1", "approve"]]);
    expect(r.records.filter((entry) => entry.event === "approval-refused")).toHaveLength(1);
    r.finish?.();
  });

  it("takes where a press came from from Slack, not from the button", async () => {
    const r = await startRig();
    await connect(r);
    r.hold = true;
    r.server.push(dm("U1", "write the file"));
    await eventually(() => expect(r.delivered.length === 1).toBe(true));
    r.hub.offerApproval({ submissionId: "s1", approvalId: "a1", summary: "create notes.md" });
    await eventually(() => expect(posts(r).length === 1).toBe(true));
    const blocks = JSON.parse(posts(r)[0]?.params["blocks"] ?? "[]") as {
      elements?: { value: string }[];
    }[];
    const value = blocks[1]?.elements?.[0]?.value ?? "";
    press(r, "U1", "sypi_approve", value, { channel: "C-other" });
    press(r, "U1", "sypi_approve", value, { thread: "9.9" });
    await eventually(() =>
      expect(r.records.filter((entry) => entry.event === "approval-refused").length === 2).toBe(
        true,
      ),
    );
    expect(r.decisions).toEqual([]);
    r.finish?.();
  });

  it("escapes the notification text and shows no buttons for a summary too long to review", async () => {
    const r = await startRig();
    await connect(r);
    r.hold = true;
    r.server.push(dm("U1", "go"));
    await eventually(() => expect(r.delivered.length === 1).toBe(true));
    r.hub.offerApproval({
      submissionId: "s1",
      approvalId: "a1",
      summary: "Run <!channel> <http://x|y>",
    });
    await eventually(() => expect(posts(r).length === 1).toBe(true));
    expect(posts(r)[0]?.params["text"]).toBe(
      "Approval needed: Run &lt;!channel&gt; &lt;http://x|y&gt;",
    );
    const long = "&".repeat(900);
    r.hub.offerApproval({ submissionId: "s1", approvalId: "a2", summary: long });
    await eventually(() => expect(posts(r).length === 2).toBe(true));
    const blocks = JSON.parse(posts(r)[1]?.params["blocks"] ?? "[]") as {
      text?: { text: string };
    }[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.text?.text).toContain("answer on screen");
    expect(JSON.stringify(blocks)).not.toContain("&amp;&amp;");
    r.finish?.();
  });

  it("shows a change as it is, in a block its own text cannot end", async () => {
    const r = await startRig();
    await connect(r);
    r.hold = true;
    r.server.push(dm("U1", "go"));
    await eventually(() => expect(r.delivered.length === 1).toBe(true));
    const summary = "edit a.md\n@@ -1,1 +1,2 @@\n-*old*\n+`````\n+~new~";
    r.hub.offerApproval({ submissionId: "s1", approvalId: "a1", summary });
    await eventually(() => expect(posts(r).length === 1).toBe(true));
    const [block] = JSON.parse(posts(r)[0]?.params["blocks"] ?? "[]") as {
      text: { text: string };
    }[];
    const [, shown = "", ...rest] = block?.text.text.split("```") ?? [];
    expect(shown.replaceAll("\u200b", "")).toBe(`\n${summary}\n`);
    expect(rest).toHaveLength(1);
    r.finish?.();
  });
});

describe("oversized messages", () => {
  it("cuts a long CJK message and a split emoji to what the host accepts", async () => {
    const r = await startRig();
    await connect(r);
    // 3000 CJK characters are 9000 bytes; the surrogate pair straddles the byte limit.
    const body = `${"世".repeat(2730)}\u{1f600}${"世".repeat(300)}\ud83d`;
    r.server.push(dm("U1", body));
    await eventually(() => expect(r.delivered.length === 1).toBe(true));
    const text = r.delivered[0]?.replace(/^\[via Slack from U1\]\n/u, "") ?? "";
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8192);
    expect(text.isWellFormed()).toBe(true);
    expect(text.startsWith("世")).toBe(true);
    expect(r.errors).toEqual([]);
  });
});
