import { describe, expect, it } from "vitest";
import {
  createSubagentCooldownRegistry,
  createSubagentQuirkRegistry,
  decaySubagentEffort,
  describeSubagentCatalogMiss,
  gateSubagentOfferedModels,
  isSubagentExhaustionSignal,
  subagentCredentialValid,
  subagentProviderAuthed,
  subagentStepAvailability,
  toSubagentProfile,
  walkSubagentFallback,
  type SubagentAuthMap,
  type SubagentFallbackStep,
} from "../src/index.ts";

const NOW = 1_900_000_000_000;

describe("subagent facade", () => {
  it("reports an unavailable model without probing a host catalog", () => {
    expect(describeSubagentCatalogMiss("example/model")).toBe(
      'model "example/model" not found in the shipped snapshot',
    );
  });

  it("projects only valid child-prompt style switches from the effective profile", () => {
    expect(
      toSubagentProfile({
        name: "work",
        body: { style: { terseOutput: false, minimalSolution: "invalid" }, future: true },
      }),
    ).toEqual({
      name: "work",
      body: { style: { terseOutput: false, minimalSolution: "invalid" }, future: true },
      style: { terseOutput: false },
    });
  });

  it("fails malformed profile-owned tool ceilings closed", () => {
    const profile = toSubagentProfile({
      name: "locked",
      body: { tools: "read", subagentTools: "read" },
    });
    expect(profile.tools).toEqual([]);
    expect(profile.subagentTools).toEqual([]);
  });
});

describe("subagent auth policy", () => {
  it("validates credentials, Codex login inheritance, and offered models", () => {
    const auth: SubagentAuthMap = {
      anthropic: { type: "api_key", key: "anthropic" },
      "openai-codex": { type: "oauth", access: "codex", expires: NOW + 1 },
    };
    expect(subagentCredentialValid({ type: "api_key", key: "key" }, NOW)).toBe(true);
    expect(subagentCredentialValid({ type: "api_key", key: "" }, NOW)).toBe(false);
    expect(subagentCredentialValid({ type: "oauth", access: "token", expires: NOW - 1 }, NOW)).toBe(
      false,
    );
    expect(subagentProviderAuthed("openai", auth, NOW)).toBe(true);
    expect(
      gateSubagentOfferedModels(
        [
          { provider: "anthropic", id: "claude" },
          { provider: "openai", id: "gpt" },
          { provider: "xai", id: "grok" },
        ],
        auth,
        NOW,
      ).map((model) => model.id),
    ).toEqual(["claude", "gpt"]);
  });

  it("distinguishes runtime availability states", () => {
    const auth: SubagentAuthMap = {
      "openai-codex": { type: "oauth", access: "codex", expires: NOW + 1 },
    };
    const step: SubagentFallbackStep = {
      provider: "openai-codex",
      model: "gpt-5.6-terra",
    };
    const quirks = createSubagentQuirkRegistry();
    quirks.noteEngineUnavailable("openai-codex/gpt-5.6-terra");
    expect(subagentStepAvailability(step, auth, NOW, quirks)).toBe("engine-unavailable");
    expect(subagentStepAvailability(step, {}, NOW)).toBe("not-authed");
    const cooldowns = createSubagentCooldownRegistry(() => NOW);
    cooldowns.noteExhausted("openai-codex");
    expect(subagentStepAvailability(step, auth, NOW, undefined, cooldowns)).toBe("cooling-down");
    expect(cooldowns.isCoolingDown("openai-codex", NOW + 300_000)).toBe(false);
  });

  it("walks authenticated fallback steps and decays effort", () => {
    const result = walkSubagentFallback(
      [
        { provider: "xai", model: "grok", effort: "max" },
        { provider: "anthropic", model: "claude", effort: "max" },
      ],
      {
        auth: { anthropic: { type: "api_key", key: "key" } },
        routing: "openrouter-last",
        now: NOW,
      },
    );
    expect(result?.step).toEqual({ provider: "anthropic", model: "claude", effort: "xhigh" });
    expect(decaySubagentEffort("max", 3)).toBe("medium");
    expect(isSubagentExhaustionSignal("HTTP 429: rate limit exhausted")).toBe(true);
    expect(isSubagentExhaustionSignal("TypeError: x is not a function")).toBe(false);
  });
});
