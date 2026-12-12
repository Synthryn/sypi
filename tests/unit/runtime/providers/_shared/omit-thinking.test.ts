import { expect, test } from "vitest";
import {
  withModelControls,
  withRequestTuning,
} from "../../../../../packages/runtime/src/providers/_shared/model-controls.ts";
import { uploadScopes } from "../../../../../packages/runtime/src/providers/anthropic/image-files.ts";
import { parseRequestTuning } from "../../../../../packages/protocol/src/model-controls.ts";
import type { PrivateRuntimeProvider } from "../../../../../packages/runtime/src/service/application/types.ts";

/** The `thinking` field that leaves for a Messages request with budget controls under the tuning. */
async function thinkingSent(model: string, own: boolean, tuning: unknown): Promise<unknown> {
  let sent: Record<string, unknown> = {};
  const fetcher = async (_input: unknown, init?: { body?: unknown }) => {
    sent = JSON.parse(init?.body as string) as Record<string, unknown>;
    return new Response("ok");
  };
  if (own) uploadScopes.set(fetcher, "account@1");
  const bound = withModelControls(
    {
      kind: "messages",
      selection: { model },
      fetcher,
      // What the listing reports for a model with extended thinking; controls must fit it.
      modelReasoning: () => ({
        efforts: [],
        thinking: ["on", "off"],
        budget: { min: 1024, max: 64000 },
      }),
    } as unknown as PrivateRuntimeProvider,
    { thinking: "on", budget: 2048 },
  );
  await withRequestTuning(bound, parseRequestTuning(tuning)).fetcher("https://fixture.invalid", {
    body: JSON.stringify({ model, max_tokens: 8000 }),
  });
  return sent["thinking"];
}

test("omitThinking asks Anthropic's own account for no thinking text, through the model controls", async () => {
  expect(await thinkingSent("claude-sonnet-4-5", true, { omitThinking: true })).toEqual({
    type: "enabled",
    budget_tokens: 2048,
    display: "omitted",
  });
});

test("without the flag, a gateway, or a first-generation model the thinking block is unchanged", async () => {
  const plain = { type: "enabled", budget_tokens: 2048 };
  expect(await thinkingSent("claude-sonnet-4-5", true, {})).toEqual(plain);
  expect(await thinkingSent("claude-sonnet-4-5", false, { omitThinking: true })).toEqual(plain);
  expect(await thinkingSent("claude-3-7-sonnet", true, { omitThinking: true })).toEqual(plain);
});

test("only true is a valid omitThinking tuning", () => {
  expect(parseRequestTuning({ omitThinking: false })).toBeUndefined();
  expect(parseRequestTuning({ omitThinking: true })).toEqual({ omitThinking: true });
});
