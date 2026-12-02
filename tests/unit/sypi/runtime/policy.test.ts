import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { addressesModelWrites } from "../../../../apps/sypi/src/config/domains/addresses.ts";
import {
  editsModelFormats,
  editsProfileFormats,
} from "../../../../apps/sypi/src/config/domains/edits.ts";
import { MODEL_TUNING_SETTINGS } from "../../../../apps/sypi/src/config/domains/model-tuning.ts";
import { subagentsParallel } from "../../../../apps/sypi/src/config/domains/subagents.ts";
import {
  subagentsBranchPrefix,
  subagentsMaxRuntime,
  subagentsWorktreeBase,
  subagentsWorktreeOnExit,
} from "../../../../apps/sypi/src/config/domains/subagent-work.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { settingCatalog } from "../../../../apps/sypi/src/config/catalog.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import type { RuntimePolicy } from "../../../../apps/sypi/src/runtime/connect-shared.ts";
import type { ControlResult } from "../../../../apps/sypi/src/runtime/control.ts";
import { followRuntimePolicy, runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";

let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

function open(globalToml = "") {
  root = mkdtempSync(join(tmpdir(), "sypi-policy-"));
  const home = join(root, "home");
  const workspace = join(root, "work");
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(workspace);
  if (globalToml !== "") writeFileSync(join(home, "config", "a.toml"), globalToml);
  const settings = new Settings({ registry: SETTINGS, home, workspace, profile: "work" });
  return {
    settings,
    policy: () => runtimePolicy(configFrom(settings, home), settingCatalog(SETTINGS, settings)),
  };
}

it("starts with no edit format of its own, leaving the runtime's table to choose", () => {
  expect(open().policy().editFormats).toEqual({ profiles: {}, models: {}, readLineNumbers: false });
});

it("sends the per-model and per-profile edit formats from the user's files", () => {
  const { policy } = open(
    '[edits.modelFormats]\ngpt = "patch"\nclaude = "hashline"\n[edits.profileFormats]\nwork = "replace"\n',
  );
  expect(policy().editFormats).toEqual({
    profiles: { work: "replace" },
    models: { gpt: "patch", claude: "hashline" },
    readLineNumbers: false,
  });
});

it("a changed setting changes the policy, and an unknown format is refused", () => {
  const { settings, policy } = open();
  expect(settings.set(editsModelFormats, { kimi: "whole" })).toEqual({ ok: true });
  expect(policy().editFormats.models).toEqual({ kimi: "whole" });
  expect(settings.set(editsProfileFormats, { work: "diff" as never })).toMatchObject({ ok: false });
  expect(policy().editFormats.profiles).toEqual({});
});

it("tells the runtime how many agents may run at once: four unless the setting says otherwise", () => {
  const { settings, policy } = open();
  expect(policy().childParallel).toBe(4);
  expect(settings.set(subagentsParallel, 7)).toEqual({ ok: true });
  expect(policy().childParallel).toBe(7);
  expect(settings.set(subagentsParallel, 0)).toMatchObject({ ok: false });
  expect(policy().childParallel).toBe(7);
});

it("tells the runtime where isolated agents work and when their work is merged or stopped", () => {
  const { settings, policy } = open();
  expect(policy().childWork).toEqual({
    worktreeBase: "",
    branchPrefix: "sypi/child-",
    keepWorktrees: false,
    isolation: true,
    autoApply: false,
    maxRuntimeSeconds: 0,
  });
  expect(settings.set(subagentsWorktreeOnExit, "keep-all")).toEqual({ ok: true });
  expect(settings.set(subagentsMaxRuntime, 600)).toEqual({ ok: true });
  expect(settings.set(subagentsWorktreeBase, "relative")).toMatchObject({ ok: false });
  expect(settings.set(subagentsBranchPrefix, "a..b")).toMatchObject({ ok: false });
  expect(policy().childWork).toMatchObject({ keepWorktrees: true, maxRuntimeSeconds: 600 });
});

it("tells the person when the runtime refuses the policy, and sends it again on the next change", async () => {
  const { settings } = open();
  const client = createClientStore({ schedule: () => () => undefined });
  client.switchSession("s1");
  const config = createStore(configFrom(settings, join(root, "home")));
  const sent: RuntimePolicy[] = [];
  let reply: ControlResult = { ok: false, reason: "policy locked" };
  const stop = followRuntimePolicy(
    {
      setPolicy: (policy) => {
        sent.push(policy);
        return Promise.resolve(reply);
      },
    },
    config,
    client,
    () => [],
  );
  const said = () =>
    Object.values(client.get().entities.blocks)
      .map((block) => block.text)
      .join("\n");
  await vi.waitFor(() => {
    client.flush();
    expect(said()).toContain("policy locked");
  });

  reply = { ok: true };
  config.set((c) => ({ ...c, subagents: { ...c.subagents, parallel: c.subagents.parallel + 1 } }));
  expect(sent).toHaveLength(2);
  stop();
});

it("sends model writes as off until the user allows them, and follows the change", () => {
  const { settings, policy } = open();
  expect(policy().addresses).toMatchObject({ modelWrites: false, replyPerMinute: 6 });
  expect(settings.set(addressesModelWrites, "allowed")).toEqual({ ok: true });
  expect(policy().addresses).toMatchObject({ modelWrites: true, replyPerMinute: 6 });
  expect(settings.set(addressesModelWrites, "yes" as never)).toMatchObject({ ok: false });
  expect(policy().addresses).toMatchObject({ modelWrites: true, replyPerMinute: 6 });
});

it("sends the transport budgets in the runtime's own units, and leaves its tool ceiling alone by default", () => {
  const { policy } = open();
  expect(policy()).toMatchObject({
    providerRetry: { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 30_000 },
    providerStall: { firstEventMs: 0, idleMs: 0 },
    providerMaxInFlight: 2,
    pluginToolDeadlines: { toolMs: 60_000, userWaitMs: 600_000 },
    mcpBudget: { connectMs: 10_000, sessionMs: 1_800_000 },
  });
  expect(policy().pluginToolDeadlines).not.toHaveProperty("maxMs");

  const tuned = open(
    [
      "[providers]\nmaxInFlight = 5\nretryMaxAttempts = 0\nretryBaseDelayMs = 250\nstreamFirstEventTimeoutSeconds = 30\nstreamIdleTimeoutSeconds = 90",
      "[tools]\npluginDeadlineSeconds = 90",
      "[extensions]\ntoolTimeoutSeconds = 20\nconsentWaitMinutes = 3",
      "[mcp]\nconnectTimeoutSeconds = 4\nsessionMinutes = 120",
    ].join("\n"),
  ).policy();
  expect(tuned).toMatchObject({
    providerRetry: { maxAttempts: 0, baseDelayMs: 250, maxDelayMs: 30_000 },
    providerStall: { firstEventMs: 30_000, idleMs: 90_000 },
    providerMaxInFlight: 5,
    pluginToolDeadlines: { toolMs: 20_000, userWaitMs: 180_000, maxMs: 90_000 },
    mcpBudget: { connectMs: 4000, sessionMs: 7_200_000 },
  });
});

it("sends one policy at a time, and the latest change once the one in flight settles", async () => {
  const { settings } = open();
  const client = createClientStore({ schedule: () => () => undefined });
  const config = createStore(configFrom(settings, join(root, "home")));
  const sent: RuntimePolicy[] = [];
  const replies: ((result: ControlResult) => void)[] = [];
  const stop = followRuntimePolicy(
    {
      setPolicy: (policy) => {
        sent.push(policy);
        return new Promise((resolve) => replies.push(resolve));
      },
    },
    config,
    client,
    () => [],
  );
  const bump = () =>
    config.set((c) => ({
      ...c,
      subagents: { ...c.subagents, parallel: c.subagents.parallel + 1 },
    }));
  const first = sent[0]?.childParallel ?? 0;
  bump();
  bump();
  expect(sent).toHaveLength(1);
  replies[0]?.({ ok: true });
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.childParallel).toBe(first + 2);
  replies[1]?.({ ok: true });
  stop();
});

it("sends no sampling, tier or variant until one is set, and only what is set", () => {
  expect(open().policy().modelRequest).toEqual({ sampling: {} });
  const tuned = open(
    '[models]\ntemperature = "0.7"\ntopK = 40\ntextVerbosity = "low"\nopenrouterVariant = "nitro"\ntierOpenai = "flex"',
  ).policy();
  expect(tuned.modelRequest).toEqual({
    sampling: { temperature: 0.7, topK: 40, textVerbosity: "low" },
    openrouterVariant: "nitro",
    openaiTier: "flex",
  });
});

it("refuses a sampling value out of range and keeps what was set", () => {
  const { settings } = open();
  const temperature = MODEL_TUNING_SETTINGS.find((setting) => setting.id === "models.temperature");
  expect(temperature?.parse("2.5")).toHaveProperty("error");
  expect(temperature?.parse("1.5")).toEqual({ value: "1.5" });
  expect(settings.set(temperature as never, "-1" as never)).toMatchObject({ ok: false });
});
