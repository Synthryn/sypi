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

  it("names a read-only tool, and a writing one that asks on every call", () => {
    expect(manifest.tools.map((tool) => [tool.contributionId, tool.consent])).toEqual([
      ["discord_read_channel", { family: "plugin", capability: "tool.invoke", readOnly: true }],
      ["discord_post", { family: "plugin", capability: "tool.invoke", everyCall: true }],
    ]);
    expect(Object.keys(manifest.toolTitles).toSorted()).toEqual([
      "discord_post",
      "discord_read_channel",
    ]);
  });

  it("asks for the network, the panel, the token and the channel, and offers the guided HTTP setup", () => {
    expect(manifest.requestedCapabilities).toEqual([
      "network.request",
      "presentation.publish",
      "secret.read",
      "channel",
    ]);
    expect(manifest.channels).toEqual([
      { id: "discord", label: "Discord", hosts: ["*.discord.gg"] },
    ]);
    expect(manifest.settings.map((setting) => setting.id)).toEqual([
      "discordSenders",
      "discordApprovers",
      "discordChannels",
      "discordMentionReply",
    ]);
    expect(manifest.guidedSetup).toBe("http-api");
    expect(manifest.commands[0]).toMatchObject({ name: "discord", icon: "quote", aliases: ["dc"] });
  });

  it("offers the share menus on a message and on code, through the command", () => {
    expect(manifest.menus).toEqual([
      expect.objectContaining({ target: "message", command: "discord", prefill: "share" }),
      expect.objectContaining({ target: "code", command: "discord", prefill: "code" }),
    ]);
  });
});
