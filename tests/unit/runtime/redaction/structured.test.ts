import { expect, it } from "vitest";
import { redactStructured } from "../../../../packages/runtime/src/redaction/structured.ts";

it("hides a URL password but leaves a port followed by an @ path segment alone", () => {
  expect(redactStructured("git clone https://ann:hunter2pass@git.example/repo").value).toBe(
    "git clone https://ann:[redacted]@git.example/repo",
  );
  const path = "GET http://127.0.0.1:4823/api/v10/users/@me/guilds";
  expect(redactStructured(path)).toEqual({ value: path, changed: false });
});

const masked = (input: string) => redactStructured(input).value;

it("hides the whole credential after any Authorization scheme, in = and : forms", () => {
  expect(masked("authorization=Basic dXNlcjpwYXNz")).toBe("authorization=[redacted]");
  expect(masked("Authorization: Basic dXNlcjpwYXNz")).toBe("Authorization: [redacted]");
  expect(masked("Authorization: Token abc123 next")).toBe("Authorization: [redacted] next");
  expect(masked("authorization = Bearer abcdefgh12345678")).toBe("authorization = [redacted]");
  expect(masked('{"Authorization": "Basic dXNlcjpwYXNz"}')).toBe('{"Authorization": [redacted]}');
  // A scheme word alone at the end of a line does not take the next line with it.
  expect(masked("Authorization: Basic\nkeep this")).toBe("Authorization: [redacted]\nkeep this");
});
