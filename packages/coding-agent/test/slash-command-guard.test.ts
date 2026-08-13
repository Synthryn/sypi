import { describe, expect, it } from "vitest";
import {
  findUnknownSlashCommand,
  resolveBuiltinSlashCommandAlias,
} from "../src/core/slash-commands.ts";
import { createHarness } from "./test-harness.ts";

describe("findUnknownSlashCommand", () => {
  it("allows builtins and registered commands", () => {
    expect(findUnknownSlashCommand("/model", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/models", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/clone", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/quit", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/q", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/continue", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/rename", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/code-review", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/cost", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/setup", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/providers", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/permissions", [])).toMatchObject({ name: "permissions" });
    expect(findUnknownSlashCommand("/export archive.html", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/import backup.jsonl", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/debug", [])).toBeUndefined();
    expect(findUnknownSlashCommand("/review changes", ["review"])).toBeUndefined();
  });

  it("routes bare compatibility aliases to canonical destinations", () => {
    expect(resolveBuiltinSlashCommandAlias("/models anthropic/sonnet")).toBe(
      "/model anthropic/sonnet",
    );
    expect(resolveBuiltinSlashCommandAlias("/continue")).toBe("/resume");
    expect(resolveBuiltinSlashCommandAlias("/continue latest")).toBe("/continue latest");
    expect(resolveBuiltinSlashCommandAlias("/export")).toBe("/session");
    expect(resolveBuiltinSlashCommandAlias("/export archive.html")).toBe("/export archive.html");
    expect(resolveBuiltinSlashCommandAlias("/import")).toBe("/session");
    expect(resolveBuiltinSlashCommandAlias("/import backup.jsonl")).toBe("/import backup.jsonl");
    expect(resolveBuiltinSlashCommandAlias("/rename release")).toBe("/name release");
    expect(resolveBuiltinSlashCommandAlias("/clone")).toBe("/fork");
    expect(resolveBuiltinSlashCommandAlias("/quit")).toBe("/exit");
    expect(resolveBuiltinSlashCommandAlias("/q")).toBe("/exit");
    expect(resolveBuiltinSlashCommandAlias("/q now")).toBe("/q now");
    expect(resolveBuiltinSlashCommandAlias("/config")).toBe("/settings");
    expect(resolveBuiltinSlashCommandAlias("/profile")).toBe("/settings profiles");
    expect(resolveBuiltinSlashCommandAlias("/theme")).toBe("/settings appearance/theme");
    expect(resolveBuiltinSlashCommandAlias("/presentation")).toBe(
      "/settings appearance/presentation",
    );
    expect(resolveBuiltinSlashCommandAlias("/provider")).toBe("/settings models");
    expect(resolveBuiltinSlashCommandAlias("/profile personal")).toBe("/profile personal");
    expect(resolveBuiltinSlashCommandAlias("/theme maple")).toBe("/theme maple");
    expect(resolveBuiltinSlashCommandAlias("/provider model/provider")).toBe(
      "/provider model/provider",
    );
    expect(resolveBuiltinSlashCommandAlias("/providers")).toBe("/settings models");
    expect(resolveBuiltinSlashCommandAlias("/permissions")).toBe("/permissions");
    expect(resolveBuiltinSlashCommandAlias("/setup")).toBe("/settings models");
    expect(resolveBuiltinSlashCommandAlias("/setup providers")).toBe("/setup providers");
    expect(resolveBuiltinSlashCommandAlias("/code-review changes")).toBe("/review changes");
    expect(resolveBuiltinSlashCommandAlias("/cost")).toBe("/usage provider");
    expect(resolveBuiltinSlashCommandAlias("/cost anthropic")).toBe("/usage provider anthropic");
    expect(resolveBuiltinSlashCommandAlias("/model anthropic/sonnet")).toBe(
      "/model anthropic/sonnet",
    );
    expect(resolveBuiltinSlashCommandAlias("plain text")).toBe("plain text");
  });

  it("allows skill invocations and non-command text", () => {
    for (const text of [
      "/skill:review diff",
      "hello /review",
      " /review",
      "/usr/local/bin",
      "/review\nnow",
      "/review\r\nnow",
    ]) {
      expect(findUnknownSlashCommand(text, [])).toBeUndefined();
    }
  });

  it("blocks unknown commands with an honest nearest match", () => {
    expect(findUnknownSlashCommand("/copy", [])).toBeDefined();
    expect(findUnknownSlashCommand("/hotkeys", [])).toBeDefined();
    expect(findUnknownSlashCommand("/comapct", [])).toEqual({
      name: "comapct",
      suggestion: "compact",
    });
    expect(findUnknownSlashCommand("/zzzzzzzz", [])).toEqual({ name: "zzzzzzzz" });
  });

  it("does not send an unknown command to the model", async () => {
    const harness = await createHarness();
    try {
      await harness.session.prompt("/comapct");
      expect(harness.faux.callCount).toBe(0);
    } finally {
      harness.cleanup();
    }
  });
});
