import { expect, it } from "vitest";
import { isContextOverflow } from "../../../../packages/runtime/src/context/overflow.ts";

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
