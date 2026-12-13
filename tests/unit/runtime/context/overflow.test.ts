import { expect, it } from "vitest";
import {
  isContextOverflow,
  offerPromotion,
  OverflowRecovery,
} from "../../../../packages/runtime/src/context/overflow.ts";

const json = (value: unknown) => JSON.stringify(value);

it.each([
  [413, ""],
  [
    400,
    json({
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "prompt is too long: 250000 tokens > 200000 maximum",
      },
    }),
  ],
  [
    400,
    json({
      error: { code: "context_length_exceeded", message: "Your input exceeds the context window." },
    }),
  ],
  [
    400,
    json({
      error: {
        code: 400,
        status: "INVALID_ARGUMENT",
        message:
          "The input token count (2000000) exceeds the maximum number of tokens allowed (1048576).",
      },
    }),
  ],
  [400, json({ __type: "ValidationException", message: "Input is too long for requested model." })],
  [400, json({ message: "Too many input tokens. Max input tokens: 200000" })],
  [400, json({ error: { message: "This model's maximum context length is 8192 tokens." } })],
])("recognises an input-too-large refusal (%i %s)", (status, body) => {
  expect(isContextOverflow(status, body)).toBe(true);
});

it.each([
  [
    400,
    json({
      error: {
        type: "invalid_request_error",
        message: "tools.0.input_schema: invalid JSON schema",
      },
    }),
  ],
  [400, "not json at all"],
  [429, json({ error: { message: "prompt is too long, rate limited" } })],
  [500, json({ error: { code: "context_length_exceeded" } })],
])("ignores an unrelated refusal (%i %s)", (status, body) => {
  expect(isContextOverflow(status, body)).toBe(false);
});

async function refused(admission: object): Promise<OverflowRecovery> {
  const recovery = new OverflowRecovery(
    async () => new Response("", { status: 413 }),
    undefined,
    admission,
  );
  await recovery.fetcher("https://provider.invalid");
  return recovery;
}

it("an unoffered overflow compacts and retries once, then refuses", async () => {
  const recovery = await refused({});
  expect(recovery.settle(undefined, [], true)).toBe("retry");
  await recovery.fetcher("https://provider.invalid");
  expect(recovery.settle(undefined, [], true)).toBe("refuse");
});

it("an offered overflow ends the turn for promotion, before anything was answered", async () => {
  const admission = {};
  offerPromotion(admission, () => true);
  const recovery = await refused(admission);
  expect(recovery.settle(undefined, [], true)).toBe("refuse");
  expect(recovery.promoted).toBe(true);
});

it("an offered overflow still compacts once a request of the turn got a reply", async () => {
  const admission = {};
  offerPromotion(admission, () => true);
  expect((await refused(admission)).settle(undefined, ["earlier reply"], true)).toBe("retry");
});

it("an offer that no longer holds at the refusal compacts instead of promoting", async () => {
  const admission = {};
  let holds = true;
  offerPromotion(admission, () => holds);
  const recovery = await refused(admission);
  holds = false;
  expect(recovery.settle(undefined, [], true)).toBe("retry");
  expect(recovery.promoted).toBe(false);
});

it("a retry refused after compaction is not promoted, even when it got no reply", async () => {
  const admission = {};
  let holds = false;
  offerPromotion(admission, () => holds);
  const recovery = await refused(admission);
  expect(recovery.settle(undefined, [], true)).toBe("retry");
  holds = true;
  await recovery.fetcher("https://provider.invalid");
  expect(recovery.settle(undefined, [], true)).toBe("refuse");
  expect(recovery.promoted).toBe(false);
});
