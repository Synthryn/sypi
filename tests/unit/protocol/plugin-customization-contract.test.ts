import { expect, it } from "vitest";
import {
  isToolSchema,
  matchesToolSchema,
} from "../../../packages/protocol/src/plugin-customization-contract.ts";

it("normalized schemas preserve nullable core ranges and unbounded nonempty paths", () => {
  const schema = {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      range: {
        type: ["object", "null"],
        properties: {
          offset: { type: "integer", minimum: 0 },
          length: { type: "integer", minimum: 1 },
        },
        required: ["offset", "length"],
        additionalProperties: false,
      },
      revision: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
      content: { type: "string", maxLength: 1048576 },
    },
    required: ["path", "range", "revision", "content"],
    additionalProperties: false,
  } as const;
  expect(isToolSchema(schema)).toBe(true);
  const input = {
    path: "x".repeat(65537),
    range: null,
    revision: `sha256:${"a".repeat(64)}`,
    content: "",
  };
  expect(matchesToolSchema(schema, input)).toBe(true);
  expect(matchesToolSchema(schema, { ...input, range: { offset: 0, length: 1 } })).toBe(true);
  for (const change of [
    { path: "" },
    { range: { offset: -1, length: 1 } },
    { range: { offset: 0 } },
    { revision: "stale" },
    { content: "x".repeat(1048577) },
  ])
    expect(matchesToolSchema(schema, { ...input, ...change })).toBe(false);
  expect(
    isToolSchema({
      ...schema,
      properties: { path: { type: "string", minLength: 3, maxLength: 2 } },
    }),
  ).toBe(false);
  expect(isToolSchema({ ...schema, properties: { path: { type: "string", pattern: "[" } } })).toBe(
    false,
  );
  expect(isToolSchema({ ...schema, properties: { path: { type: ["string", "string"] } } })).toBe(
    false,
  );
  expect(isToolSchema({ ...schema, properties: { path: { type: ["string", "unknown"] } } })).toBe(
    false,
  );
});
