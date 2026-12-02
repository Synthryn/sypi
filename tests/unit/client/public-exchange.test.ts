import { expect, it } from "vitest";
import {
  PublicExchange,
  PublicExchangeFailure,
} from "../../../packages/client/src/public-exchange.ts";
import {
  encodePublicFailure,
  encodePublicNotification,
  encodePublicResult,
  parsePublicRequest,
  PUBLIC_BOOTSTRAP_LIMITS,
} from "../../../packages/protocol/src/public-session-contract.ts";

function line(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

it("public exchange correlates typed replies and preserves pending work for invalid input", async () => {
  const exchange = new PublicExchange();
  const first = exchange.prepare("client.session.detach", { attachmentId: "first" });
  const second = exchange.prepare("client.session.unsubscribe", { subscriptionId: "second" });
  expect(parsePublicRequest(first.frame)).toMatchObject({
    id: first.id,
    method: "client.session.detach",
  });
  let settled = false;
  void first.result.then(() => {
    settled = true;
    return settled;
  });
  expect(
    exchange.receive(
      encodePublicResult("client.session.detach", "unknown", { status: "detached" }),
    ),
  ).toEqual({ kind: "ignored" });
  expect(() =>
    exchange.receive(line({ jsonrpc: "2.0", id: first.id, result: { status: "unsubscribed" } })),
  ).toThrow("invalid public exchange frame");
  expect(() =>
    exchange.receive(
      line({
        jsonrpc: "2.0",
        id: first.id,
        result: { status: "detached" },
        error: { code: -32000, message: "hidden" },
      }),
    ),
  ).toThrow("invalid public exchange frame");
  expect(() => exchange.receive(new Uint8Array([0xff, 10]))).toThrow(
    "invalid public exchange frame",
  );
  const secondReply = encodePublicResult("client.session.unsubscribe", second.id, {
    status: "unsubscribed",
  });
  expect(exchange.receive(secondReply)).toEqual({ kind: "settled" });
  await expect(second.result).resolves.toEqual({ status: "unsubscribed" });
  expect(settled).toBe(false);
  const firstReply = encodePublicResult("client.session.detach", first.id, { status: "detached" });
  expect(exchange.receive(firstReply)).toEqual({ kind: "settled" });
  await expect(first.result).resolves.toEqual({ status: "detached" });
  expect(exchange.receive(firstReply)).toEqual({ kind: "ignored" });
  expect(exchange.receive(secondReply)).toEqual({ kind: "ignored" });
  exchange.close();
});

it("public exchange distinguishes notifications and failures without granting authority", async () => {
  for (const invalid of [
    { frameBytes: 1023 },
    { frameBytes: 1_048_577 },
    { frameBytes: 1024.5 },
    { nesting: 3 },
    { nesting: 65 },
    { nesting: 4.5 },
    { identifierBytes: 0 },
    { identifierBytes: 257 },
    { identifierBytes: 38.5 },
    { collectionEntries: 0 },
    { collectionEntries: 129 },
    { collectionEntries: 1.5 },
  ]) {
    expect(() => new PublicExchange({ ...PUBLIC_BOOTSTRAP_LIMITS, ...invalid })).toThrow(
      "invalid public session contract",
    );
  }
  for (const identifierBytes of [1, 37]) {
    expect(() => new PublicExchange({ ...PUBLIC_BOOTSTRAP_LIMITS, identifierBytes })).toThrow(
      "at least 38 identifier bytes",
    );
  }
  const selected = { ...PUBLIC_BOOTSTRAP_LIMITS, frameBytes: 1024 };
  const exchange = new PublicExchange(selected);
  selected.frameBytes = PUBLIC_BOOTSTRAP_LIMITS.frameBytes;
  const request = exchange.prepare("client.session.detach", { attachmentId: "attachment" });
  const outcome = request.result.catch((error: unknown) => error);
  const notification = {
    jsonrpc: "2.0",
    method: "runtime.session.repair",
    params: {
      subscriptionId: "subscription",
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      reason: "gap",
    },
  } as const;
  expect(exchange.receive(encodePublicNotification(notification))).toEqual({
    kind: "notification",
    notification,
  });
  for (const id of [null, "unknown"]) {
    const error = {
      code: -32000,
      message: "untrusted server text",
      data: { kind: "unavailable" as const },
    };
    expect(exchange.receive(encodePublicFailure(id, error))).toEqual({
      kind: "failure",
      failure: { jsonrpc: "2.0", id, error },
    });
  }
  expect(() =>
    exchange.receive(
      line({ ...notification, params: { ...notification.params, reason: "invalid" } }),
    ),
  ).toThrow("invalid public exchange frame");
  expect(() =>
    exchange.receive(
      line({
        ...notification,
        params: { ...notification.params, subscriptionId: "x".repeat(1200) },
      }),
    ),
  ).toThrow("invalid public exchange frame");
  expect(() =>
    exchange.receive(
      line({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "x".repeat(1200) } }),
    ),
  ).toThrow("invalid public exchange frame");
  expect(
    exchange.receive(
      encodePublicFailure(request.id, {
        code: -32000,
        message: "untrusted server text",
        data: { kind: "unavailable" },
      }),
    ),
  ).toEqual({ kind: "settled" });
  const failure: unknown = await outcome;
  expect(failure).toBeInstanceOf(PublicExchangeFailure);
  expect(failure).toMatchObject({
    message: "public request failed",
    failure: { id: request.id, error: { data: { kind: "unavailable" } } },
  });
  exchange.close();
});

it("public exchange bounds pending requests and fences closed lifetimes without retries", async () => {
  const exchange = new PublicExchange();
  const requests = Array.from({ length: 64 }, () =>
    exchange.prepare("client.session.detach", { attachmentId: "attachment" }),
  );
  const outcomes = requests.map((request) =>
    request.result.then(
      () => "result",
      () => "closed",
    ),
  );
  expect(() => exchange.prepare("client.session.detach", { attachmentId: "overflow" })).toThrow(
    "pending limit",
  );
  const [first] = requests;
  if (!first) throw new Error("expected pending request");
  const late = encodePublicResult("client.session.detach", first.id, { status: "detached" });
  expect(exchange.receive(late)).toEqual({ kind: "settled" });
  const replacement = exchange.prepare("client.session.detach", { attachmentId: "replacement" });
  const replacementOutcome = replacement.result.catch((error: unknown) => error);
  expect(new Set([...requests.map((request) => request.id), replacement.id]).size).toBe(65);
  expect(exchange.receive(late)).toEqual({ kind: "ignored" });
  expect(() => exchange.prepare("client.session.detach", { attachmentId: "overflow" })).toThrow(
    "pending limit",
  );
  exchange.close();
  exchange.close();
  expect(await outcomes[0]).toBe("result");
  expect((await Promise.all(outcomes)).slice(1)).toEqual(
    Array.from({ length: 63 }, () => "closed"),
  );
  expect(await replacementOutcome).toMatchObject({ message: "public exchange closed" });
  expect(exchange.receive(late)).toEqual({ kind: "ignored" });
  expect(() => exchange.prepare("client.session.detach", { attachmentId: "closed" })).toThrow(
    "public exchange closed",
  );
  const next = new PublicExchange();
  const current = next.prepare("client.session.detach", { attachmentId: "current" });
  expect(current.id).not.toBe(first.id);
  expect(next.receive(late)).toEqual({ kind: "ignored" });
  expect(
    next.receive(encodePublicResult("client.session.detach", current.id, { status: "detached" })),
  ).toEqual({ kind: "settled" });
  await expect(current.result).resolves.toEqual({ status: "detached" });
  next.close();

  const limited = { ...PUBLIC_BOOTSTRAP_LIMITS, identifierBytes: 38 };
  const narrow = new PublicExchange(limited);
  expect(() => narrow.prepare("client.session.detach", { attachmentId: "" })).toThrow(
    "invalid public session contract",
  );
  const narrowRequests = Array.from({ length: 9 }, () =>
    narrow.prepare("client.session.detach", { attachmentId: "a" }),
  );
  for (const request of narrowRequests) {
    expect(Buffer.byteLength(request.id, "utf8")).toBeLessThanOrEqual(38);
    expect(parsePublicRequest(request.frame, limited)).toMatchObject({ id: request.id });
  }
  expect(() => narrow.prepare("client.session.detach", { attachmentId: "a" })).toThrow(
    "correlation capacity exhausted",
  );
  for (const request of narrowRequests) {
    expect(
      narrow.receive(
        encodePublicResult("client.session.detach", request.id, { status: "detached" }, limited),
      ),
    ).toEqual({ kind: "settled" });
    await expect(request.result).resolves.toEqual({ status: "detached" });
  }
  expect(() => narrow.prepare("client.session.detach", { attachmentId: "a" })).toThrow(
    "correlation capacity exhausted",
  );
  narrow.close();
});

it("review R1 public 1.0 exchange refuses 1.1 events and retains pending replay", async () => {
  const exchange = new PublicExchange();
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const event = {
    kind: "event",
    version: { major: 1, minor: 1 },
    identity,
    cursor: "1",
    event: { kind: "runtime.quiescence", state: "active" },
  };
  expect(() =>
    exchange.receive(
      line({
        jsonrpc: "2.0",
        method: "runtime.session.event",
        params: { subscriptionId: "subscription", frame: event },
      }),
    ),
  ).toThrow("invalid public exchange frame");
  const pending = exchange.prepare("client.session.replay", {
    attachmentId: "attachment",
    identity,
    afterCursor: "0",
    limit: 1,
  });
  const result = { kind: "events", identity, events: [event], cursor: "1", more: false };
  expect(() => exchange.receive(line({ jsonrpc: "2.0", id: pending.id, result }))).toThrow(
    "invalid public exchange frame",
  );
  const baseline = { ...result, events: [{ ...event, version: { major: 1, minor: 0 } }] };
  expect(exchange.receive(line({ jsonrpc: "2.0", id: pending.id, result: baseline }))).toEqual({
    kind: "settled",
  });
  await expect(pending.result).resolves.toEqual(baseline);
  exchange.close();
});
