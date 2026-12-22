import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { MODEL_FALLBACK_SETTINGS } from "../../../../apps/sypi/src/config/domains/model-fallback.ts";
import { MODEL_TUNING_SETTINGS } from "../../../../apps/sypi/src/config/domains/model-tuning.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { runtimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";

let root = "";
const temporaryRoots: string[] = [];
afterEach(() => {
  for (const made of temporaryRoots.splice(0)) rmSync(made, { recursive: true, force: true });
});

function open(globalToml = "") {
  root = mkdtempSync(join(tmpdir(), "sypi-policy-models-"));
  temporaryRoots.push(root);
  const home = join(root, "home");
  const workspace = join(root, "work");
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(workspace);
  if (globalToml !== "") writeFileSync(join(home, "config", "a.toml"), globalToml);
  const settings = new Settings({ registry: SETTINGS, home, workspace, profile: "work" });
  return { policy: () => runtimePolicy(configFrom(settings, home)) };
}

it("sends the cache retention as chosen and nothing when it is off", () => {
  expect(open('[models]\ncacheRetention = "long"').policy().modelRequest.cacheRetention).toBe(
    "long",
  );
  expect(open('[models]\ncacheRetention = "off"').policy().modelRequest).toEqual({
    sampling: {},
    connectionPrewarm: true,
    nativeSearch: true,
  });
});

it("leaves connectionPrewarm out of the request when it is turned off", () => {
  expect(open("[models]\nconnectionPrewarm = false").policy().modelRequest).toEqual({
    sampling: {},
    cacheRetention: "short",
    nativeSearch: true,
  });
});

it("leaves nativeSearch out of the request when openaiNativeSearch is off", () => {
  expect(open('[models]\nopenaiNativeSearch = "off"').policy().modelRequest).not.toHaveProperty(
    "nativeSearch",
  );
});

it("sends no sampling, tier or variant until one is set, and only what is set", () => {
  expect(open().policy().modelRequest).toEqual({
    sampling: {},
    cacheRetention: "short",
    connectionPrewarm: true,
    nativeSearch: true,
  });
  const tuned = open(
    '[models]\ntemperature = "0.7"\ntopK = 40\ntextVerbosity = "low"\nopenrouterVariant = "nitro"\ntierOpenai = "flex"',
  ).policy();
  expect(tuned.modelRequest).toEqual({
    sampling: { temperature: 0.7, topK: 40, textVerbosity: "low" },
    openrouterVariant: "nitro",
    openaiTier: "flex",
    cacheRetention: "short",
    connectionPrewarm: true,
    nativeSearch: true,
  });
});

it("sends chosen context windows and refuses one that is not a whole token count", () => {
  expect(
    open('[models.contextWindows]\n"claude-sonnet" = 1000000').policy().modelRequest.contextWindows,
  ).toEqual({ "claude-sonnet": 1_000_000 });
  expect(open().policy().modelRequest.contextWindows).toBeUndefined();
  const windows = MODEL_TUNING_SETTINGS.find((setting) => setting.id === "models.contextWindows");
  expect(windows?.parse({ m: 12 })).toHaveProperty("error");
  expect(windows?.parse({ m: 1.5e6 })).toEqual({ value: { m: 1_500_000 } });
});

it("sends disabled providers as a list, and none by default", () => {
  expect(open().policy().disabledProviders).toEqual([]);
  expect(open('[models]\ndisabledProviders = "groq, openai"').policy().disabledProviders).toEqual([
    "groq",
    "openai",
  ]);
});

it("sends model sources with the provider's own list first, and only it by default", () => {
  expect(open().policy().modelSources).toEqual(["provider"]);
  expect(open('[models]\nsources = "models.dev, openrouter"').policy().modelSources).toEqual([
    "provider",
    "models.dev",
    "openrouter",
  ]);
  // The provider's own list leads wherever it is written, and a repeated source counts once.
  expect(
    open('[models]\nsources = "openrouter,provider,openrouter"').policy().modelSources,
  ).toEqual(["provider", "openrouter"]);
  const sources = SETTINGS.get("models.sources");
  expect(sources?.parse("provider, pi.dev")).toEqual({ value: "provider, pi.dev" });
  expect(sources?.parse("provider, nonsense")).toHaveProperty("error");
});

it("sends a chain per role beside the shared chain, and refuses an unknown role", () => {
  const roled = open(
    '[models]\n[[models.fallbackChains.fast]]\ncredential = "c1"\nmodel = "m1"',
  ).policy();
  expect(roled.modelFallback.roleChains).toEqual({
    fast: [{ credentialReference: "c1", modelReference: "m1" }],
  });
  expect(open().policy().modelFallback).not.toHaveProperty("roleChains");
  const chains = MODEL_FALLBACK_SETTINGS.find((setting) => setting.id === "models.fallbackChains");
  expect(chains?.parse({ nope: [] })).toHaveProperty("error");
  expect(chains?.parse({ "codex/*": [] })).toEqual({ value: { "codex/*": [] } });
  expect(chains?.parse({ fast: [{ credential: "c" }] })).toHaveProperty("error");
});

it("sends a chain keyed by family/model apart from the role chains", () => {
  const keyed = open(
    '[models]\n[[models.fallbackChains."codex/*"]]\ncredential = "c1"\nmodel = "m1"\n[[models.fallbackChains.fast]]\ncredential = "c2"\nmodel = "m2"',
  ).policy();
  expect(keyed.modelFallback.modelChains).toEqual({
    "codex/*": [{ credentialReference: "c1", modelReference: "m1" }],
  });
  expect(keyed.modelFallback.roleChains).toEqual({
    fast: [{ credentialReference: "c2", modelReference: "m2" }],
  });
});

it("sends context promotion targets only when promotion is on", () => {
  const targets =
    '[models.contextPromotionTargets]\n"anthropic/*" = { credential = "anthropic-max", model = "claude-big" }';
  expect(open(targets).policy().modelFallback.promotion).toBeUndefined();
  expect(
    open(`[models]\ncontextPromotion = "on"\n${targets}`).policy().modelFallback.promotion,
  ).toEqual({
    targets: {
      "anthropic/*": { credentialReference: "anthropic-max", modelReference: "claude-big" },
    },
  });
  expect(
    open('[models]\ncontextPromotion = "on"').policy().modelFallback.promotion,
  ).toBeUndefined();
});

it("selects accounts by headroom only when asked, and leaves the default policy without quota", () => {
  expect(open().policy().modelFallback).not.toHaveProperty("quota");
  expect(open('[models]\naccountSelection = "headroom"').policy().modelFallback).toHaveProperty(
    "quota",
    { reservePct: 10, accounts: [], select: "headroom" },
  );
  expect(open('[models]\naccountRouting = "on"').policy().modelFallback).toHaveProperty("quota", {
    reservePct: 10,
    accounts: [],
  });
});
