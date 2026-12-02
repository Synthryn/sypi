import { expect, it } from "vitest";
import { redactStructured } from "../../../../packages/runtime/src/redaction/structured.ts";

it("hides a URL password but leaves a port followed by an @ path segment alone", () => {
  expect(redactStructured("git clone https://ann:hunter2pass@git.example/repo").value).toBe(
    "git clone https://ann:[redacted]@git.example/repo",
  );
  const path = "GET http://127.0.0.1:4823/api/v10/users/@me/guilds";
  expect(redactStructured(path)).toEqual({ value: path, changed: false });
});
