import { realpathSync } from "node:fs";
import { expect, it } from "vitest";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import { channelJourney, modelReply } from "../../../helpers/channel-journey.ts";
import { eventually } from "../../../helpers/eventually.ts";

// A chat service talks to ordinary sessions only.

type Journey = Awaited<ReturnType<typeof channelJourney>>;

const said = (frame: Record<string, unknown>) => frame["kind"] === "reply";
const inbound = (text: string) => ({ kind: "inbound", sender: "U1", conversation: "D1", text });

async function ask(client: PrivateLocalConnection, method: string, params: ControlObject = {}) {
  const answer = parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `${method}-${Math.random()}`, params)),
  );
  if (answer.kind !== "response" || "error" in answer)
    throw new Error(`${method} failed: ${JSON.stringify(answer)}`);
  return answer.result as ControlObject;
}

const shown = async (client: PrivateLocalConnection) =>
  ((await ask(client, "client.runtime.open"))["session"] as ControlObject)["id"] as string;

/** A window in a private session of the channel's profile, entered after every other window's. */
async function privateWindow(j: Journey) {
  const { client } = await j.connect();
  await ask(client, "client.window.policy.set", { privateSessions: true });
  await ask(client, "client.session.create", { profileId: "profile" });
  return { client, session: await shown(client) };
}

/** The sessions that hold messages, as the window on `client` lists them. */
async function listed(client: PrivateLocalConnection) {
  const query = {
    title: "",
    profileId: null,
    recovery: null,
    view: "all",
    pinnedOnly: false,
    order: "recent",
  };
  const page = await ask(client, "client.session.catalog.page", { query });
  return (page["sessions"] as ControlObject[]).map(
    (row) => (row["identity"] as ControlObject)["sessionId"],
  );
}

/** The model runs a command first, which has to be allowed, and then answers. */
const runs = {
  commands: true,
  respond: (call: number) =>
    call === 1
      ? modelReply({
          type: "tool_use",
          id: "run-1",
          name: "command",
          input: {
            executable: realpathSync(process.execPath),
            argv: ["-e", "0"],
            cwd: ".",
            why: "Run it.",
          },
        })
      : modelReply({ type: "text", text: "Done." }),
};

const jobs = async (client: PrivateLocalConnection) =>
  JSON.stringify((await ask(client, "client.jobs.state"))["jobs"]);

it("a channel message goes to an ordinary session though a private one was entered last", async () => {
  const j = await channelJourney({ respond: () => modelReply({ type: "text", text: "Done." }) });
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    const hidden = await privateWindow(j);
    j.server.push(inbound("hello"));
    expect(await j.server.next(said)).toMatchObject({ text: "Done." });
    expect(await listed(hidden.client)).toEqual([await shown(j.client)]);
  } finally {
    await j.close();
  }
});

it("a channel message is refused when only a private session of its profile is open", async () => {
  const j = await channelJourney({
    launchProfile: true,
    respond: () => modelReply({ type: "text", text: "Done." }),
  });
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    const hidden = await privateWindow(j);
    await j.peer.selectProfile("launch");
    j.server.push(inbound("hello"));
    expect(await j.server.next(said)).toMatchObject({
      text: "SyPi has no open session that takes messages. Open one in SyPi, then send this again.",
    });
    expect(j.calls()).toBe(0);
    expect(await listed(hidden.client)).toEqual([]);
    expect(await j.record((entry) => entry["event"] === "dropped")).toMatchObject({
      detail: "no open session takes messages",
      sender: "U1",
    });
    expect(j.records.map((entry) => entry["event"])).not.toContain("routed");
  } finally {
    await j.close();
  }
});

it("a question of a private session is neither sent to a channel nor answered from one", async () => {
  const j = await channelJourney(runs);
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    const hidden = await privateWindow(j);
    const asked: ControlObject[] = [];
    hidden.client.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.command.approval.pending")
        asked.push(notice.params as ControlObject);
    });
    const { selectionRevision } = await ask(hidden.client, "client.runtime.open");
    await ask(hidden.client, "client.session.submit", {
      sequenceId: "hidden",
      payload: { text: "run it" },
      selectionRevision,
    });
    const approval = await eventually(() => {
      const [first] = asked;
      if (first === undefined) throw new Error("no approval waits");
      return first;
    });
    const answer = {
      kind: "answer",
      sender: "U1",
      conversation: "D1",
      approvalId: approval["approvalId"],
      nonce: "guessed",
      decision: "approve",
    };
    j.server.push(answer);
    expect(await j.record((entry) => entry["event"] === "approval-refused")).toMatchObject({
      detail: "no such waiting approval",
    });
    // The line that says so belongs to the ordinary session.
    await eventually(async () => expect(await jobs(j.client)).toContain("no such waiting"));
    await ask(hidden.client, "client.command.approval.decide", {
      target: {
        approvalId: approval["approvalId"],
        callId: approval["callId"],
        execution: approval["execution"],
        binding: (approval["bindings"] as ControlObject)["decision"],
      },
      decision: "deny",
    });
    await eventually(() => expect(j.calls()).toBe(2));
    expect(j.server.received.filter((frame) => frame["kind"] !== "hello")).toEqual([
      { kind: "reply", conversation: "D1", text: "That answer was not accepted." },
    ]);
  } finally {
    await j.close();
  }
});

it("a channel's record of an offered question does not name the question", async () => {
  const j = await channelJourney(runs);
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push(inbound("run it"));
    const offer = await j.server.next((frame) => frame["kind"] === "offer");
    const record = await j.record((entry) => entry["event"] === "approval-offered");
    expect(JSON.stringify(record)).not.toContain(offer["approvalId"]);
    j.server.push({ ...inbound(""), ...offer, kind: "answer", decision: "deny" });
    expect(await j.server.next((frame) => said(frame) && frame["text"] === "Denied.")).toBeTruthy();
  } finally {
    await j.close();
  }
});
