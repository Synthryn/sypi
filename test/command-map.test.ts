/**
 * Where each slash command and tool is owned, asserted against the two sources
 * that must agree: the manifest the product declares and the registry the
 * command scanner rebuilds from the tree. Both scans are repo-wide, so they run
 * once here for every route rather than once per route.
 */
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COMMAND_MANIFEST } from "../packages/coding-agent/src/core/command-manifest.ts";
import { BUILTIN_SLASH_COMMAND_ALIASES } from "../packages/coding-agent/src/core/slash-commands.ts";
import { discover, loadRegistry } from "../tooling/commands/scan.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const registry = loadRegistry(ROOT);
const discovered = discover(ROOT);

function row(name: string): unknown {
  return registry.commands.find((command) => command.name === name);
}

const FULL_BAR = { b1: true, b2: true, b3: true, b4: true };

describe("command map", () => {
  it.each([
    ["config", "settings"],
    ["export", "session"],
    ["import", "session"],
    ["quit", "exit"],
    ["presentation", "settings"],
    ["profile", "settings"],
  ])("routes /%s to the canonical /%s command", (alias, canonical) => {
    expect(row(alias)).toMatchObject({ kind: "alias", aliasOf: canonical, surface: "builtin" });
  });

  it("declares the settings aliases the registry resolves", () => {
    const settings = COMMAND_MANIFEST.find((command) => command.slash?.name === "settings");
    expect(settings?.slash?.aliases).toContainEqual({ name: "config", bare: true });
    expect(settings?.slash?.aliases).toContainEqual({
      name: "presentation",
      bare: true,
      route: "appearance/presentation",
    });
    expect(BUILTIN_SLASH_COMMAND_ALIASES).toContainEqual({
      name: "profile",
      canonicalName: "settings",
      bare: true,
      route: "profiles",
    });
  });

  it("declares /quit alongside the compact /q alias of /exit", () => {
    const exit = COMMAND_MANIFEST.find((command) => command.slash?.name === "exit");
    expect(exit?.slash?.aliases).toContain("quit");
    expect(exit?.slash?.aliases).toContainEqual({ name: "q", bare: true });
  });

  it("does not mistake the settings route for a second slash alias", () => {
    expect(discovered.commands.get("profile")).toBe("builtin");
    expect(discovered.commands.has("profiles")).toBe(false);
  });

  it("records the built-in diagnostic receipt separately from the debug tool", () => {
    expect(COMMAND_MANIFEST.some((command) => command.slash?.name === "debug")).toBe(true);
    expect(row("debug")).toMatchObject({ kind: "command", surface: "builtin", bar: FULL_BAR });
  });

  it("keeps the hidden usage command and its cost alias in the registry", () => {
    expect(COMMAND_MANIFEST.some((command) => command.slash?.name === "usage")).toBe(true);
    expect(registry.commands).toContainEqual(
      expect.objectContaining({ name: "usage", kind: "command", surface: "builtin" }),
    );
    expect(row("cost")).toMatchObject({ kind: "alias", aliasOf: "usage" });
  });

  it.each([["ast-edit", "packages/extensions/optional/sypi-ast-edit"]])(
    "records optional command /%s under its package surface",
    (name, surface) => {
      expect(discovered.commands.get(name)).toBe(surface);
      expect(row(name)).toMatchObject({ kind: "command", optional: true, surface, bar: FULL_BAR });
    },
  );
});

describe("tool map", () => {
  it("does not expose a second core patch tool", () => {
    expect(discovered.tools.has("apply_patch")).toBe(false);
  });

  it.each([
    ["edit", "packages/extensions/core/sypi-hashline"],
    ["ast_edit", "packages/extensions/optional/sypi-ast-edit"],
  ])("records the %s tool under the extension that registers it", (tool, surface) => {
    expect(discovered.tools.get(tool)).toBe(surface);
  });
});
