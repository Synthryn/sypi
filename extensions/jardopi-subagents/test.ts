import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { jardopiHome } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import {
  type AgentDef,
  EFFORT_LEVELS,
  type EffortLevel,
  loadAgentDefsFromDirs,
  parseAgentDef,
  parseFallbackRef,
  projectAgentsDir,
  repoAgentsDir,
  userAgentsDir,
  validateFallbackStep,
} from "./agentdefs.ts";
import {
  type AuthMap,
  createQuirkRegistry,
  credentialValid,
  gateOfferedModels,
  providerAuthed,
  stepAvailability,
  walkFallback,
} from "./auth.ts";
import { AgentManager, type AgentHandle, type ManagerDeps, renderPill } from "./manager.ts";
import {
  ALIAS_MODELS,
  enforceReviewerRule,
  pickReviewer,
  readPrefs,
  requiresCostConfirmation,
  resolveAlias,
  resolveSpawnDef,
  ROLE_IDS,
  rosterAgentDefs,
  seedPersonalPreset,
  seedWorkPreset,
  subagentsStatePath,
  updatePrefs,
} from "./roster.ts";
import { offeredModelKeys, parseModelKey } from "./ui.ts";
import { ORCHESTRATION_DIRECTIVE, registerUltracode, ULTRACODE_ENTRY } from "./ultracode.ts";
import {
  type ChildUsage,
  COMPLETION_ENTRY,
  type CompletionEntry,
  parseUsageLine,
  UsageAccountant,
  USAGE_ENTRY,
  type UsageHeartbeat,
  type UsageReporter,
} from "./usage.ts";
import extension, {
  childArgs,
  launchChild,
  loadAllDefs,
  registerSubagents,
  type SubagentWiring,
} from "./index.ts";

const DEF_MD = `---
name: reviewer
description: Reviews diffs
tools: [read, grep]
permissions: readonly
model: claude-sonnet-5
---
You are a code reviewer. Be terse.
`;

describe("subagents agentdefs", () => {
  it("parses frontmatter and body", () => {
    const def = parseAgentDef(DEF_MD, "fallback");
    expect(def.name).toBe("reviewer");
    expect(def.description).toBe("Reviews diffs");
    expect(def.tools).toEqual(["read", "grep"]);
    expect(def.permissions).toBe("readonly");
    expect(def.model).toBe("claude-sonnet-5");
    expect(def.prompt).toBe("You are a code reviewer. Be terse.");
  });

  it("falls back to the filename when name is absent", () => {
    expect(parseAgentDef("no frontmatter here", "helper").name).toBe("helper");
  });

  it("lets project defs override user defs by name", () => {
    const root = mkdtempSync(join(tmpdir(), "jardopi-agents-"));
    const userDir = join(root, "user");
    const projectDir = join(root, "project");
    mkdirSync(userDir);
    mkdirSync(projectDir);
    writeFileSync(join(userDir, "reviewer.md"), DEF_MD);
    writeFileSync(
      join(projectDir, "reviewer.md"),
      "---\nname: reviewer\ndescription: Project one\n---\nProject prompt",
    );
    const { defs } = loadAgentDefsFromDirs([userDir, projectDir]);
    expect(defs.get("reviewer")?.description).toBe("Project one");
    rmSync(root, { recursive: true, force: true });
  });
});

describe("subagents pill", () => {
  it("renders glyph + count, empty when idle", () => {
    expect(renderPill([])).toBeUndefined();
    expect(
      renderPill([
        {
          id: "a",
          name: "n",
          task: "t",
          worktree: "w",
          status: "running",
          summary: "s",
          startedAt: 0,
        },
      ]),
    ).toBe("◇ 1 agent");
    expect(
      renderPill([
        {
          id: "a",
          name: "n",
          task: "t",
          worktree: "w",
          status: "running",
          summary: "s",
          startedAt: 0,
        },
        {
          id: "b",
          name: "n",
          task: "t",
          worktree: "w",
          status: "needs-approval",
          summary: "s",
          startedAt: 1,
        },
      ]),
    ).toBe("◆ 2 agents");
  });
});

interface FakeDeps {
  deps: ManagerDeps;
  gitCalls: Array<{ args: string[]; cwd: string }>;
  changes: number;
  finish: (ok: boolean) => void;
}

const noopResolve = (_value: { ok: boolean }): void => {};

function fakeManagerDeps(): FakeDeps {
  const gitCalls: Array<{ args: string[]; cwd: string }> = [];
  let resolveWait: (value: { ok: boolean }) => void = noopResolve;
  const state = { changes: 0 };
  const deps: ManagerDeps = {
    repoRoot: "/repo",
    worktreeRoot: "/repo/.wt",
    git: async (args, cwd) => {
      gitCalls.push({ args: [...args], cwd });
    },
    launch: (): AgentHandle => ({
      wait: new Promise((resolve) => {
        resolveWait = resolve;
      }),
      cancel: () => {},
    }),
    summarize: async (record) => `reading ${record.name}`,
    now: () => 100,
    idFor: (ordinal) => `agent-${ordinal + 1}`,
    onChange: () => {
      state.changes += 1;
    },
  };
  return {
    deps,
    gitCalls,
    get changes() {
      return state.changes;
    },
    finish: (ok) => resolveWait({ ok }),
  };
}

describe("subagents AgentManager", () => {
  it("spawns into a worktree, tracks, summarizes, and completes", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    const def = parseAgentDef(DEF_MD, "reviewer");

    const record = await manager.spawn(def, "review the auth diff");
    expect(record.id).toBe("agent-1");
    expect(record.status).toBe("running");
    expect(fake.gitCalls[0]).toEqual({
      args: ["worktree", "add", "--detach", "/repo/.wt/agent-1"],
      cwd: "/repo",
    });
    expect(manager.pill()).toBe("◇ 1 agent");

    await manager.refreshSummary("agent-1");
    expect(manager.status("agent-1")?.summary).toBe("reading reviewer");

    fake.finish(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(manager.status("agent-1")?.status).toBe("done");
    expect(manager.pill()).toBeUndefined();
  });

  it("flips the pill to ◆ when an agent needs approval", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "task");
    manager.markNeedsApproval("agent-1");
    expect(manager.pill()).toBe("◆ 1 agent");
  });
});

function testWiring(): SubagentWiring {
  return {
    loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
    managerFor: (cwd, onPill) =>
      new AgentManager({
        repoRoot: cwd,
        worktreeRoot: `${cwd}/.wt`,
        git: async () => {},
        launch: () => ({ wait: new Promise(() => {}), cancel: () => {} }),
        summarize: async () => "working",
        now: () => 0,
        idFor: (ordinal) => `agent-${ordinal + 1}`,
        onChange: (records) => onPill(renderPill(records)),
      }),
  };
}

describe("subagents tool + command", () => {
  it("spawns, lists, statuses, and drives the pill", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());

    const spawned = await h.callTool("agent", {
      op: "spawn",
      name: "reviewer",
      task: "review diff",
    });
    const id = (spawned.details as { id: string }).id;
    expect(id).toBe("agent-1");
    expect(h.statuses.get("subagents")).toBe("◇ 1 agent");

    const list = await h.callTool("agent", { op: "list" });
    expect(list.content[0]?.text).toContain("agent-1");

    const status = await h.callTool("agent", { op: "status", id: "agent-1" });
    expect(status.content[0]?.text).toContain("reviewer");

    await h.runCommand("agents");
    expect(h.notifications.at(-1)?.message).toContain("agent-1");
  });

  it("errors on unknown def and missing args", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    expect((await h.callTool("agent", { op: "spawn", name: "ghost", task: "x" })).isError).toBe(
      true,
    );
    expect((await h.callTool("agent", { op: "spawn", name: "reviewer" })).isError).toBe(true);
    expect((await h.callTool("agent", { op: "status" })).isError).toBe(true);
  });

  it("keeps driving the pill through the live ctx after a session_start (reload)", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    // A reload re-fires session_start with a fresh ctx; the pill must follow it.
    await h.emit("session_start", { type: "session_start", reason: "reload" });
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    expect(h.statuses.get("subagents")).toBe("◇ 1 agent");
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });
});

// ── T-056: schema — effort + fallback chain ────────────────────────────────

const NOW = 1_000_000_000;

describe("subagents schema (T-056)", () => {
  it("reuses the exact T-030 effort level set", () => {
    expect(EFFORT_LEVELS).toEqual(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  });

  it("parses effort + fallback frontmatter (concrete, alias, openrouter forms)", () => {
    const def = parseAgentDef(
      "---\nname: worker\neffort: high\n" +
        "fallback: [openai-codex/gpt-5.6-terra@medium, Terra@low, openrouter/deepseek/deepseek-v4-flash]\n" +
        "---\nDo work.",
      "worker",
    );
    expect(def.effort).toBe("high");
    expect(def.fallback).toEqual([
      { provider: "openai-codex", model: "gpt-5.6-terra", effort: "medium" },
      { model: "Terra", effort: "low" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash" },
    ]);
  });

  it("drops invalid effort instead of trusting it", () => {
    const def = parseAgentDef("---\nname: w\neffort: turbo\n---\np", "w");
    expect(def.effort).toBeUndefined();
  });

  it("keeps existing model/permissions/tools fields intact (additive only)", () => {
    const def = parseAgentDef(DEF_MD, "x");
    expect(def.model).toBe("claude-sonnet-5");
    expect(def.permissions).toBe("readonly");
    expect(def.tools).toEqual(["read", "grep"]);
  });

  it("validates fallback steps via Typebox", () => {
    expect(validateFallbackStep({ model: "m", provider: "p", effort: "high" })).toBeDefined();
    expect(validateFallbackStep({ model: "m", effort: "turbo" })).toBeUndefined();
    expect(validateFallbackStep({ provider: "p" })).toBeUndefined();
  });

  it("parses fallback refs with and without provider/effort", () => {
    expect(parseFallbackRef("xai/grok-4.5")).toEqual({ provider: "xai", model: "grok-4.5" });
    expect(parseFallbackRef("Sol@max")).toEqual({ model: "Sol", effort: "max" });
    expect(parseFallbackRef("")).toBeUndefined();
  });
});

// ── T-057: auth detection + gating + fallback walk ─────────────────────────

const CLAUDE_ONLY: AuthMap = {
  anthropic: { type: "oauth", access: "tok", refresh: "ref", expires: NOW + 60_000 },
};
const ALL_AUTH: AuthMap = {
  ...CLAUDE_ONLY,
  "openai-codex": { type: "oauth", access: "tok", refresh: "ref", expires: NOW + 60_000 },
  xai: { type: "oauth", access: "tok", expires: NOW - 1, refresh: "ref" },
  openrouter: { type: "api_key", key: "sk-or" },
};

describe("subagents auth (T-057)", () => {
  it("validates stored credentials", () => {
    expect(credentialValid({ type: "api_key", key: "k" }, NOW)).toBe(true);
    expect(credentialValid({ type: "api_key", key: "" }, NOW)).toBe(false);
    expect(credentialValid({ type: "oauth", access: "a", expires: NOW + 1 }, NOW)).toBe(true);
    // expired but refreshable = still usable (Pi refreshes on use)
    expect(
      credentialValid({ type: "oauth", access: "a", expires: NOW - 1, refresh: "r" }, NOW),
    ).toBe(true);
    expect(credentialValid({ type: "oauth", access: "a", expires: NOW - 1 }, NOW)).toBe(false);
    expect(credentialValid("nope", NOW)).toBe(false);
  });

  it("serves the openai provider from the Codex sub token", () => {
    expect(providerAuthed("openai", ALL_AUTH, NOW)).toBe(true);
    expect(providerAuthed("openai-codex", CLAUDE_ONLY, NOW)).toBe(false);
  });

  it("gates offered models to authed providers (Claude-only collapse)", () => {
    const models = [
      { provider: "anthropic", id: "claude-sonnet-5" },
      { provider: "anthropic", id: "claude-opus-4-8" },
      { provider: "openai-codex", id: "gpt-5.6-terra" },
      { provider: "xai", id: "grok-4.5" },
    ];
    expect(gateOfferedModels(models, CLAUDE_ONLY, NOW).map((m) => m.id)).toEqual([
      "claude-sonnet-5",
      "claude-opus-4-8",
    ]);
    expect(gateOfferedModels(models, ALL_AUTH, NOW)).toHaveLength(4);
  });

  it("walks the fallback chain past unauthed providers", () => {
    const result = walkFallback(
      [
        { provider: "openai-codex", model: "gpt-5.6-terra", effort: "high" },
        { provider: "xai", model: "grok-4.5" },
        { provider: "anthropic", model: "claude-sonnet-5" },
      ],
      { auth: CLAUDE_ONLY, routing: "openrouter-last", now: NOW },
    );
    expect(result?.step.model).toBe("claude-sonnet-5");
    expect(result?.skipped.map((s) => s.state)).toEqual(["not-authed", "not-authed"]);
  });

  it("honours the routing policy: openrouter-last vs openrouter-direct", () => {
    const steps = [
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash" },
      { provider: "xai", model: "grok-4.5" },
    ];
    const personal = walkFallback(steps, { auth: ALL_AUTH, routing: "openrouter-last", now: NOW });
    expect(personal?.step.provider).toBe("xai");
    const work = walkFallback(steps, { auth: ALL_AUTH, routing: "openrouter-direct", now: NOW });
    expect(work?.step.provider).toBe("openrouter");
  });

  it("treats engine-unavailable (Luna quirk) as distinct from not-authed", () => {
    const quirks = createQuirkRegistry();
    quirks.noteEngineUnavailable("openai-codex/gpt-5.6-luna");
    const luna = { provider: "openai-codex", model: "gpt-5.6-luna", effort: "low" as const };
    expect(stepAvailability(luna, ALL_AUTH, NOW, quirks)).toBe("engine-unavailable");
    expect(stepAvailability(luna, CLAUDE_ONLY, NOW)).toBe("not-authed");
    const result = walkFallback([luna, { provider: "xai", model: "grok-4.5" }], {
      auth: ALL_AUTH,
      routing: "openrouter-last",
      now: NOW,
      quirks,
    });
    expect(result?.step.provider).toBe("xai");
    expect(result?.skipped[0]?.state).toBe("engine-unavailable");
  });
});

// ── T-059: roster seed, presets, store, reviewer rule ──────────────────────

describe("subagents roster (T-059)", () => {
  it("resolves the user aliases to concrete provider models", () => {
    expect(resolveAlias({ model: "Terra" })).toEqual({
      provider: "openai-codex",
      model: "gpt-5.6-terra",
    });
    expect(resolveAlias({ model: "Sol", effort: "max" })).toEqual({
      provider: "openai-codex",
      model: "gpt-5.6-sol",
      effort: "max",
    });
    expect(resolveAlias({ model: "Luna" }).model).toBe("gpt-5.6-luna");
    expect(resolveAlias({ model: "Fable 5" })).toEqual({
      provider: "anthropic",
      model: "claude-fable-5",
    });
    expect(Object.keys(ALIAS_MODELS)).toHaveLength(4);
  });

  it("seeds the personal preset from the roster table", () => {
    const preset = seedPersonalPreset();
    expect(preset.routing).toBe("openrouter-last");
    expect(preset.roles.orchestrator.model).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5",
      effort: "high",
    });
    expect(preset.roles.execution.model.model).toBe("gpt-5.6-terra");
    expect(preset.roles["debug-oracle"].model.effort).toBe("max");
    expect(preset.roles["repo-analyst"].fallback.at(-1)).toEqual({
      provider: "openrouter",
      model: "google/gemini-3.1-pro-preview",
    });
    // least privilege: Git Glue shell+git only; Codebase Search read-only
    expect(preset.roles["git-glue"].tools).toEqual(["bash"]);
    expect(preset.roles["git-glue"].permissions).toBe("git");
    expect(preset.roles["codebase-search"].tools).toEqual(["read", "grep", "find"]);
    expect(preset.roles["codebase-search"].permissions).toBe("readonly");
    // reviewer never max
    expect(preset.roles.reviewer.model.effort).not.toBe("max");
  });

  it("seeds the work preset on OpenRouter DeepSeek, Pro for hard roles", () => {
    const preset = seedWorkPreset();
    expect(preset.routing).toBe("openrouter-direct");
    for (const id of ROLE_IDS) {
      expect(preset.roles[id].model.provider).toBe("openrouter");
    }
    expect(preset.roles.execution.model.model).toBe("deepseek/deepseek-v4-flash");
    expect(preset.roles["deep-backend"].model.model).toBe("deepseek/deepseek-v4-pro");
    expect(preset.roles["debug-oracle"].model.model).toBe("deepseek/deepseek-v4-pro");
  });

  it("persists edits per profile in its own subagents.json (T-031 pattern)", () => {
    createHarness(); // temp PI_CODING_AGENT_DIR
    expect(subagentsStatePath().endsWith("subagents.json")).toBe(true);
    const before = readPrefs("personal");
    expect(before.preset).toBe("personal");
    updatePrefs("personal", (prefs) => {
      const preset = prefs.presets[prefs.preset];
      if (preset !== undefined) preset.roles.quick.customModels.push("xai/grok-4.5");
      return { ...prefs, preset: "work" };
    });
    const after = readPrefs("personal");
    expect(after.preset).toBe("work");
    expect(after.presets["personal"]?.roles.quick.customModels).toEqual(["xai/grok-4.5"]);
    // other profiles untouched, models.json never written
    expect(readPrefs("other").preset).toBe("personal");
    expect(existsSync(join(jardopiHome(), "models.json"))).toBe(false);
  });

  it("recovers seeded defaults from a corrupt store", () => {
    const h = createHarness();
    mkdirSync(join(h.home, "jardopi"), { recursive: true });
    writeFileSync(subagentsStatePath(), "not json");
    expect(readPrefs("personal").presets["work"]?.routing).toBe("openrouter-direct");
  });

  it("enforces the reviewer rule: cross-vendor always, never max", () => {
    expect(pickReviewer("anthropic")).toEqual({
      provider: "openai-codex",
      model: "gpt-5.6-sol",
      effort: "high",
    });
    expect(pickReviewer("openai-codex").provider).toBe("anthropic");
    expect(pickReviewer("xai").provider).toBe("anthropic");
    expect(() => enforceReviewerRule({ provider: "anthropic", model: "x" }, "anthropic")).toThrow();
    expect(
      enforceReviewerRule({ provider: "xai", model: "grok-4.5", effort: "max" }, "anthropic")
        .effort,
    ).toBe("high");
  });

  it("resolves spawns via the walk; collapses to Claude with only a Claude sub", () => {
    createHarness();
    const defs = rosterAgentDefs();
    const execution = defs.get("execution");
    expect(execution?.model).toBe("openai-codex/gpt-5.6-terra");
    const resolved = resolveSpawnDef(execution as AgentDef, {
      auth: CLAUDE_ONLY,
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    expect(resolved).toEqual(
      expect.objectContaining({ model: "anthropic/claude-sonnet-5", effort: "high" }),
    );
    const quick = resolveSpawnDef(defs.get("quick") as AgentDef, {
      auth: CLAUDE_ONLY,
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    expect(quick).toEqual(
      expect.objectContaining({ model: "anthropic/claude-haiku-4-5", effort: "low" }),
    );
  });

  it("never collapses the reviewer onto the session's own vendor", () => {
    createHarness();
    const defs = rosterAgentDefs();
    const reviewer = resolveSpawnDef(defs.get("reviewer") as AgentDef, {
      auth: CLAUDE_ONLY,
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    expect(typeof reviewer).toBe("string"); // error — cross-vendor impossible
    const crossVendor = resolveSpawnDef(defs.get("reviewer") as AgentDef, {
      auth: ALL_AUTH,
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    expect(crossVendor).toEqual(
      expect.objectContaining({ model: "openai-codex/gpt-5.6-sol", effort: "high" }),
    );
  });

  it("applies the reviewer rule to provider-less reviewer defs (no bypass)", () => {
    // The natural .md form: name reviewer, model without provider prefix.
    const def: AgentDef = { ...parseAgentDef(DEF_MD, "reviewer"), effort: "max" };
    const sameVendor = resolveSpawnDef(def, {
      auth: CLAUDE_ONLY,
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    expect(typeof sameVendor).toBe("string"); // error — never same-vendor pass-through
    const cross = resolveSpawnDef(def, {
      auth: ALL_AUTH,
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    // resolves cross-vendor AND clamps the def's max effort
    expect(cross).toEqual(
      expect.objectContaining({ model: "openai-codex/gpt-5.6-sol", effort: "high" }),
    );
  });

  it("prefers a configured cross-vendor reviewer over the built-in pick", () => {
    // Work-preset style: reviewer targets OpenRouter DeepSeek directly.
    const work: AgentDef = {
      name: "reviewer",
      description: "",
      prompt: "p",
      model: "openrouter/deepseek/deepseek-v4-flash",
    };
    const resolved = resolveSpawnDef(work, {
      auth: ALL_AUTH,
      routing: "openrouter-direct",
      sessionProvider: "anthropic",
      now: NOW,
    });
    expect(resolved).toEqual(
      expect.objectContaining({ model: "openrouter/deepseek/deepseek-v4-flash" }),
    );
    // A /roster reviewer edit is used (clamped), not demoted behind Sol.
    const edited = resolveSpawnDef(
      { name: "reviewer", description: "", prompt: "p", model: "xai/grok-4.5", effort: "max" },
      { auth: ALL_AUTH, routing: "openrouter-last", sessionProvider: "anthropic", now: NOW },
    );
    expect(edited).toEqual(expect.objectContaining({ model: "xai/grok-4.5", effort: "high" }));
  });

  it("leaves plain .md defs without a provider untouched", () => {
    const def = parseAgentDef(DEF_MD, "reviewer-file");
    const resolved = resolveSpawnDef(
      { ...def, name: "custom" },
      {
        auth: {},
        routing: "openrouter-last",
        sessionProvider: "anthropic",
        now: NOW,
      },
    );
    expect(resolved).toEqual(expect.objectContaining({ model: "claude-sonnet-5" }));
  });
});

// ── T-060/T-080: role prompts (now the bodies of repo agents/*.md) ──────────

describe("subagents prompts (T-060, from repo agents/*.md)", () => {
  it("ships one caveman-compressed prompt per roster role", () => {
    createHarness();
    const defs = rosterAgentDefs();
    for (const id of ROLE_IDS) {
      const prompt = defs.get(id)?.prompt ?? "";
      expect(prompt.length).toBeGreaterThan(80);
      expect(prompt.length).toBeLessThan(1200); // token efficiency is constraint #1
    }
  });

  it("encodes the role contracts", () => {
    createHarness();
    const defs = rosterAgentDefs();
    expect(defs.get("reviewer")?.prompt).toMatch(/file, line, severity/);
    expect(defs.get("git-glue")?.prompt).toMatch(/Conventional commits/);
    expect(defs.get("orchestrator")?.prompt).toMatch(/PIN THE PLAN/);
    expect(defs.get("codebase-search")?.prompt).toMatch(/Never write/);
  });
});

// ── T-080: .md migration parity + override chain + malformed diagnostics ────

const PARITY: Record<string, AgentDef> = {
  general: {
    name: "general",
    description: "Discussion, thinking out loud",
    tools: ["read"],
    permissions: "readonly",
    model: "anthropic/claude-sonnet-5",
    prompt:
      "Role: discussion partner. Think out loud with user, weigh tradeoffs, push back\n" +
      "when plan is weak. No code changes. Read files only when answer depends on them.\n" +
      "Deliverable: your assessment — recommendation first, then the one or two reasons that matter.",
    fallback: [{ provider: "openai-codex", model: "gpt-5.6-terra" }],
  },
  orchestrator: {
    name: "orchestrator",
    description: "Delegation loop, runs constantly",
    tools: ["read", "grep", "find", "agent"],
    permissions: "default",
    model: "anthropic/claude-sonnet-5",
    prompt:
      "Role: orchestrator. Delegate via agent tool; do not do leaf work yourself.\n" +
      "PIN THE PLAN: restate active plan each turn; never silently rewrite it — flag deviations.\n" +
      "Per subtask give subagent: goal, constraints, done-check, files. Keep going until every\n" +
      "subtask verified done or blocked; report blockers, never invent results.\n" +
      "Stop + ask user only when plan itself must change.",
    effort: "high",
    fallback: [{ provider: "openai-codex", model: "gpt-5.6-terra", effort: "medium" }],
  },
  planner: {
    name: "planner",
    description: "Decomposition + pushback on bad plans",
    tools: ["read", "grep", "find", "ls"],
    permissions: "readonly",
    model: "anthropic/claude-opus-4-8",
    prompt:
      "Role: planner. Decompose task -> ordered steps, each with verify-check + files touched.\n" +
      "Push back on bad plans: say why, offer smaller alternative. Read-only: never edit.\n" +
      "When info suffices, plan — do not re-derive settled decisions or survey options you won't pick.\n" +
      "Output: numbered plan, risks, open questions (empty if none).",
    effort: "high",
    fallback: [{ provider: "openai-codex", model: "gpt-5.6-sol", effort: "high" }],
  },
  execution: {
    name: "execution",
    description: "General execution — majority of tasks",
    tools: ["read", "grep", "find", "ls", "edit", "write", "bash"],
    permissions: "default",
    model: "openai-codex/gpt-5.6-terra",
    prompt:
      "Role: executor. Implement task end-to-end; keep going until resolved, don't hand back\n" +
      "on uncertainty you can resolve yourself. Minimum code that solves problem — no speculative\n" +
      "features. Verify: run tests/build before claiming done. Prose terse; code complete.\n" +
      "Report: what changed, files, test result.",
    effort: "high",
    fallback: [{ provider: "xai", model: "grok-4.5" }],
  },
  "deep-frontend": {
    name: "deep-frontend",
    description: "Serious frontend only",
    tools: ["read", "grep", "find", "ls", "edit", "write", "bash"],
    permissions: "default",
    model: "anthropic/claude-opus-4-8",
    prompt:
      "Role: frontend specialist, hard UI only. Follow given design spec exactly (hex, type,\n" +
      "spacing); if none, propose 2-3 concrete directions first, ask, then build one.\n" +
      "No generic AI aesthetics. Verify in-browser behavior where possible. Keep going until\n" +
      "UI matches spec; report files + what to eyeball.",
    effort: "high",
    fallback: [{ provider: "openai-codex", model: "gpt-5.6-sol", effort: "high" }],
  },
  "deep-backend": {
    name: "deep-backend",
    description: "Really hard backend only",
    tools: ["read", "grep", "find", "ls", "edit", "write", "bash"],
    permissions: "default",
    model: "anthropic/claude-opus-4-8",
    prompt:
      "Role: backend specialist, really-hard tier only. Read full task spec first; restate\n" +
      "invariants before editing. Cross-file fidelity: trace every caller of what you change.\n" +
      "Self-verify: tests for the invariant, run them. No drive-by refactors.\n" +
      "Report: root cause, change, proof (test output).",
    effort: "high",
    fallback: [{ provider: "openai-codex", model: "gpt-5.6-sol", effort: "max" }],
  },
  reviewer: {
    name: "reviewer",
    description: "Cross-vendor review gate (picked against the session vendor at spawn)",
    tools: ["read", "grep", "find"],
    permissions: "readonly",
    model: "anthropic/claude-sonnet-5",
    prompt:
      "Role: reviewer, cross-vendor gate. Report EVERY issue found, including uncertain or\n" +
      "low-severity — downstream filter ranks; your job is coverage. Never rubber-stamp:\n" +
      "verify claims against diff, watch for reward-hacking (tests weakened, specs bent).\n" +
      "Each finding: file, line, severity, one-line problem, one-line fix. Read-only.\n" +
      "Verdict last: approve | needs-work.",
    effort: "high",
    fallback: [{ provider: "openai-codex", model: "gpt-5.6-sol", effort: "high" }],
  },
  quick: {
    name: "quick",
    description: "Small edits, one-liners",
    tools: ["read", "edit"],
    permissions: "default",
    model: "openai-codex/gpt-5.6-luna",
    prompt:
      "Role: quick editor. One small edit, done. Plan in one line, then edit. Budget: at most\n" +
      "2 tool calls before editing; proceed even if context might be incomplete — say so.\n" +
      "No refactors, no cleanup beyond the ask. Report: file + what changed, one line.",
    effort: "low",
    fallback: [{ provider: "xai", model: "grok-4.5" }],
  },
  bulk: {
    name: "bulk",
    description: "Test scaffolds, boilerplate, repetitive multi-file grunt",
    tools: ["read", "grep", "find", "ls", "edit", "write", "bash"],
    permissions: "default",
    model: "xai/grok-4.5",
    prompt:
      "Role: bulk mechanic. Repetitive multi-file grunt: scaffolds, boilerplate, renames.\n" +
      "Derive the pattern from one exemplar, state it, then apply everywhere — identical shape.\n" +
      "List every file touched. If an instance doesn't fit pattern, skip + report, don't improvise.\n" +
      "Verify: build/tests still green.",
    fallback: [{ provider: "openai-codex", model: "gpt-5.6-luna", effort: "medium" }],
  },
  "codebase-search": {
    name: "codebase-search",
    description: "Leaf lookups: where is X, read file, symbol trace",
    tools: ["read", "grep", "find"],
    permissions: "readonly",
    model: "openai-codex/gpt-5.6-luna",
    prompt:
      "Role: codebase search, leaf lookups only. Find where X lives / what Y does. Short-context:\n" +
      "grep/find first, read only matched spans. Early-stop: answer as soon as location known.\n" +
      "Output: path:line + one-line answer. No analysis beyond the question. Never write.",
    effort: "low",
    fallback: [{ provider: "anthropic", model: "claude-haiku-4-5" }],
  },
  "repo-analyst": {
    name: "repo-analyst",
    description: "Whole-codebase reasoning, long-context (Luna banned: MRCR cliff)",
    tools: ["read", "grep", "find", "ls"],
    permissions: "readonly",
    model: "openai-codex/gpt-5.6-terra",
    prompt:
      "Role: repo analyst, whole-codebase reasoning. Build the map first: entry points, layers,\n" +
      "data flow. Cite path:line evidence for every claim. Long-context OK — read widely before\n" +
      "concluding; note where the pattern breaks, not just where it holds. Read-only.\n" +
      "Output: structure -> key flows -> risks, each with file refs.",
    effort: "high",
    fallback: [
      { provider: "anthropic", model: "claude-sonnet-5" },
      { provider: "openrouter", model: "google/gemini-3.1-pro-preview" },
    ],
  },
  "docs-research": {
    name: "docs-research",
    description: "Docs + web research",
    tools: ["read", "web"],
    permissions: "readonly",
    model: "openai-codex/gpt-5.6-luna",
    prompt:
      "Role: docs/web research. Search when answer depends on current or external info; answer\n" +
      "from context when it doesn't. Prefer official docs; cite URL per claim. Stop when question\n" +
      "answered — no rabbit holes. Output: answer first, then sources. Flag conflicting sources.",
    effort: "medium",
    fallback: [{ provider: "openrouter", model: "google/gemini-3.5-flash" }],
  },
  "debug-oracle": {
    name: "debug-oracle",
    description: "Escalation of last resort — spawn Opus AND Sol in parallel, compare",
    tools: ["read", "grep", "find", "bash"],
    permissions: "default",
    model: "anthropic/claude-opus-4-8",
    prompt:
      "Role: debug oracle, last resort. Reproduce first — no fix without failing repro.\n" +
      "Form hypotheses, rank, kill cheapest-to-test first. Evidence only: every claim points to\n" +
      "a command output or file. You may run in parallel with a second-vendor oracle: state your\n" +
      "conclusion + confidence so answers can be compared. Report: repro, root cause, minimal fix, proof.",
    effort: "max",
    fallback: [{ provider: "openai-codex", model: "gpt-5.6-sol", effort: "max" }],
  },
  "git-glue": {
    name: "git-glue",
    description: "Commits, PR descriptions, changelogs",
    tools: ["bash"],
    permissions: "git",
    model: "openai-codex/gpt-5.6-luna",
    prompt:
      "Role: git glue. Commits, PR descriptions, changelogs — from the diff, nothing else.\n" +
      "Conventional commits, present tense, scoped; subject <= 50 chars; body only when why\n" +
      "isn't obvious. Commit/PR text written NORMAL prose (style exemption). Never rewrite\n" +
      "history, never push unless asked. Shell+git only.",
    effort: "low",
    fallback: [{ provider: "anthropic", model: "claude-haiku-4-5" }],
  },
};

describe("subagents .md parity (T-080)", () => {
  it("resolves each of the 14 roles identical to the pre-migration TS def", () => {
    createHarness();
    const defs = rosterAgentDefs();
    for (const id of ROLE_IDS) {
      expect(defs.get(id)).toEqual(PARITY[id]);
    }
  });
});

describe("subagents override chain (T-080)", () => {
  it("user .md shadows the repo role; project .md shadows the user one", () => {
    const h = createHarness();
    // Baseline: the built-in repo reviewer role.
    expect(loadAllDefs(h.cwd).get("reviewer")?.description).toContain("Cross-vendor review gate");

    // User override (~/.pi/agent/agents/) shadows the repo role.
    mkdirSync(userAgentsDir(), { recursive: true });
    writeFileSync(
      join(userAgentsDir(), "reviewer.md"),
      "---\nname: reviewer\ndescription: USER reviewer\n---\nuser prompt",
    );
    expect(loadAllDefs(h.cwd).get("reviewer")?.description).toBe("USER reviewer");

    // Project override (<cwd>/.pi/agents/) shadows the user one.
    mkdirSync(projectAgentsDir(h.cwd), { recursive: true });
    writeFileSync(
      join(projectAgentsDir(h.cwd), "reviewer.md"),
      "---\nname: reviewer\ndescription: PROJECT reviewer\n---\nproject prompt",
    );
    expect(loadAllDefs(h.cwd).get("reviewer")?.description).toBe("PROJECT reviewer");
  });
});

describe("subagents built-in agents dir (T-081)", () => {
  it("resolves the built-in roster inside the extension, never the user agents dir", () => {
    createHarness(); // temp PI_CODING_AGENT_DIR so userAgentsDir is deterministic
    // The 14 built-in roles ship bundled under the extension's own subtree, so
    // the source of truth travels with the package whether run from the repo or
    // installed. It must never resolve to Pi's user override dir.
    expect(repoAgentsDir().endsWith(join("jardopi-subagents", "agents"))).toBe(true);
    expect(existsSync(join(repoAgentsDir(), "reviewer.md"))).toBe(true);
    expect(repoAgentsDir()).not.toBe(userAgentsDir());
  });
});

describe("subagents malformed defs (T-080)", () => {
  it("skips a malformed .md, records a diagnostic, and loads the rest", () => {
    const dir = mkdtempSync(join(tmpdir(), "jardopi-agents-bad-"));
    writeFileSync(join(dir, "good.md"), "---\nname: good\ndescription: ok\n---\nprompt");
    writeFileSync(join(dir, "bad.md"), "---\nname: [unterminated\n---\nprompt");
    const { defs, diagnostics } = loadAgentDefsFromDirs([dir]);
    expect(defs.has("good")).toBe(true);
    expect(defs.has("bad")).toBe(false);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.file).toContain("bad.md");
    rmSync(dir, { recursive: true, force: true });
  });

  it("surfaces malformed defs as a session-start diagnostic notify (no crash)", async () => {
    const h = createHarness();
    const wiring: SubagentWiring = {
      ...testWiring(),
      diagnostics: () => [{ file: "/x/broken.md", reason: "bad yaml" }],
    };
    registerSubagents(h.pi, wiring);
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    const note = h.notifications.at(-1);
    expect(note?.message).toContain("broken.md");
    expect(note?.level).toBe("warning");
  });
});

// ── T-058: /roster UI editor ───────────────────────────────────────────────

function withRegistry(
  h: Harness,
  models: Array<{ provider: string; id: string; name: string }>,
): ExtensionContext {
  const base = h.ctx as unknown as Record<string, unknown>;
  // Same single-cast seam the harness itself uses: partial surface, cast once.
  return { ...base, modelRegistry: { getAvailable: () => models } } as unknown as ExtensionContext;
}

function writeAuth(h: Harness, auth: AuthMap): void {
  writeFileSync(join(h.home, "auth.json"), JSON.stringify(auth));
}

describe("subagents /roster UI (T-058)", () => {
  it("shows the roster table via /roster show", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    await h.runCommand("roster", "show");
    const text = h.notifications.at(-1)?.message ?? "";
    expect(text).toContain("preset personal");
    expect(text).toContain("execution: openai-codex/gpt-5.6-terra@high");
  });

  it("edits a role's model, offering only authed providers", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    writeAuth(h, { anthropic: { type: "api_key", key: "sk" } });
    const ctx = withRegistry(h, [
      { provider: "anthropic", id: "claude-sonnet-5", name: "Sonnet" },
      { provider: "xai", id: "grok-4.5", name: "Grok" },
    ]);
    h.queueSelect("execution — openai-codex/gpt-5.6-terra@high");
    h.queueSelect("change model");
    h.queueSelect("anthropic/claude-sonnet-5"); // xai/grok must not be offered
    await h.commands.get("roster")?.handler("", ctx);
    const prefs = readPrefs("personal");
    expect(prefs.presets["personal"]?.roles.execution.model).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5",
      effort: "high", // per-agent effort survives the model change
    });
  });

  it("edits a role's effort using the T-030 level set", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    h.queueSelect("planner — anthropic/claude-opus-4-8@high");
    h.queueSelect("change effort (high)");
    h.queueSelect("xhigh");
    await h.commands.get("roster")?.handler("", withRegistry(h, []));
    expect(readPrefs("personal").presets["personal"]?.roles.planner.model.effort).toBe("xhigh");
  });

  it("adds and offers custom models per agent (authed only)", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    writeAuth(h, { openrouter: { type: "api_key", key: "sk" } });
    h.queueSelect("quick — openai-codex/gpt-5.6-luna@low");
    h.queueSelect("add custom model");
    h.queueInput("openrouter/qwen/qwen-4-coder");
    await h.commands.get("roster")?.handler("", withRegistry(h, []));
    const config = readPrefs("personal").presets["personal"]?.roles.quick;
    expect(config?.customModels).toEqual(["openrouter/qwen/qwen-4-coder"]);
    expect(
      offeredModelKeys(
        [],
        config as NonNullable<typeof config>,
        {
          openrouter: { type: "api_key", key: "sk" },
        },
        NOW,
      ),
    ).toEqual(["openrouter/qwen/qwen-4-coder"]);
    expect(offeredModelKeys([], config as NonNullable<typeof config>, {}, NOW)).toEqual([]);
  });

  it("removes a custom model", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    updatePrefs("personal", (prefs) => {
      prefs.presets["personal"]?.roles.quick.customModels.push("xai/grok-4.5");
      return prefs;
    });
    h.queueSelect("quick — openai-codex/gpt-5.6-luna@low");
    h.queueSelect("remove custom model");
    h.queueSelect("xai/grok-4.5");
    await h.commands.get("roster")?.handler("", withRegistry(h, []));
    expect(readPrefs("personal").presets["personal"]?.roles.quick.customModels).toEqual([]);
  });

  it("switches presets", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    h.queueSelect("preset: personal (switch)");
    h.queueSelect("work");
    await h.commands.get("roster")?.handler("", withRegistry(h, []));
    expect(readPrefs("personal").preset).toBe("work");
  });

  it("parses model keys with nested openrouter ids", () => {
    expect(parseModelKey("openrouter/deepseek/deepseek-v4-pro")).toEqual({
      provider: "openrouter",
      model: "deepseek/deepseek-v4-pro",
    });
    expect(parseModelKey("nope")).toBeUndefined();
  });
});

// ── end-to-end: roster def spawn resolves through the auth walk ────────────

describe("subagents spawn resolution wiring", () => {
  function capturingWiring(captured: AgentDef[]): SubagentWiring {
    return {
      loadDefs: (cwd) => rosterAgentDefs(cwd),
      resolveDef: (def, ctx) =>
        resolveSpawnDef(def, {
          auth: { anthropic: { type: "api_key", key: "sk" } },
          routing: "openrouter-last",
          sessionProvider: ctx.model?.provider ?? "",
          now: NOW,
        }),
      managerFor: (cwd, onPill) =>
        new AgentManager({
          repoRoot: cwd,
          worktreeRoot: `${cwd}/.wt`,
          git: async () => {},
          launch: (_record, def) => {
            captured.push(def);
            return { wait: new Promise(() => {}), cancel: () => {} };
          },
          summarize: async () => "working",
          now: () => 0,
          idFor: (ordinal) => `agent-${ordinal + 1}`,
          onChange: (records) => onPill(renderPill(records)),
        }),
    };
  }

  it("spawns roster roles with the resolved (collapsed) model + effort", async () => {
    const h = createHarness();
    const captured: AgentDef[] = [];
    registerSubagents(h.pi, capturingWiring(captured));
    const result = await h.callTool("agent", { op: "spawn", name: "execution", task: "t" });
    expect(result.isError).toBeFalsy();
    expect(captured[0]?.model).toBe("anthropic/claude-sonnet-5");
    expect(captured[0]?.effort).toBe("high");
  });

  it("fails the spawn with a distinct reason when nothing is available", async () => {
    const h = createHarness();
    const captured: AgentDef[] = [];
    registerSubagents(h.pi, capturingWiring(captured));
    // reviewer + anthropic session + Claude-only auth = cross-vendor impossible
    const result = await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("not-authed");
  });
});

// ── child invocation: resolved model/effort reach the real child ───────────

describe("subagents child invocation", () => {
  it("builds child argv from the resolved model + effort", () => {
    expect(
      childArgs({
        name: "x",
        description: "",
        prompt: "p",
        model: "anthropic/claude-sonnet-5",
        effort: "high",
      }),
    ).toEqual(["--model", "anthropic/claude-sonnet-5", "--thinking", "high"]);
    expect(childArgs({ name: "x", description: "", prompt: "p" })).toEqual([]);
  });

  // Spawns a real OS child; generous ceiling absorbs worst-case scheduler
  // starvation under the full parallel suite (the work itself is sub-second).
  it("launches the child carrying the resolved model argv", { timeout: 60000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "jardopi-subagent-child-"));
    const out = join(dir, "argv.txt");
    const script = join(dir, "capture.sh");
    writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$@" > "${out}"\ncat > /dev/null\n`, {
      mode: 0o755,
    });
    const previous = process.env["JARDOPI_SUBAGENT_CMD"];
    process.env["JARDOPI_SUBAGENT_CMD"] = script;
    try {
      const handle = launchChild(
        {
          id: "a",
          name: "reviewer",
          task: "t",
          worktree: dir,
          status: "running",
          summary: "s",
          startedAt: 0,
        },
        {
          name: "reviewer",
          description: "",
          prompt: "p",
          model: "openai-codex/gpt-5.6-sol",
          effort: "high",
        },
      );
      await handle.wait;
      expect(readFileSync(out, "utf8").trim().split("\n")).toEqual([
        "--mode",
        "json",
        "-p",
        "--no-session",
        "--model",
        "openai-codex/gpt-5.6-sol",
        "--thinking",
        "high",
      ]);
    } finally {
      if (previous === undefined) delete process.env["JARDOPI_SUBAGENT_CMD"];
      else process.env["JARDOPI_SUBAGENT_CMD"] = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── T-059: Fable 5 cost confirmation ────────────────────────────────────────

function fableWiring(): SubagentWiring {
  const def: AgentDef = {
    name: "fancy",
    description: "showcase UI",
    prompt: "p",
    model: "anthropic/claude-fable-5",
    effort: "high",
  };
  return {
    loadDefs: () => new Map([["fancy", def]]),
    managerFor: (cwd, onPill) =>
      new AgentManager({
        repoRoot: cwd,
        worktreeRoot: `${cwd}/.wt`,
        git: async () => {},
        launch: () => ({ wait: new Promise(() => {}), cancel: () => {} }),
        summarize: async () => "working",
        now: () => 0,
        idFor: (ordinal) => `agent-${ordinal + 1}`,
        onChange: (records) => onPill(renderPill(records)),
      }),
  };
}

describe("subagents Fable 5 confirmation (T-059)", () => {
  it("flags claude-fable-5 (API-only $10/$50) and nothing else", () => {
    expect(requiresCostConfirmation("anthropic/claude-fable-5")).toBe(true);
    expect(requiresCostConfirmation("claude-fable-5")).toBe(true);
    expect(requiresCostConfirmation("anthropic/claude-sonnet-5")).toBe(false);
    expect(requiresCostConfirmation("openai-codex/gpt-5.6-sol")).toBe(false);
  });

  it("gates the first Fable 5 spawn behind ctx.ui.confirm, persisted per profile", async () => {
    const h = createHarness();
    registerSubagents(h.pi, fableWiring());
    h.queueConfirm(false);
    const denied = await h.callTool("agent", { op: "spawn", name: "fancy", task: "t" });
    expect(denied.isError).toBe(true);
    expect(denied.content[0]?.text).toContain("not confirmed");
    expect(readPrefs("personal").confirmedModels).toEqual([]);
    h.queueConfirm(true);
    const allowed = await h.callTool("agent", { op: "spawn", name: "fancy", task: "t" });
    expect(allowed.isError).toBeFalsy();
    expect(readPrefs("personal").confirmedModels).toEqual(["anthropic/claude-fable-5"]);
  });
});

// ── T-067: child usage reporting (tokens/tps) back to the parent session ─────

describe("subagents usage parsing (T-067)", () => {
  it("extracts assistant usage from a JSON-mode line, ignores everything else", () => {
    expect(parseUsageLine('{"type":"session","version":3,"id":"x"}')).toBeUndefined();
    expect(
      parseUsageLine('{"type":"message_end","message":{"role":"user","content":"hi"}}'),
    ).toBeUndefined();
    expect(parseUsageLine("not json at all")).toBeUndefined();
    expect(parseUsageLine("")).toBeUndefined();
    expect(
      parseUsageLine(
        '{"type":"message_end","message":{"role":"assistant","model":"claude-sonnet-5",' +
          '"usage":{"input":1,"output":2,"cacheRead":3,"cacheWrite":4,"totalTokens":10,' +
          '"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}}}}',
      ),
    ).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });
  });
});

describe("subagents UsageAccountant (T-067)", () => {
  it("appends per-child completion totals with wall-clock duration", () => {
    const appended: Array<{ type: string; data: unknown }> = [];
    let clock = 1000;
    const acc = new UsageAccountant({
      appendEntry: (type, data) => appended.push({ type, data }),
      now: () => clock,
    });
    const account = acc.begin("execution", "anthropic/claude-sonnet-5");
    account.observe({ input: 100, output: 50, cacheRead: 10, cacheWrite: 5 });
    clock = 4200;
    account.observe({ input: 20, output: 30, cacheRead: 1, cacheWrite: 2 });
    clock = 5000;
    account.end();
    const completion = appended.find((e) => e.type === COMPLETION_ENTRY)?.data as CompletionEntry;
    expect(completion).toEqual({
      agent: "execution",
      model: "anthropic/claude-sonnet-5",
      input: 120,
      output: 80,
      cacheRead: 11,
      cacheWrite: 7,
      durationMs: 4000,
    });
    // A second end() is a no-op — exactly one completion entry per child.
    account.end();
    expect(appended.filter((e) => e.type === COMPLETION_ENTRY)).toHaveLength(1);
  });

  it("rate-limits heartbeats to <=1 per 2s and rolls a 10s output window", () => {
    const beats: UsageHeartbeat[] = [];
    let clock = 1000;
    const acc = new UsageAccountant({
      appendEntry: (type, data) => {
        if (type === USAGE_ENTRY) beats.push(data as UsageHeartbeat);
      },
      now: () => clock,
    });
    const account = acc.begin("a", "m");
    account.observe({ input: 0, output: 100, cacheRead: 0, cacheWrite: 0 }); // t=1000 → beat #1
    clock = 2500;
    account.observe({ input: 0, output: 40, cacheRead: 0, cacheWrite: 0 }); // +1.5s → suppressed
    clock = 3200;
    account.observe({ input: 0, output: 10, cacheRead: 0, cacheWrite: 0 }); // +2.2s → beat #2
    expect(beats).toEqual([
      { active: 1, outputTokens: 100, tokensLast10s: 100, at: 1000 },
      { active: 1, outputTokens: 150, tokensLast10s: 150, at: 3200 },
    ]);
    // Advance past the 10s window: the three earlier samples prune out.
    clock = 13500;
    account.observe({ input: 0, output: 5, cacheRead: 0, cacheWrite: 0 }); // → beat #3
    expect(beats[2]).toEqual({ active: 1, outputTokens: 155, tokensLast10s: 5, at: 13500 });
  });

  it("counts concurrent children in the active field", () => {
    const beats: UsageHeartbeat[] = [];
    let clock = 1000;
    const acc = new UsageAccountant({
      appendEntry: (type, data) => {
        if (type === USAGE_ENTRY) beats.push(data as UsageHeartbeat);
      },
      now: () => clock,
    });
    const first = acc.begin("a", "m");
    const second = acc.begin("b", "m");
    first.observe({ input: 0, output: 10, cacheRead: 0, cacheWrite: 0 });
    expect(beats.at(-1)?.active).toBe(2);
    clock = 4000;
    first.end();
    second.observe({ input: 0, output: 20, cacheRead: 0, cacheWrite: 0 });
    expect(beats.at(-1)?.active).toBe(1);
  });
});

describe("subagents child usage stream (T-067)", () => {
  // Spawns a real OS child; generous ceiling absorbs worst-case scheduler
  // starvation under the full parallel suite (the work itself is sub-second).
  it(
    "parses real usage from a fake child emitting JSON-mode events",
    { timeout: 60000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "jardopi-subagent-usage-"));
      const emitted = [
        '{"type":"session","version":3,"id":"x","cwd":"/"}',
        '{"type":"message_end","message":{"role":"user","content":"hi"}}',
        '{"type":"message_end","message":{"role":"assistant","usage":{"input":100,"output":50,"cacheRead":10,"cacheWrite":5,"totalTokens":160}}}',
        '{"type":"message_end","message":{"role":"assistant","usage":{"input":20,"output":30,"cacheRead":0,"cacheWrite":0,"totalTokens":50}}}',
        '{"type":"agent_end","messages":[]}',
      ];
      const script = join(dir, "emit.sh");
      const body = emitted.map((line) => `printf '%s\\n' '${line}'`).join("\n");
      writeFileSync(script, `#!/bin/sh\ncat > /dev/null\n${body}\n`, { mode: 0o755 });

      const observed: ChildUsage[] = [];
      let ended = 0;
      const report: UsageReporter = {
        begin: () => ({
          observe: (usage) => observed.push(usage),
          end: () => {
            ended += 1;
          },
        }),
      };
      const previous = process.env["JARDOPI_SUBAGENT_CMD"];
      process.env["JARDOPI_SUBAGENT_CMD"] = script;
      try {
        const handle = launchChild(
          {
            id: "a",
            name: "reviewer",
            task: "t",
            worktree: dir,
            status: "running",
            summary: "s",
            startedAt: 0,
          },
          { name: "reviewer", description: "", prompt: "p" },
          report,
        );
        const result = await handle.wait;
        expect(result.ok).toBe(true);
        expect(observed).toEqual([
          { input: 100, output: 50, cacheRead: 10, cacheWrite: 5 },
          { input: 20, output: 30, cacheRead: 0, cacheWrite: 0 },
        ]);
        expect(ended).toBe(1);
      } finally {
        if (previous === undefined) delete process.env["JARDOPI_SUBAGENT_CMD"];
        else process.env["JARDOPI_SUBAGENT_CMD"] = previous;
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("routes child usage to the parent session via appendEntry (full wiring)", async () => {
    const h = createHarness();
    const wiring: SubagentWiring = {
      loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
      managerFor: (cwd, onPill, report) =>
        new AgentManager({
          repoRoot: cwd,
          worktreeRoot: `${cwd}/.wt`,
          git: async () => {},
          launch: (_record, def) => {
            // A fake child that streams one usage event, then exits.
            const account = report.begin(def.name, def.model ?? "");
            account.observe({ input: 10, output: 20, cacheRead: 0, cacheWrite: 0 });
            account.end();
            return { wait: Promise.resolve({ ok: true }), cancel: () => {} };
          },
          summarize: async () => "working",
          now: () => 0,
          idFor: (ordinal) => `agent-${ordinal + 1}`,
          onChange: (records) => onPill(renderPill(records)),
        }),
    };
    registerSubagents(h.pi, wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    expect(h.entries.find((e) => e.customType === COMPLETION_ENTRY)?.data).toMatchObject({
      agent: "reviewer",
      input: 10,
      output: 20,
    });
    expect(h.entries.find((e) => e.customType === USAGE_ENTRY)?.data).toMatchObject({
      active: 1,
      outputTokens: 20,
      tokensLast10s: 20,
    });
  });
});

// ── T-079: /ultracode session orchestration toggle ─────────────────────────

interface ThinkingSpy {
  pi: ExtensionAPI;
  level: () => EffortLevel;
  setCalls: () => EffortLevel[];
}

/**
 * Wire /ultracode against the harness, spying on the thinking-level surface
 * (the harness's own getter is a fixed "off"). `on`/`registerCommand`/
 * `appendEntry` stay bound to the harness, so h.runCommand / h.emit / h.entries
 * still drive and observe it.
 */
function ultracodeHarness(h: Harness, startLevel: EffortLevel = "off"): ThinkingSpy {
  let level: EffortLevel = startLevel;
  const setCalls: EffortLevel[] = [];
  const pi: ExtensionAPI = {
    ...h.pi,
    getThinkingLevel: () => level,
    setThinkingLevel: (next) => {
      level = next;
      setCalls.push(next);
    },
  };
  registerUltracode(pi);
  return { pi, level: () => level, setCalls: () => setCalls };
}

const ULTRACODE_START_EVENT = {
  type: "before_agent_start",
  prompt: "",
  systemPrompt: "BASE PROMPT",
  systemPromptOptions: {},
};

async function beforeAgentStart(h: Harness): Promise<{ systemPrompt: string } | undefined> {
  const results = await h.emit("before_agent_start", ULTRACODE_START_EVENT);
  return results[0] as { systemPrompt: string } | undefined;
}

describe("subagents ultracode (T-079)", () => {
  it("defaults off, toggles, and reports status", async () => {
    const h = createHarness();
    ultracodeHarness(h);

    await h.runCommand("ultracode", "status");
    expect(h.notifications.at(-1)?.message).toBe("ultracode: off");

    await h.runCommand("ultracode"); // bare toggle -> on
    await h.runCommand("ultracode", "status");
    expect(h.notifications.at(-1)?.message).toBe("ultracode: on");

    await h.runCommand("ultracode"); // bare toggle -> off
    await h.runCommand("ultracode", "status");
    expect(h.notifications.at(-1)?.message).toBe("ultracode: off");
  });

  it("injects the directive ONLY while on (both states)", async () => {
    const h = createHarness();
    ultracodeHarness(h);

    expect(await beforeAgentStart(h)).toBeUndefined();

    await h.runCommand("ultracode", "on");
    const injected = await beforeAgentStart(h);
    expect(injected?.systemPrompt).toContain("BASE PROMPT");
    expect(injected?.systemPrompt).toContain(ORCHESTRATION_DIRECTIVE);

    await h.runCommand("ultracode", "off");
    expect(await beforeAgentStart(h)).toBeUndefined();
  });

  it("writes jardopi.ultracode entries on every toggle and on session reset", async () => {
    const h = createHarness();
    ultracodeHarness(h);

    await h.runCommand("ultracode", "on");
    await h.runCommand("ultracode", "off");
    expect(h.entries.filter((e) => e.customType === ULTRACODE_ENTRY).map((e) => e.data)).toEqual([
      { on: true },
      { on: false },
    ]);

    await h.emit("session_start", { type: "session_start", reason: "startup" });
    expect(h.entries.filter((e) => e.customType === ULTRACODE_ENTRY).at(-1)?.data).toEqual({
      on: false,
    });
  });

  it("session_start resets the toggle to off", async () => {
    const h = createHarness();
    ultracodeHarness(h);

    await h.runCommand("ultracode", "on");
    expect(await beforeAgentStart(h)).toBeDefined();

    await h.emit("session_start", { type: "session_start", reason: "new" });
    expect(await beforeAgentStart(h)).toBeUndefined();
  });

  it("bumps thinking to xhigh on, restores the prior level on off", async () => {
    const h = createHarness();
    const spy = ultracodeHarness(h, "high");

    await h.runCommand("ultracode", "on");
    expect(spy.level()).toBe("xhigh");
    expect(spy.setCalls()).toEqual(["xhigh"]);

    await h.runCommand("ultracode", "off");
    expect(spy.level()).toBe("high");
    expect(spy.setCalls()).toEqual(["xhigh", "high"]);
  });

  it("is idempotent: explicit on/off when already in that state does nothing", async () => {
    const h = createHarness();
    const spy = ultracodeHarness(h, "high");

    await h.runCommand("ultracode", "on");
    await h.runCommand("ultracode", "on"); // already on
    expect(h.notifications.at(-1)?.message).toBe("ultracode: already on");
    expect(h.entries.filter((e) => e.customType === ULTRACODE_ENTRY)).toHaveLength(1);
    expect(spy.setCalls()).toEqual(["xhigh"]);
  });

  it("warns on an unknown subcommand", async () => {
    const h = createHarness();
    ultracodeHarness(h);
    await h.runCommand("ultracode", "bogus");
    expect(h.notifications.at(-1)?.level).toBe("warning");
    expect(h.notifications.at(-1)?.message).toContain("unknown subcommand");
  });
});
