import { expect, it } from "vitest";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { AskBroker } from "../../../../packages/runtime/src/tools/ask.ts";
import { askContinuationConsent } from "../../../../packages/runtime/src/service/continuation-consent.ts";

const identity = (sessionId: string): EventHistoryIdentity => ({
  runtimeId: "r",
  historyId: "h",
  sessionId,
});

it("a prompt withdrawn through its controller counts as Deny and leaves the registry empty", async () => {
  const prompts = new Map<AbortController, EventHistoryIdentity>();
  const asks = {
    ask: ({ signal }: { signal: AbortSignal }) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve("cancelled"))),
  } as unknown as AskBroker;
  const outcome = askContinuationConsent({
    scope: { identity: identity("s1"), clientId: "c", submissionId: "m" },
    profileId: "p",
    from: { origin: "official", id: "goal" },
    prompts,
    answer: { continuation: { turns: 3, tokens: 1000 } },
    interactive: true,
    holdsCapability: true,
    asks,
    sink: () => undefined,
    note: () => undefined,
  });
  await Promise.resolve();
  expect([...prompts.values()].map((v) => v.sessionId)).toEqual(["s1"]);
  for (const controller of prompts.keys()) controller.abort();
  expect(await outcome).toBe("denied");
  expect(prompts.size).toBe(0);
});

it("the question names its origin by id and origin alone, even from a full package identity", async () => {
  const origins: unknown[] = [];
  const asks = {
    ask: ({ origin }: { origin: unknown }) => {
      origins.push(origin);
      return Promise.resolve("cancelled");
    },
  } as unknown as AskBroker;
  await askContinuationConsent({
    scope: { identity: identity("s1"), clientId: "c", submissionId: "m" },
    profileId: "p",
    from: { origin: "official", id: "goal", digest: "sha256:x", version: "0.1.0" } as never,
    prompts: new Map(),
    answer: { continuation: { turns: 3, tokens: 1000 } },
    interactive: true,
    holdsCapability: true,
    asks,
    sink: () => undefined,
    note: () => undefined,
  });
  expect(origins).toStrictEqual([{ id: "goal", origin: "official" }]);
});
