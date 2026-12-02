import { expect, it } from "vitest";
import { sanitizeCommandOutput } from "../../../../packages/runtime/src/commands/command-review.ts";

it.each([
  ['password="synthetic-interrupted-canary', "interrupted quoted password"],
  [
    Buffer.from('ordinary\napi_key="synthetic-cutoff-canary-and-rest"').subarray(0, 38).toString(),
    "raw capture cutoff",
  ],
  ["ordinary\n-----BEGIN PRIVATE KEY-----\nsynthetic-pem-canary", "unfinished PEM"],
  ["authorization: 'synthetic-auth-canary", "unfinished authorization"],
  ['--token "synthetic-option-canary', "unfinished credential argument"],
  ['password="synthetic-escaped-\\"canary', "escaped quote inside an unfinished secret"],
  ['password="synthetic-escape-cutoff-canary\\', "cutoff inside an escape"],
])("redacts %s through the capture end (%s)", (input) => {
  const output = sanitizeCommandOutput(input);
  expect(output.redacted).toBe(true);
  expect(output.text).toContain("[redacted]");
  expect(output.text).not.toContain("synthetic");
  expect(output.text).not.toContain("canary");
});

it("preserves ordinary unterminated quotes and public PEM output", () => {
  const input = 'ordinary output\nmessage="unfinished\n-----BEGIN PUBLIC KEY-----\npublic-data';
  expect(sanitizeCommandOutput(input)).toMatchObject({
    text: 'ordinary output\\u000amessage="unfinished\\u000a-----BEGIN PUBLIC KEY-----\\u000apublic-data',
    redacted: false,
  });
});
