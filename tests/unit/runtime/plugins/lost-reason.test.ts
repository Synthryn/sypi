import { expect, it } from "vitest";
import { lostReason } from "../../../../packages/runtime/src/plugins/lost-reason.ts";

it("ends with the plugin's error line, not a stack frame or Node's footer", () => {
  const stderr = Buffer.from(
    "starting\n/x.js:2\n  throw e\n  ^\nTypeError: no config\n    at run (/x.js:2)\nNode.js v24.0.0\n",
  );
  expect(lostReason("plugin exited", stderr)).toBe(
    "The plugin crashed; it starts again with the next command. Last error: TypeError: no config",
  );
});

it("masks a secret and writes out terminal codes in the plugin's error line", () => {
  const token = `ghp_${"a1B2".repeat(9)}`;
  const said = lostReason(
    "plugin exited",
    Buffer.from(`Error: login with ${token} failed \u001B]52;c;eA==\u0007\n`),
  );
  expect(said).toContain("Error: login with");
  expect(said).not.toContain(token);
  expect(said).not.toContain("\u001B");
  expect(said).not.toContain("\u0007");
});
