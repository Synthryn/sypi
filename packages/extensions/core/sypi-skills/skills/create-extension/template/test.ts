/**
 * Harness test for the scaffolded {{command}} extension.
 *
 * Run from inside the sypi repository checkout — the harness import is a
 * repo-internal path:
 *
 *   npx vitest run packages/coding-agent/examples/extensions/{{name}}/test.ts
 *
 * Outside a checkout, verify the extension in a dev session instead:
 * `sypi --extension ./index.ts`, then run the slash command and the tool.
 */
import { describe, expect, it } from "vitest";
import { createHarness } from "../../../test/harness.ts";
import extension from "./index.ts";

describe("{{command}} extension", () => {
  it("registers the slash command and the tool", async () => {
    const h = createHarness();
    try {
      await h.load(extension);
      expect(h.commands.has("{{command}}")).toBe(true);
      expect(h.tools.has("{{command}}_greet")).toBe(true);
    } finally {
      h.cleanup();
    }
  });

  it("runs the tool and the slash command", async () => {
    const h = createHarness();
    try {
      await h.load(extension);
      const result = await h.callTool("{{command}}_greet", { name: "world" });
      expect(result.content[0]?.text).toBe("Hello, world!");
      await h.runCommand("{{command}}", "world");
      expect(h.notifications[0]?.message).toBe("Hello from {{command}}!");
    } finally {
      h.cleanup();
    }
  });
});
