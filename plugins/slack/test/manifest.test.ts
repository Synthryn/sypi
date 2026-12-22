import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isContributionDescriptor } from "../../../packages/protocol/src/plugin-contribution-validation.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { readPluginManifestImpact } from "../../../packages/runtime/src/plugins/manifest.ts";
import { ACTION, declarations, root } from "../src/declarations.ts";
import { INTERACTIONS } from "../src/panel.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { createHarness, placeholderValid } from "./harness.ts";

describe("what the host is told", () => {
  it("is a manifest the host's own reader accepts, with the command's icon and alias", async () => {
    const work = await mkdtemp(join(await realpath(tmpdir()), "slack-manifest-"));
    try {
      // The package carries the manifest on one line (the build writes plugin-manifest.json so).
      await writeFile(join(work, "plugin-manifest.json"), `${JSON.stringify(manifest)}\n`);
      const result = await readPluginManifestImpact({
        rootDirectory: work,
        manifestPaths: ["plugin-manifest.json"],
        requested: [manifest.identity],
      });
      expect(result.status).toBe("disclosed");
      const found = result.status === "disclosed" ? result.manifests[0] : undefined;
      expect(found?.commands[0]).toMatchObject({ name: "slack", icon: "inbox", aliases: ["sl"] });
      expect(found?.secretSettings).toEqual([
        { id: "token", label: expect.any(String), keyed: false },
      ]);
      expect(found?.requestedCapabilities).toEqual([
        "network.request",
        "presentation.publish",
        "secret.read",
        "channel",
      ]);
      expect(found?.channels).toEqual([{ id: "slack", label: "Slack", hosts: ["*.slack.com"] }]);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it("declares the three tools with a description and unique ids, the writing one asking on every call", () => {
    const tools = manifest.tools as unknown as {
      contributionId: string;
      consent: Record<string, unknown>;
      description: string;
    }[];
    expect(tools.map((tool) => tool.contributionId)).toEqual([
      "slack_search",
      "slack_read_channel",
      "slack_post",
    ]);
    expect(Object.keys(manifest.toolTitles).toSorted()).toEqual(
      tools.map((tool) => tool.contributionId).toSorted(),
    );
    expect(tools.map((tool) => tool.consent)).toEqual([
      { family: "plugin", capability: "tool.invoke", readOnly: true },
      { family: "plugin", capability: "tool.invoke", readOnly: true },
      { family: "plugin", capability: "tool.invoke", everyCall: true },
    ]);
  });

  it("registers contributions the host accepts, none twice, and a view that draws what it requires", () => {
    const mode = { ...portableContributionMode, interactions: [...INTERACTIONS] };
    expect(declarations).toHaveLength(5);
    for (const descriptor of declarations)
      expect(
        isContributionDescriptor(descriptor, mode, true),
        JSON.stringify(descriptor).slice(0, 200),
      ).toBe(true);
    const names = declarations.map((descriptor) => descriptor.contributionId);
    expect(new Set(names).size).toBe(names.length);
    const view = declarations.at(-1);
    expect(view).toMatchObject({
      kind: "view",
      contributionId: "slack-view",
      actionHandler: ACTION,
    });
    expect(placeholderValid()).toBe(true);
    expect(root.children.map((node) => node.kind).toSorted()).toEqual(["button", "input", "text"]);
    // Every command the manifest declares is registered under the same name.
    const commands = declarations
      .filter((descriptor) => descriptor.kind === "command")
      .map((descriptor) => descriptor.contributionId);
    expect(commands).toEqual(manifest.commands.map((command) => command.id));
  });

  it("answers every tool the manifest declares, and a handler it does not declare is refused", async () => {
    const inputs: Record<string, [Record<string, unknown>, Record<string, unknown>]> = {
      slack_search: [{ query: "deploy" }, { type: "slack.search" }],
      slack_read_channel: [{ channel: "general" }, { type: "slack.messages" }],
      slack_post: [{ channel: "general", text: "hi" }, { status: "expired" }],
    };
    expect(manifest.tools.map((tool) => tool.contributionId).toSorted()).toEqual(
      Object.keys(inputs).toSorted(),
    );
    expect(manifest.tools).not.toHaveLength(0);
    const h = createHarness();
    for (const tool of manifest.tools) {
      const [input, answer] = inputs[tool.contributionId] ?? [];
      // A short deadline settles the writing tool as expired without a user answer: still an answer.
      expect(
        await h.invoke(tool.contributionId, input as never, 3010),
        tool.contributionId,
      ).toMatchObject(answer as never);
    }
    await expect(h.invoke("slack_undeclared", {})).rejects.toThrow(/./u);
  });

  it("offers the share menus on a message and on code, through the command", () => {
    expect(manifest.menus).toEqual([
      expect.objectContaining({ target: "message", command: "slack", prefill: "share" }),
      expect.objectContaining({ target: "code", command: "slack", prefill: "code" }),
    ]);
    expect(
      manifest.menus.every((menu) =>
        manifest.commands.some((command) => command.name === menu.command),
      ),
    ).toBe(true);
  });
});
