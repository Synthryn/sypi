import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_MANIFEST } from "../packages/coding-agent/src/core/command-manifest.ts";
import { loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("presentation command map", () => {
  it("keeps /presentation routed to the canonical /settings command", () => {
    const settings = COMMAND_MANIFEST.find((command) => command.slash?.name === "settings");
    expect(settings?.slash?.aliases).toContainEqual({
      name: "presentation",
      bare: true,
      route: "appearance/presentation",
    });

    const presentation = loadRegistry(ROOT).commands.find(
      (command) => command.name === "presentation",
    );
    expect(presentation).toMatchObject({
      kind: "alias",
      aliasOf: "settings",
      surface: "builtin",
    });
  });
});
