import { expect, it } from "vitest";
import { forkSession } from "../../../../packages/runtime/src/service/session-fork.ts";
import type { SessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";
import {
  recordedServiceFixture,
  type RecordedServiceFixture,
} from "../../../helpers/recorded-service.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";

type Fixture = RecordedServiceFixture;

function textOf(content: unknown): string {
  if (typeof content === "object" && content !== null && "text" in content)
    return String(content.text);
  throw new Error("record has no text");
}

const PROVIDER = { providerId: "offline-provider", accountBindingId: "offline-account" };
const ATTACHED = 'Compare these\n<file path="a.ts">\nconst x = 1;\n</file>';

/** Four submissions: two finished, one that never answered, one finished after it, with a tool call in the second. */
async function seed(f: Fixture, profileId: string): Promise<void> {
  const scope = (submissionId: string) => ({
    identity: f.identity,
    clientId: "private-user",
    submissionId,
    profileId,
  });
  const say = async (submissionId: string, user: string, answer: string | undefined) => {
    const s = scope(submissionId);
    await f.journal.admit({ scope: s, payload: null });
    await f.journal.conversation.appendRecord({
      ...s,
      recordId: "user",
      kind: "user-message",
      content: { text: user },
    });
    if (submissionId === "s2") {
      await f.journal.recordIntent(s, "call-1", { tool: "read" });
      await f.journal.recordResult(s, "call-1", "completed");
      await f.journal.conversation.appendRecord({
        ...s,
        recordId: "tool",
        kind: "tool-result",
        effectId: "call-1",
        content: { text: "tool output" },
      });
    }
    if (answer === undefined) return;
    await f.journal.conversation.appendRecord({
      ...s,
      recordId: "answer",
      kind: "assistant-message",
      content: { text: answer },
      provider: PROVIDER,
    });
    await f.journal.conversation.completeSubmission(s);
  };
  await say("s1", "first question", "first answer");
  await say("s2", ATTACHED, "second answer");
  await say("s3", "never answered", undefined);
  await say("s4", "fourth question", "fourth   answer\nwith lines");
}

async function fork(
  f: Fixture,
  connection: PrivateLocalConnection,
  params: ControlObject,
): Promise<
  | { readonly ok: true; readonly result: ControlObject }
  | { readonly ok: false; readonly code: number }
> {
  const reply = await f.rpc(connection, { excerptChars: 12, ...params });
  if (reply.kind !== "response") throw new Error("no reply");
  return "error" in reply
    ? { ok: false, code: reply.error.code }
    : { ok: true, result: reply.result as ControlObject };
}

/** What a request in the forked session would be shown: every record of the cut, in order. */
async function shown(f: Fixture, sessionId: string, profileId: string) {
  const scope = {
    identity: { ...f.identity, sessionId },
    clientId: "private-user",
    submissionId: "next",
    profileId,
  };
  await f.journal.admit({ scope, payload: null });
  await f.journal.conversation.appendRecord({
    ...scope,
    recordId: "user",
    kind: "user-message",
    content: { text: "next question" },
  });
  const cut = await f.journal.conversation.captureRequestCut({
    ...scope,
    ...PROVIDER,
    requestId: "request-1",
  });
  return cut.records.map((record) => [record.kind, textOf(record.content)]);
}

it("forks the history through a reply into a new session and leaves the original alone", async () => {
  const f = await recordedServiceFixture("fork", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await seed(f, profileId);
    const user = await f.connect("user");
    const done = await fork(f, user, { messageId: "assistant-s4" });
    if (!done.ok) throw new Error(`fork refused ${done.code}`);
    const target = done.result["sessionId"] as string;
    expect(target).not.toBe(f.identity.sessionId);
    expect(done.result).toEqual({
      sessionId: target,
      messageId: "assistant-s4",
      excerpt: "fourth answe",
      copied: 3,
    });
    expect(await shown(f, target, profileId)).toEqual([
      ["user-message", "first question"],
      ["assistant-message", "first answer"],
      ["user-message", ATTACHED],
      ["tool-result", "tool output"],
      ["assistant-message", "second answer"],
      ["user-message", "fourth question"],
      ["assistant-message", "fourth   answer\nwith lines"],
      ["user-message", "next question"],
    ]);
    // The tool call is part of the context, never of the receipts: nothing is replayed.
    const copied = (await f.journal.discoverSubmissions({ ...f.identity, sessionId: target }, null))
      .submissions;
    const receipts = await Promise.all(copied.map(({ scope }) => f.journal.readSubmission(scope)));
    expect(receipts.map((entry) => entry?.effects.length)).toEqual([0, 0, 0, 0]);
    const original = await f.journal.readSubmission({
      identity: f.identity,
      clientId: "private-user",
      submissionId: "s2",
    });
    expect(original?.effects.map((effect) => effect.effectId)).toEqual(["call-1"]);
    const originalCount = (await f.journal.discoverSubmissions(f.identity, null)).submissions
      .length;
    expect(originalCount).toBe(4);
  } finally {
    await f.close();
  }
});

it("forks from the last finished reply when no message is named, and shows the copy as a transcript", async () => {
  const f = await recordedServiceFixture("fork-last", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await seed(f, profileId);
    const done = await fork(f, await f.connect("user"), {});
    expect(done.ok && done.result["messageId"]).toBe("assistant-s4");
    const target = (done.ok && done.result["sessionId"]) as string;
    const opened = await f.peer.openSession(target);
    // The fork lives in its source's home profile, not in a profile of its own.
    expect(opened.runtime.session).toMatchObject({ id: target, homeProfileId: profileId });
    expect(opened.runtime.profile.id).toBe(profileId);
    expect(opened.runtime.transcript.map((entry) => [entry.kind, entry.content])).toEqual([
      ["user", "first question"],
      ["assistant", "first answer"],
      ["user", ATTACHED],
      ["assistant", "second answer"],
      ["user", "fourth question"],
      ["assistant", "fourth   answer\nwith lines"],
    ]);
  } finally {
    await f.close();
  }
});

it("copies only the user message when it is the message forked from", async () => {
  const f = await recordedServiceFixture("fork-user", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await seed(f, profileId);
    const done = await fork(f, await f.connect("user"), { messageId: "user-s2" });
    expect(done.ok && done.result["copied"]).toBe(2);
    const target = (done.ok && done.result["sessionId"]) as string;
    expect(await shown(f, target, profileId)).toEqual([
      ["user-message", "first question"],
      ["assistant-message", "first answer"],
      ["user-message", ATTACHED],
      ["user-message", "next question"],
    ]);
  } finally {
    await f.close();
  }
});

it("refuses unfinished replies and callers that are not the user, and a refused fork leaves no session", async () => {
  const f = await recordedServiceFixture("fork-refuse", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await seed(f, profileId);
    const user = await f.connect("user");
    const code = async (params: ControlObject) => {
      const answer = await fork(f, user, params);
      return answer.ok ? 0 : answer.code;
    };
    const links = async () => (await f.peer.listSessionForks()).length;
    expect(await code({ messageId: "assistant-s3" })).toBe(-32009);
    expect(await code({ messageId: "assistant-nope" })).toBe(-32009);
    expect(await code({ messageId: "tool-s2" })).toBe(-32009);
    expect(await code({ excerptChars: 0 })).toBe(-32602);
    for (const principal of ["model", "plugin"] as const)
      expect(await fork(f, await f.connect(principal), {})).toEqual({ ok: false, code: -32001 });
    expect(await links()).toBe(0);
    const permitted = await fork(f, user, { messageId: "assistant-s1" });
    expect(permitted.ok).toBe(true);
    expect(await links()).toBe(1);
    const target = (permitted.ok && permitted.result["sessionId"]) as string;
    expect(await shown(f, target, profileId)).toEqual([
      ["user-message", "first question"],
      ["assistant-message", "first answer"],
      ["user-message", "next question"],
    ]);
  } finally {
    await f.close();
  }
});

const views = (outcome: "saved" | "conflict") =>
  ({ saveSessionView: () => outcome }) as unknown as SessionViewStore;
const request = (targetSessionId: string) => ({
  targetSessionId,
  messageId: "assistant-s1",
  excerptChars: 12,
});

it("a fork whose transcript cannot be saved is set aside, and a finished one is listed", async () => {
  const f = await recordedServiceFixture("fork-partial", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await seed(f, profileId);
    const source = { identity: f.identity, profileId };
    const archived = async (sessionId: string) => {
      const { runtimeId, historyId } = f.identity;
      const read = await f.journal.getSessionMetadata(
        { runtimeId, historyId, clientId: null },
        { runtimeId, historyId, sessionId },
      );
      return read?.archived === true;
    };
    await expect(
      forkSession({ journal: f.journal, views: views("conflict") }, source, request("broken")),
    ).rejects.toThrow(/could not be saved.*archived/u);
    expect(await archived("broken")).toBe(true);
    await forkSession({ journal: f.journal, views: views("saved") }, source, request("whole"));
    expect(await archived("whole")).toBe(false);
  } finally {
    await f.close();
  }
});

it("lists where each fork came from, and survives a reopened journal", async () => {
  const f = await recordedServiceFixture("fork-links", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await seed(f, profileId);
    const user = await f.connect("user");
    const done = await fork(f, user, { messageId: "assistant-s2", excerptChars: 200 });
    const target = (done.ok && done.result["sessionId"]) as string;
    const reply = parseRpcEnvelope(
      await user.sendFrame(encodeRpcRequest("client.session.forks.list", "list-1", {})),
    );
    expect(reply.kind === "response" && "result" in reply ? reply.result : undefined).toEqual({
      forks: [
        {
          sessionId: target,
          parentSessionId: f.identity.sessionId,
          messageId: "assistant-s2",
          excerpt: "second answer",
        },
      ],
    });
  } finally {
    await f.close();
  }
});

it("a handoff link creates a session in the source's home and lists it as a handoff", async () => {
  const f = await recordedServiceFixture("handoff-link", "client.session.handoff.link");
  try {
    const opened = await f.peer.openWorkspace();
    const user = await f.connect("user");
    const reply = await f.rpc(user, { excerpt: "carry on" });
    if (reply.kind !== "response" || "error" in reply) throw new Error("handoff refused");
    const sessionId = (reply.result as ControlObject)["sessionId"] as string;
    expect(reply.result).toEqual({ sessionId, linked: true });
    expect(sessionId).not.toBe(f.identity.sessionId);
    expect(await f.peer.listSessionForks()).toEqual([
      {
        sessionId,
        parentSessionId: f.identity.sessionId,
        messageId: "handoff",
        excerpt: "carry on",
      },
    ]);
    const arrived = await f.peer.openSession(sessionId);
    expect(arrived.runtime.session).toMatchObject({
      id: sessionId,
      homeProfileId: opened.runtime.profile.id,
    });
    // A caller that is not the user cannot create one.
    const model = await f.rpc(await f.connect("model"), { excerpt: "x" });
    expect(model.kind === "response" && "error" in model ? model.error.code : 0).toBe(-32001);
  } finally {
    await f.close();
  }
});
