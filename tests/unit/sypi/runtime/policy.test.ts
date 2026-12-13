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
import { MODEL_FALLBACK_SETTINGS } from "../../../../apps/sypi/src/config/domains/model-fallback.ts";
import { subagentsParallel } from "../../../../apps/sypi/src/config/domains/subagents.ts";
import {
  subagentsBranchPrefix,
  subagentsMaxRuntime,
  subagentsWorktreeBase,
  subagentsWorktreeOnExit,
} from "../../../../apps/sypi/src/config/domains/subagent-work.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import type {
  PolicyResult,
  RuntimePolicy,
} from "../../../../apps/sypi/src/runtime/connect-shared.ts";
import type { ControlResult } from "../../../../apps/sypi/src/runtime/control.ts";
import type { SettingCatalogEntry } from "../../../../packages/protocol/src/setting-protection.ts";
import {
  followRuntimePolicy,
  runtimePolicy,
  type CatalogSource,
} from "../../../../apps/sypi/src/runtime/policy.ts";

const fixedCatalog = (entries: readonly SettingCatalogEntry[]): CatalogSource => ({
  read: () => entries,
  subscribe: () => () => undefined,
});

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
    policy: () => runtimePolicy(configFrom(settings, home)),
  };
}

const GENERATED = { generatedNudge: "both", generatedBlock: "none" };
it("starts with no edit format of its own, leaving the runtime's table to choose", () => {
  expect(open().policy().editFormats).toEqual({
    profiles: {},
    models: {},
    readLineNumbers: false,
    enabled: ["whole", "patch", "hashline", "replace", "patchset"],
    fuzzy: 0.95,
    requireRead: true,
    ...GENERATED,
  });
});

it("sends the per-model and per-profile edit formats from the user's files", () => {
  const { policy } = open(
    '[edits.modelFormats]\ngpt = "patch"\nclaude = "hashline"\n[edits.profileFormats]\nwork = "replace"\n',
  );
  expect(policy().editFormats).toEqual({
    profiles: { work: "replace" },
    models: { gpt: "patch", claude: "hashline" },
    readLineNumbers: false,
    enabled: ["whole", "patch", "hashline", "replace", "patchset"],
    fuzzy: 0.95,
    requireRead: true,
    ...GENERATED,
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
    fixedCatalog([]),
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
    plugins: { toolDeadlines: { toolMs: 60_000, userWaitMs: 600_000 }, idleStopMinutes: 5 },
    mcpBudget: { connectMs: 10_000, sessionMs: 1_800_000 },
  });
  expect(policy().plugins.toolDeadlines).not.toHaveProperty("maxMs");

  const tuned = open(
    [
      "[providers]\nmaxInFlight = 5\nretryMaxAttempts = 0\nretryBaseDelayMs = 250\nstreamFirstEventTimeoutSeconds = 30\nstreamIdleTimeoutSeconds = 90",
      "[extensions]\ntoolTimeoutSeconds = 20\nconsentWaitMinutes = 3\n[plugins]\nidleStopMinutes = 0",
      "[tools]\npluginDeadlineSeconds = 90\n[mcp]\nconnectTimeoutSeconds = 4\nsessionMinutes = 120",
    ].join("\n"),
  ).policy();
  expect(tuned).toMatchObject({
    providerRetry: { maxAttempts: 0, baseDelayMs: 250, maxDelayMs: 30_000 },
    providerStall: { firstEventMs: 30_000, idleMs: 90_000 },
    providerMaxInFlight: 5,
    plugins: { toolDeadlines: { toolMs: 20_000, userWaitMs: 180_000, maxMs: 90_000 } },
    mcpBudget: { connectMs: 4000, sessionMs: 7_200_000 },
  });
  expect(tuned.plugins.idleStopMinutes).toBe(0);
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
    fixedCatalog([]),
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
  expect(open().policy().modelRequest).toEqual({
    sampling: {},
    cacheRetention: "short",
  });
  const tuned = open(
    '[models]\ntemperature = "0.7"\ntopK = 40\ntextVerbosity = "low"\nopenrouterVariant = "nitro"\ntierOpenai = "flex"',
  ).policy();
  expect(tuned.modelRequest).toEqual({
    sampling: { temperature: 0.7, topK: 40, textVerbosity: "low" },
    openrouterVariant: "nitro",
    openaiTier: "flex",
    cacheRetention: "short",
  });
});

it("sends a tier chosen per model, and refuses a word that is no tier", () => {
  expect(
    open('[models.modelTiers]\n"gpt-5" = "priority"\n"claude-opus-5-5" = "fast"').policy()
      .modelRequest,
  ).toMatchObject({ modelTiers: { "gpt-5": "priority", "claude-opus-5-5": "fast" } });
  expect(open('[models.modelTiers]\n"gpt-5" = "turbo"').policy().modelRequest).not.toHaveProperty(
    "modelTiers",
  );
});

it("sends the model chain with the runtime's reference names, and nothing until one is set", () => {
  expect(open().policy().modelFallback).toEqual({ chain: [], revert: "next-turn", on: "all" });
  const chained = open(
    '[models]\nfallbackRevert = "stay"\nfallbackOn = "rate-limit"\n[[models.fallbackChain]]\ncredential = "c1"\nmodel = "m1"',
  ).policy();
  expect(chained.modelFallback).toEqual({
    chain: [{ credentialReference: "c1", modelReference: "m1" }],
    revert: "stay",
    on: "rate-limit",
  });
});

it("refuses a model chain with a step missing its model", () => {
  const { settings } = open();
  const chain = MODEL_FALLBACK_SETTINGS.find((setting) => setting.id === "models.fallbackChain");
  expect(chain?.parse([{ credential: "c1" }] as never)).toHaveProperty("error");
  expect(settings.set(chain as never, [{ credential: "c1" }] as never)).toMatchObject({
    ok: false,
  });
});

it("refuses a sampling value out of range and keeps what was set", () => {
  const { settings } = open();
  const temperature = MODEL_TUNING_SETTINGS.find((setting) => setting.id === "models.temperature");
  expect(temperature?.parse("2.5")).toHaveProperty("error");
  expect(temperature?.parse("1.5")).toEqual({ value: "1.5" });
  expect(settings.set(temperature as never, "-1" as never)).toMatchObject({ ok: false });
});

const entry = (id: string, value: string): SettingCatalogEntry => ({
  id,
  type: "string",
  description: `About ${id}. ${"d".repeat(300)}`,
  sensitive: false,
  value,
  live: true,
  global: true,
});

/** A policy follower over a catalog of 3000 settings whose values the test changes. */
function follow(reply: (policy: RuntimePolicy) => PolicyResult = () => ({ ok: true })) {
  const attached = new Set<() => void>();
  const { settings } = open();
  const config = createStore(configFrom(settings, join(root, "home")));
  const client = createClientStore({ schedule: () => () => undefined });
  const values = new Map(Array.from({ length: 3000 }, (_, i) => [`bulk.s${i}`, "v"]));
  const sent: RuntimePolicy[] = [];
  const catalog: CatalogSource = {
    read: () => [...values].map(([id, value]) => entry(id, value)),
    subscribe: () => () => undefined,
  };
  const stop = followRuntimePolicy(
    {
      setPolicy: (policy) => {
        sent.push(policy);
        return Promise.resolve(reply(policy));
      },
      onAttach: (listener) => {
        attached.add(listener);
        return () => void attached.delete(listener);
      },
    },
    config,
    client,
    catalog,
  );
  const attach = () => attached.forEach((listener) => listener());
  const change = (id: string, value: string) => {
    values.set(id, value);
    config.set((c) => ({ ...c }));
  };
  const said = () =>
    Object.values(client.get().entities.blocks)
      .map((block) => block.text)
      .join("\n");
  return { sent, change, stop, said, client, config, values, attach };
}

it("sends the catalog whole once, then only the values that changed, in a small frame", async () => {
  const { sent, change, stop } = follow();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  const whole = sent[0]?.addresses;
  expect(whole?.settingCatalog?.entries).toHaveLength(3000);
  expect(whole?.settingValues).toBeUndefined();

  change("bulk.s5", "w");
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  const delta = sent[1]?.addresses;
  expect(delta?.settingCatalog).toBeUndefined();
  expect(delta?.settingValues).toEqual({
    revision: whole?.settingCatalog?.revision,
    values: { "bulk.s5": "w" },
    sources: { "bulk.s5": "default" },
  });
  expect(JSON.stringify(sent[1]).length).toBeLessThan(JSON.stringify(sent[0]).length / 20);
  stop();
});

it("sends nothing when neither the policy nor a value changed", async () => {
  const { sent, config, stop } = follow();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  config.set((c) => ({ ...c }));
  await Promise.resolve();
  expect(sent).toHaveLength(1);
  stop();
});
it("sends the whole catalog again, without a notice, when the runtime says it lacks it", async () => {
  let stale = false;
  const { sent, change, stop, said, client } = follow(() => {
    if (!stale) return { ok: true };
    stale = false;
    return { ok: true, catalogStale: true };
  });
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  stale = true;
  change("bulk.s1", "x");
  await vi.waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[1]?.addresses.settingValues).toBeDefined();
  expect(sent[2]?.addresses.settingCatalog?.entries).toHaveLength(3000);
  expect(sent[2]?.addresses.settingCatalog?.entries.find((e) => e.id === "bulk.s1")?.value).toBe(
    "x",
  );
  client.flush();
  expect(said()).toBe("");
  stop();
});

it("keeps a refused delta unacknowledged, so the next push still carries that value", async () => {
  let refuse = false;
  const { sent, change, stop } = follow(() =>
    refuse ? { ok: false, reason: "no" } : { ok: true },
  );
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  refuse = true;
  change("bulk.s2", "y");
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  refuse = false;
  change("bulk.s3", "z");
  await vi.waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[2]?.addresses.settingValues?.values).toEqual({ "bulk.s2": "y", "bulk.s3": "z" });
  stop();
});

it("sends the whole catalog and policy again to a runtime attached with nothing changed", async () => {
  const { sent, attach, stop } = follow();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  attach();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.addresses.settingCatalog?.entries).toHaveLength(3000);
  expect(sent[1]?.childParallel).toBe(sent[0]?.childParallel);
  stop();
});
