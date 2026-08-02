import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_MANIFEST } from "../packages/coding-agent/src/core/command-manifest.ts";
import { loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("exit command map", () => {
  it("keeps /quit routed to the canonical /exit command", () => {
    const exit = COMMAND_MANIFEST.find((command) => command.slash?.name === "exit");
    expect(exit?.slash).toMatchObject({ aliases: ["quit"] });

    const quit = loadRegistry(ROOT).commands.find((command) => command.name === "quit");
    expect(quit).toMatchObject({ kind: "alias", aliasOf: "exit", surface: "builtin" });
  });
});
