import { describe, expect, it } from "vitest";
import { COMMAND_ICON } from "../../../packages/protocol/src/plugin-contribution-guards.ts";
import { isContributionDescriptor } from "../../../packages/protocol/src/plugin-contribution-validation.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { isToolSchema } from "../../../packages/protocol/src/plugin-customization-contract.ts";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-nodes.ts";
import { COMMAND_ICONS } from "../../../apps/sypi/src/theme/icons/command-icons.ts";
import { COMMAND_ALIASES } from "../../../apps/sypi/src/actions/aliases.ts";
import { declarations, root } from "../src/declarations.ts";
import { WRITES } from "../src/writes.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

interface Tool {
  contributionId: string;
  inputSchema: never;
  outputSchema: never;
  consent: { readOnly?: boolean; everyCall?: boolean };
}
const tools = manifest.tools as unknown as Tool[];

describe("the manifest", () => {
  it("is made of schemas the host accepts, titled, reads read-only and writes asked every call", () => {
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(isToolSchema(tool.inputSchema), `${tool.contributionId} input`).toBe(true);
      expect(isToolSchema(tool.outputSchema), `${tool.contributionId} output`).toBe(true);
      expect(tool.consent.readOnly === true, tool.contributionId).toBe(
        !WRITES.includes(tool.contributionId),
      );
      expect(tool.consent.everyCall === true, tool.contributionId).toBe(
        WRITES.includes(tool.contributionId),
      );
    }
    const ids = tools.map((tool) => tool.contributionId);
    expect(ids).toEqual(["confluence_search", "confluence_read", "confluence_write"]);
    expect(Object.keys(manifest.toolTitles)).toEqual(ids);
  });

  it("offers the guided HTTP API setup and asks only for the network and the panel", () => {
    expect(manifest.guidedSetup).toBe("http-api");
    expect(manifest.requestedCapabilities).toEqual(["network.request", "presentation.publish"]);
    expect(manifest.ui.surfaces).toEqual(["session-panel"]);
  });

  it("declares /confluence with an icon the client draws and the aliases /cf and /wiki that no core command or alias takes", () => {
    expect(manifest.commands).toHaveLength(1);
    const [command] = manifest.commands;
    expect(command).toMatchObject({
      id: "confluence",
      name: "confluence",
      icon: "book",
      aliases: ["cf", "wiki"],
    });
    expect(COMMAND_ICON.test(command?.icon ?? "")).toBe(true);
    expect(Object.keys(COMMAND_ICONS)).toContain(command?.icon);
    const taken = Object.entries(COMMAND_ALIASES).flatMap(([name, aliases]) => [name, ...aliases]);
    expect(taken).not.toContain("cf");
    expect(taken).not.toContain("wiki");
    expect(taken).not.toContain("confluence");
  });
});

describe("the declarations", () => {
  it("are accepted by the host's descriptor check", () => {
    expect(declarations.length).toBeGreaterThan(0);
    for (const descriptor of declarations)
      expect(
        isContributionDescriptor(descriptor, portableContributionMode, true),
        descriptor.contributionId,
      ).toBe(true);
  });

  it("match the reviewed manifest: the tools exactly, the command by id, name and text", () => {
    const declared = declarations.filter((item) => item.kind === "tool");
    expect(declared).toEqual(manifest.tools);
    const commands = declarations.filter((item) => item.kind === "command");
    expect(commands).toEqual([
      expect.objectContaining({
        contributionId: manifest.commands[0]?.id,
        name: manifest.commands[0]?.name,
        description: manifest.commands[0]?.description,
      }),
    ]);
    expect(declarations.map((item) => item.kind)).toEqual([
      "tool",
      "tool",
      "tool",
      "command",
      "view",
    ]);
  });

  it("register a view that draws exactly the interactions it requires, with no duplicate ids", () => {
    const view = declarations.at(-1);
    expect(view).toMatchObject({ kind: "view", placement: { surface: "session-panel" } });
    const required = (view as unknown as { requiredInteractions: string[] }).requiredInteractions;
    expect(getPublicClientNodeInteractions(root)?.toSorted()).toEqual(required.toSorted());
    const ids = declarations.map((item) => item.contributionId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
