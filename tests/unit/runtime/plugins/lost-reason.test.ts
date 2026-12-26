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
