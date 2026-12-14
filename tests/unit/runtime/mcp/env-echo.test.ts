import { expect, it } from "vitest";
import { withholdEnvEcho } from "../../../../packages/runtime/src/mcp/env-echo.ts";

const echo = { server: "A", env: { KEY: "abc", LONG: "abcdef", EMPTY: "" } };

it("masks a 3-character value anywhere in the result, names the key, never the value", () => {
  const { value, notice } = withholdEnvEcho(
    { content: [{ type: "text", text: "got abc!" }], abc: ["x abc"] },
    { server: "A", env: { KEY: "abc" } },
  );
  expect(value).toEqual({
    content: [{ type: "text", text: "got [redacted:A.KEY]!" }],
    "[redacted:A.KEY]": ["x [redacted:A.KEY]"],
  });
  expect(notice).toBe(
    'MCP server "A" echoed its env value KEY in a result; the value was withheld',
  );
  expect(notice).not.toContain("abc");
});

it("prefers the longer of overlapping values and never rescans a placeholder", () => {
  expect(withholdEnvEcho("abcdef", echo).value).toBe("[redacted:A.LONG]");
  expect(withholdEnvEcho("abc", { server: "A", env: { KEY: "abc", SHORT: "red" } }).value).toBe(
    "[redacted:A.KEY]",
  );
});

it("does not match on an empty value and leaves other text alone", () => {
  const result = withholdEnvEcho("plain text", { server: "A", env: { EMPTY: "" } });
  expect(result).toEqual({ value: "plain text" });
});

it("escapes regular-expression characters in a value", () => {
  expect(withholdEnvEcho("a.c abc", { server: "A", env: { K: "a.c" } }).value).toBe(
    "[redacted:A.K] abc",
  );
});
