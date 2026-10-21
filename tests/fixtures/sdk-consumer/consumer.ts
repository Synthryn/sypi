import { strict as assert } from "node:assert";
import { PublicExchange } from "sypi/sdk/client";
import { encodePublicResult, parsePublicRequest, type PublicResult } from "sypi/sdk/protocol";

export async function consume(): Promise<void> {
  const exchange = new PublicExchange();
  const first = exchange.prepare("client.session.detach", { attachmentId: "first" });
  const second = exchange.prepare("client.session.unsubscribe", { subscriptionId: "second" });
  assert.equal(parsePublicRequest(first.frame).method, "client.session.detach");
  assert.throws(() =>
    exchange.receive(
      new TextEncoder().encode(
        `${JSON.stringify({ jsonrpc: "2.0", id: first.id, result: { status: "unsubscribed" } })}\n`,
      ),
    ),
  );
  assert.deepEqual(
    exchange.receive(
      encodePublicResult("client.session.unsubscribe", second.id, { status: "unsubscribed" }),
    ),
    { kind: "settled" },
  );
  const secondResult: PublicResult<"client.session.unsubscribe"> = await second.result;
  assert.equal(secondResult.status, "unsubscribed");
  assert.deepEqual(
    exchange.receive(encodePublicResult("client.session.detach", first.id, { status: "detached" })),
    { kind: "settled" },
  );
  const firstResult: PublicResult<"client.session.detach"> = await first.result;
  assert.equal(firstResult.status, "detached");
  exchange.close();
}

// Compile-only controls: never execute invalid operations or create pending requests.
export function rejectInvalidTypes(exchange: PublicExchange): void {
  // @ts-expect-error Detach requires attachmentId, not subscriptionId.
  exchange.prepare("client.session.detach", { subscriptionId: "wrong" });
  // @ts-expect-error Detach cannot return an unsubscribe status.
  encodePublicResult("client.session.detach", "request", { status: "unsubscribed" });
  // @ts-expect-error The method-specific result excludes unsubscribe status.
  const wrong: PublicResult<"client.session.detach"> = { status: "unsubscribed" };
  void wrong;
}
