import { describe, expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { placeholderValid } from "./harness.ts";

describe("what the host is told", () => {
  it("is a manifest the host accepts, with every declaration valid and no command or alias taken", () => {
    expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
  });

  it("registers a placeholder view the host accepts", () => {
    expect(placeholderValid()).toBe(true);
  });

  it("names read-only tools, and a writing one that asks on every call", () => {
    expect(manifest.tools.map((tool) => [tool.contributionId, tool.consent])).toEqual([
      ["gitlab_read", { family: "plugin", capability: "tool.invoke", readOnly: true }],
      ["gitlab_comment", { family: "plugin", capability: "tool.invoke", everyCall: true }],
      ["gitlab_mr_create", { family: "plugin", capability: "tool.invoke", everyCall: true }],
      ["address", { family: "plugin", capability: "tool.invoke", readOnly: true }],
      ["address-list", { family: "plugin", capability: "tool.invoke", readOnly: true }],
    ]);
    expect(Object.keys(manifest.toolTitles).toSorted()).toEqual([
      "address",
      "address-list",
      "gitlab_comment",
      "gitlab_mr_create",
      "gitlab_read",
    ]);
  });

  it("asks for the network and the panel only, and offers the guided HTTP setup", () => {
    expect(manifest.requestedCapabilities).toEqual(["network.request", "presentation.publish"]);
    expect(manifest.guidedSetup).toBe("http-api");
    expect(manifest.commands).toHaveLength(1);
    expect(manifest.commands[0]).toMatchObject({ name: "gitlab", aliases: ["gl"] });
  });
});
