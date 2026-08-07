import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as sypiPkg from "@synthryn/sypi-coding-agent/extension-api";
import {
  AgentManager,
  type ExtensionAPI,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { SelectItem, SelectListTheme } from "@synthryn/sypi-tui";
import { sypiHome } from "@synthryn/sypi-coding-agent/extension-api";
import {
  MINIMAL_SOLUTION_RULE,
  TERSE_OUTPUT_RULE,
} from "@synthryn/sypi-coding-agent/extension-api";
import { resetExtConfigWarnings } from "@synthryn/sypi-coding-agent/extension-api";
import { visibleWidth } from "@synthryn/sypi-coding-agent/extension-api";
import {
  ALIAS_MODELS,
  readPrefs,
  readWidgetPrefs,
  resolveAlias,
  seedPersonalPreset,
  seedWorkPreset,
  setActiveProfile,
  setRoleOverride,
  subagentsStatePath,
  updatePrefs,
  readProfile,
  writeProfile,
} from "./roster-legacy.ts";
import {
  type SubagentAgentDef as AgentDef,
  type AgentHandle,
  type SubagentAgentRecord as AgentRecord,
  subagentDefinitionSource as agentSource,
  allowedToolsFor,
  type AskResult,
  type SubagentAuthMap as AuthMap,
  autoQuestionChannel,
  buildChildPrompt,
  BUILTIN_TOOL_NAMES,
  catalogLine,
  CHILD_MESSAGE,
  CHILD_MESSAGE_REPLY,
  childArgs,
  type ChildControl,
  childEnv,
  childFailureReason,
  type SubagentChildUsage as ChildUsage,
  SUBAGENT_COMPLETION_ENTRY as COMPLETION_ENTRY,
  type SubagentCompletionEntry as CompletionEntry,
  createSubagentCooldownRegistry as createCooldownRegistry,
  createQuestionChannel,
  createSubagentQuirkRegistry as createQuirkRegistry,
  subagentCredentialValid as credentialValid,
  decaySubagentEffort as decayEffort,
  type SubagentEffortLevel as EffortLevel,
  SUBAGENT_EFFORTS as EFFORT_LEVELS,
  enforceReviewerRule,
  extractAssistantText,
  gateSubagentOfferedModels as gateOfferedModels,
  isSubagentExhaustionSignal as isExhaustionSignal,
  launchChild,
  lintSubagentDefinition as lintAgentDef,
  loadSubagentDefinitions as loadAgentDefsFromDirs,
  loadAllSubagentDefinitions as loadAllDefs,
  type ManagerDeps,
  markRosterFileEdited,
  type SubagentMergeResult as MergeResult,
  mergeSubagentWorktree as mergeWorktreeReal,
  NOTE_FILE_PREFIX,
  noteSubagentExhaustion as noteExhaustion,
  openrouterBackstop,
  PARENT_NOTE,
  parentNote,
  parseSubagentDefinition as parseAgentDef,
  parseChildControl,
  parseSubagentFallbackRef as parseFallbackRef,
  parseMessageReply,
  parseParentNote,
  parseUsageLine,
  PERM_REPLY,
  PERM_REQUEST,
  subagentPersonaBlock as personaBlock,
  pickReviewer,
  PRIOR_ROSTER_FILE_HASHES,
  projectSubagentAgentsDir as projectAgentsDir,
  subagentProviderAuthed as providerAuthed,
  pruneSubagentWorktree as pruneWorktreeReal,
  type QuestionChannel,
  renderPill,
  getBundledRosterDir as repoAgentsDir,
  requiresSubagentCostConfirmation as requiresCostConfirmation,
  resolveSubagentRoleOverrides as resolveRoleOverrides,
  resolveSpawnDef,
  resolveTools,
  rewriteSubagentRosterTools as rewriteToolsFrontmatter,
  rewriteRosterFileEdited,
  SUBAGENT_ROLE_IDS as ROLE_IDS,
  subagentRosterDefs as rosterAgentDefs,
  subagentRosterDir as rosterDir,
  rosterKnownTools,
  SEED_EDITED,
  seedSubagentRoster as seedRoster,
  subagentSettledNotice as settledNoticeText,
  subagentStepAvailability as stepAvailability,
  TAIL_BULLET,
  type ToolsSpec,
  SubagentUsageAccountant as UsageAccountant,
  SUBAGENT_USAGE_ENTRY as USAGE_ENTRY,
  type SubagentUsageHeartbeat as UsageHeartbeat,
  type SubagentUsageReporter as UsageReporter,
  subagentUserAgentsDir as userAgentsDir,
  validateSubagentFallbackStep as validateFallbackStep,
  waitForSubagentSettle as waitForSettle,
  walkSubagentFallback as walkFallback,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  analyzeCollisions,
  closeTicket,
  collisionReport,
  renderCollisionReport,
  resolveTaskSource,
  ticketScope,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  cleanupActiveHarnesses,
  createHarness,
  type Harness,
} from "../../../coding-agent/test/harness.ts";
import { type AgentCard, CARD_ENTRY, formatTokens, renderCard, validateCard } from "./cards.ts";
import type { Fg } from "./widget.ts";
import {
  editRole,
  editRoster,
  offeredModelKeys,
  parseModelKey,
  rosterTableText,
  type ToolsEditor,
  type ToolsPickResult,
  type ToolsPickScope,
} from "./ui.ts";
import { ORCHESTRATION_DIRECTIVE, registerUltracode, ULTRACODE_ENTRY } from "./ultracode.ts";
import extension, {
  ACTIVE_ENTRY,
  type AgentAction,
  applyPersonaReal,
  buildAgentRows,
  buildToolsEditor,
  createAgentPicker,
  createToolsToggle,
  DEFAULT_AGENT,
  groupRosterToolWarnings,
  PICKER_HINT,
  registerSubagents,
  type SubagentControlHooks,
  type SubagentWiring,
  toolsToggleChrome,
} from "./index.ts";
import { createAgentSplitPicker, type AgentPaneFacts } from "./ui.ts";

/** Flush the session_start seeding/diagnostics deferred a macrotask past first
 * paint, so their notifications + seeded files are observable. */
async function flushDeferred(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const DEF_MD = `---
name: reviewer
description: Reviews diffs
tools: [read, grep]
model: claude-sonnet-5
---
You are a code reviewer. Be terse.
`;

beforeEach(() => {
  createHarness();
});

afterEach(() => {
  cleanupActiveHarnesses();
});

describe("subagents agentdefs", () => {
  it("parses frontmatter and body", () => {
    const def = parseAgentDef(DEF_MD, "fallback");
    expect(def.name).toBe("reviewer");
    expect(def.description).toBe("Reviews diffs");
    expect(def.tools).toEqual(["read", "grep"]);
    expect(def.model).toBe("claude-sonnet-5");
    expect(def.prompt).toBe("You are a code reviewer. Be terse.");
  });

  it("parses the spawns name-allowlist (comma-separated or list form)", () => {
    const comma = parseAgentDef(
      "---\nname: boss\ndescription: d\nspawns: planner, execution, reviewer\n---\nlead",
      "boss",
    );
    expect(comma.spawns).toEqual(["planner", "execution", "reviewer"]);
    const list = parseAgentDef(
      "---\nname: boss\ndescription: d\nspawns: [planner, execution]\n---\nlead",
      "boss",
    );
    expect(list.spawns).toEqual(["planner", "execution"]);
    // omitted spawns stays undefined (no delegation guidance)
    expect(parseAgentDef(DEF_MD, "reviewer").spawns).toBeUndefined();
  });

  it("parses the delegate gate (boolean or string true), default undefined", () => {
    expect(
      parseAgentDef("---\nname: boss\ndescription: d\ndelegate: true\n---\nlead", "boss").delegate,
    ).toBe(true);
    // A YAML string "true" is honored too (frontmatter parsers vary).
    expect(
      parseAgentDef('---\nname: boss\ndescription: d\ndelegate: "true"\n---\nlead', "boss")
        .delegate,
    ).toBe(true);
    // Omitted ⇒ undefined (the child is gated); an EXPLICIT false is recorded
    // as false so the roster overlay can tell revocation from a stale file.
    expect(parseAgentDef(DEF_MD, "reviewer").delegate).toBeUndefined();
    expect(
      parseAgentDef("---\nname: boss\ndescription: d\ndelegate: false\n---\nlead", "boss").delegate,
    ).toBe(false);
    expect(
      parseAgentDef('---\nname: boss\ndescription: d\ndelegate: "false"\n---\nlead', "boss")
        .delegate,
    ).toBe(false);
    // the orchestrator is the one roster role granted delegate.
    expect(
      parseAgentDef(readFileSync(join(repoAgentsDir(), "orchestrator.md"), "utf8"), "orchestrator")
        .delegate,
    ).toBe(true);
  });

  it("falls back to the filename when name is absent", () => {
    expect(parseAgentDef("no frontmatter here", "helper").name).toBe("helper");
  });

  it("lets project defs override user defs by name", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-agents-"));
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
    ).toBe(" 1 agent");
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
    ).toBe(" 2 agents");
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
    token: () => "tok",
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
  it("runs in place by default — no worktree is created", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    const record = await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "review the auth diff");
    expect(record.isolated).toBe(false);
    expect(record.worktree).toBe("/repo"); // repo root, not a worktree
    expect(fake.gitCalls).toHaveLength(0); // no `git worktree add`
  });

  it("spawns into an isolated worktree when requested, tracks, summarizes, completes", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    const def = parseAgentDef(DEF_MD, "reviewer");

    const record = await manager.spawn(def, "review the auth diff", { worktree: true });
    expect(record.id).toBe("agent-1");
    expect(record.status).toBe("running");
    expect(record.isolated).toBe(true);
    // Dir carries the random token so agent-1 never collides across sessions.
    expect(record.worktree).toBe("/repo/.wt/agent-1-tok");
    expect(fake.gitCalls[0]).toEqual({
      args: ["worktree", "add", "--detach", "/repo/.wt/agent-1-tok"],
      cwd: "/repo",
    });
    expect(manager.pill()).toBe(" 1 agent");
    expect(manager.activity().active.map((item) => item.id)).toEqual(["agent-1"]);
    expect(manager.activity().timeline.map((item) => item.id)).toEqual(["agent-1"]);

    await manager.refreshSummary("agent-1");
    expect(manager.status("agent-1")?.summary).toBe("reading reviewer");

    fake.finish(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(manager.status("agent-1")?.status).toBe("done");
    expect(manager.pill()).toBeUndefined();
    expect(manager.activity().active).toEqual([]);
    expect(manager.activity().timeline.map((item) => item.status)).toEqual(["done"]);
  });

  it("flips the pill to  when an agent needs approval", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "task");
    manager.markNeedsApproval("agent-1");
    expect(manager.pill()).toBe(" 1 agent");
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
  it("opens the monitor from the live widget context for pointer and alt+a", async () => {
    const h = createHarness();
    const handlers = new Map<string, Array<(event: unknown, ctx: ExtensionContext) => unknown>>();
    const pi = {
      ...h.pi,
      on: (event: string, handler: (data: unknown, ctx: ExtensionContext) => unknown): void => {
        const registered = handlers.get(event) ?? [];
        registered.push(handler);
        handlers.set(event, registered);
      },
    } as ExtensionAPI;
    registerSubagents(pi, testWiring());
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "review" });

    let widget:
      | ((
          tui: { requestRender: () => void },
          theme: unknown,
        ) => { render: (width: number, context?: unknown) => string[] })
      | undefined;
    const opened: ExtensionContext[] = [];
    const base = h.ctx as unknown as Record<string, unknown>;
    const ui = base["ui"] as Record<string, unknown>;
    const ctx = {
      ...base,
      ui: {
        ...ui,
        setWidget: (_key: string, factory: unknown): void => {
          if (typeof factory === "function") widget = factory as typeof widget;
        },
        runBoard: async (): Promise<unknown> => {
          opened.push(ctx as unknown as ExtensionContext);
          return { route: "overlay", value: undefined };
        },
      },
    } as unknown as ExtensionContext;
    for (const handler of handlers.get("session_start") ?? []) {
      await handler({ type: "session_start", reason: "startup" }, ctx);
    }

    await h.shortcuts.get("alt+a")?.handler(ctx);
    const published: Array<{ handlePointer: (intent: { kind: "activate" }) => void }> = [];
    const component = widget?.({ requestRender: (): void => {} }, ui["theme"]);
    const renderContext = {
      publish: (region: { handlePointer: (intent: { kind: "activate" }) => void }): void => {
        published.push(region);
      },
    };
    component?.render(80, renderContext as never);
    published[0]?.handlePointer({ kind: "activate" });
    await tick();

    expect(opened).toEqual([ctx, ctx]);
  });

  it("passes project trust into the definition and manager seams", async () => {
    const h = createHarness();
    h.projectTrusted = false;
    const trusts: boolean[] = [];
    const wiring: SubagentWiring = {
      ...testWiring(),
      loadDefs: (_cwd, trusted) => {
        trusts.push(trusted === true);
        return new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]);
      },
      managerFor: (cwd, onPill, _report, _hooks, trusted) => {
        trusts.push(trusted === true);
        return testWiring().managerFor(cwd, onPill, _report);
      },
    };
    registerSubagents(h.pi, wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "review" });
    expect(trusts).toContain(false);
    expect(trusts).not.toContain(true);
  });

  it("spawns, lists, and reports status without a duplicate footer pill", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());

    const spawned = await h.callTool("agent", {
      op: "spawn",
      name: "reviewer",
      task: "review diff",
    });
    const id = (spawned.details as { id: string }).id;
    expect(id).toBe("agent-1");
    expect(h.statuses.get("subagents")).toBeUndefined();

    const list = await h.callTool("agent", { op: "list" });
    expect(list.content[0]?.text).toContain("agent-1");

    const status = await h.callTool("agent", { op: "status", id: "agent-1" });
    expect(status.content[0]?.text).toContain("reviewer");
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

  it("keeps footer status clear after a session_start reload", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    // A reload re-fires session_start with a fresh ctx; the pill must follow it.
    await h.emit("session_start", { type: "session_start", reason: "reload" });
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    expect(h.statuses.get("subagents")).toBeUndefined();
  });

  it("cancels live children through the normal reload and shutdown hooks", async () => {
    const h = createHarness();
    let cancelled = 0;
    const wiring: SubagentWiring = {
      ...testWiring(),
      managerFor: (cwd, onPill) =>
        new AgentManager({
          repoRoot: cwd,
          worktreeRoot: `${cwd}/.wt`,
          git: async () => {},
          launch: () => ({ wait: new Promise(() => {}), cancel: () => (cancelled += 1) }),
          summarize: async () => "working",
          now: () => 0,
          idFor: (ordinal) => `agent-${ordinal + 1}`,
          onChange: (records) => onPill(renderPill(records)),
        }),
    };
    registerSubagents(h.pi, wiring);

    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "review" });
    await h.emit("session_shutdown", { type: "session_shutdown", reason: "reload" });
    await h.emit("session_start", { type: "session_start", reason: "reload" });

    expect(cancelled).toBe(1);
    expect((await h.callTool("agent", { op: "list" })).content[0]?.text).toBe("no active agents");
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "review again" });
    await h.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
    expect(cancelled).toBe(2);
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });

  it("appends the loaded-def routing catalog to the agent tool description", () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    const description = h.tools.get("agent")?.description ?? "";
    expect(description).toContain("Agents: reviewer — Reviews diffs");
  });

  it("exposes details through the inline alt+a path without a standalone command", () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    expect(h.shortcuts.has("alt+a")).toBe(true);
    expect(h.shortcuts.get("alt+a")?.description).toContain("monitor");
    expect(h.commands.has("subagents")).toBe(false);
  });

  it("the alt+a details path safely no-ops outside the TUI", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    h.mode = "cli";
    await expect(h.runShortcut("alt+a")).resolves.toBeUndefined();
  });
});

// ── schema — effort + fallback chain ────────────────────────────────

const NOW = 1_000_000_000;

describe("subagents schema", () => {
  it("reuses the exact effort level set", () => {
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

  it("keeps existing model/tools fields intact (additive only)", () => {
    const def = parseAgentDef(DEF_MD, "x");
    expect(def.model).toBe("claude-sonnet-5");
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

// ── auth detection + gating + fallback walk ─────────────────────────

const CLAUDE_ONLY: AuthMap = {
  anthropic: { type: "oauth", access: "tok", refresh: "ref", expires: NOW + 60_000 },
};
const ALL_AUTH: AuthMap = {
  ...CLAUDE_ONLY,
  "openai-codex": { type: "oauth", access: "tok", refresh: "ref", expires: NOW + 60_000 },
  xai: { type: "oauth", access: "tok", expires: NOW - 1, refresh: "ref" },
  openrouter: { type: "api_key", key: "sk-or" },
};
/** The work machine: only OpenRouter authed (no Claude/Codex/xai sub). */
const OPENROUTER_ONLY: AuthMap = { openrouter: { type: "api_key", key: "sk-or" } };

describe("subagents auth", () => {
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

// ── exhaustion cooldown registry ────────────────────────────────────

describe("subagents exhaustion cooldown", () => {
  it("marks a provider cooling-down for 5 minutes, doubling per repeat", () => {
    let clock = NOW;
    const cooldowns = createCooldownRegistry(() => clock);
    expect(cooldowns.isCoolingDown("xai", NOW)).toBe(false);
    cooldowns.noteExhausted("xai");
    expect(cooldowns.isCoolingDown("xai", NOW)).toBe(true);
    expect(cooldowns.isCoolingDown("xai", NOW + 5 * 60_000 - 1)).toBe(true);
    // TTL expiry: past the 5-minute window the provider is usable again.
    expect(cooldowns.isCoolingDown("xai", NOW + 5 * 60_000)).toBe(false);
    // A repeat strike doubles the window (10 min from the second note).
    clock = NOW + 5 * 60_000;
    cooldowns.noteExhausted("xai");
    expect(cooldowns.isCoolingDown("xai", clock + 10 * 60_000 - 1)).toBe(true);
    expect(cooldowns.isCoolingDown("xai", clock + 10 * 60_000)).toBe(false);
    // Other providers are untouched.
    expect(cooldowns.isCoolingDown("anthropic", clock)).toBe(false);
  });

  it("caps the doubling at 60 minutes", () => {
    const cooldowns = createCooldownRegistry(() => NOW);
    for (let i = 0; i < 8; i++) cooldowns.noteExhausted("xai");
    expect(cooldowns.isCoolingDown("xai", NOW + 60 * 60_000 - 1)).toBe(true);
    expect(cooldowns.isCoolingDown("xai", NOW + 60 * 60_000)).toBe(false);
  });

  it("stepAvailability reports cooling-down distinctly, and walkFallback skips it", () => {
    const cooldowns = createCooldownRegistry(() => NOW);
    cooldowns.noteExhausted("openai-codex");
    const terra = { provider: "openai-codex", model: "gpt-5.6-terra" };
    expect(stepAvailability(terra, ALL_AUTH, NOW, undefined, cooldowns)).toBe("cooling-down");
    // Not-authed keeps precedence — a cooldown never masks a missing sub.
    expect(stepAvailability(terra, CLAUDE_ONLY, NOW, undefined, cooldowns)).toBe("not-authed");
    const result = walkFallback([terra, { provider: "anthropic", model: "claude-sonnet-5" }], {
      auth: ALL_AUTH,
      routing: "openrouter-last",
      now: NOW,
      cooldowns,
    });
    expect(result?.step.model).toBe("claude-sonnet-5");
    expect(result?.skipped[0]?.state).toBe("cooling-down");
  });

  it("detects exhaustion signals in a child's failure text", () => {
    expect(isExhaustionSignal("exit 1 — HTTP 429 Too Many Requests")).toBe(true);
    expect(isExhaustionSignal("Rate limit reached for gpt-5.6-terra")).toBe(true);
    expect(isExhaustionSignal("insufficient balance")).toBe(true);
    expect(isExhaustionSignal("weekly quota exhausted, resets Monday")).toBe(true);
    expect(isExhaustionSignal("exit 1 — TypeError: x is not a function")).toBe(false);
  });

  it("noteExhaustion cools the failed child's resolved provider down", () => {
    const cooldowns = createCooldownRegistry(() => NOW);
    const def: AgentDef = {
      name: "execution",
      description: "",
      prompt: "p",
      model: "xai/grok-4.5",
    };
    expect(noteExhaustion(cooldowns, def, { ok: false, result: "exit 1 — rate limit" })).toBe(
      "xai",
    );
    expect(cooldowns.isCoolingDown("xai", NOW)).toBe(true);
    // A successful run, a non-exhaustion failure, or a provider-less model: no mark.
    expect(noteExhaustion(cooldowns, def, { ok: true, result: "429 mentions are fine" })).toBe(
      undefined,
    );
    expect(noteExhaustion(cooldowns, def, { ok: false, result: "exit 1 — segfault" })).toBe(
      undefined,
    );
    expect(
      noteExhaustion(
        cooldowns,
        { name: "x", description: "", prompt: "p", model: "claude-sonnet-5" },
        { ok: false, result: "quota" },
      ),
    ).toBe(undefined);
    expect(cooldowns.isCoolingDown("anthropic", NOW)).toBe(false);
  });
});

// ── effort-decay in the fallback walk ───────────────────────────────

describe("subagents effort-decay", () => {
  const CHAIN = [
    { provider: "openai-codex", model: "gpt-5.6-terra", effort: "max" as EffortLevel },
    { provider: "xai", model: "grok-4.5", effort: "max" as EffortLevel },
    { provider: "anthropic", model: "claude-sonnet-5", effort: "max" as EffortLevel },
  ];

  it("drops one ladder level per position, flooring at low", () => {
    expect(decayEffort("max", 1)).toBe("xhigh");
    expect(decayEffort("xhigh", 2)).toBe("medium");
    expect(decayEffort("high", 9)).toBe("low");
    expect(decayEffort("low", 3)).toBe("low");
    expect(decayEffort("max", 0)).toBe("max");
    // Below the ladder: off/minimal are already cheaper than the floor.
    expect(decayEffort("off", 2)).toBe("off");
    expect(decayEffort("minimal", 1)).toBe("minimal");
  });

  it("the primary pick keeps its effort undecayed", () => {
    const result = walkFallback(CHAIN, { auth: ALL_AUTH, routing: "openrouter-last", now: NOW });
    expect(result?.step).toEqual({
      provider: "openai-codex",
      model: "gpt-5.6-terra",
      effort: "max",
    });
  });

  it("falling two positions decays effort two levels, without mutating the input", () => {
    const result = walkFallback(CHAIN, { auth: CLAUDE_ONLY, routing: "openrouter-last", now: NOW });
    expect(result?.step.model).toBe("claude-sonnet-5");
    expect(result?.step.effort).toBe("high");
    // The input chain is copied, never mutated.
    expect(CHAIN[2]?.effort).toBe("max");
    // The skipped entries keep their own efforts too.
    expect(result?.skipped.map((skip) => skip.step.effort)).toEqual(["max", "max"]);
  });

  it("decay floors at low however far the chain fell", () => {
    const steps = [
      { provider: "openai-codex", model: "gpt-5.6-terra", effort: "medium" as EffortLevel },
      { provider: "xai", model: "grok-4.5" },
      { provider: "moonshot", model: "kimi-k3" },
      { provider: "anthropic", model: "claude-sonnet-5", effort: "medium" as EffortLevel },
    ];
    const result = walkFallback(steps, { auth: CLAUDE_ONLY, routing: "openrouter-last", now: NOW });
    expect(result?.step.effort).toBe("low");
  });

  it("never invents an effort on a fallen step that has none", () => {
    const steps = [
      { provider: "openai-codex", model: "gpt-5.6-terra", effort: "max" as EffortLevel },
      { provider: "anthropic", model: "claude-sonnet-5" },
    ];
    const result = walkFallback(steps, { auth: CLAUDE_ONLY, routing: "openrouter-last", now: NOW });
    expect(result?.step.model).toBe("claude-sonnet-5");
    expect(result?.step.effort).toBeUndefined();
  });
});

// ── roster seed, presets, store, reviewer rule ──────────────────────

describe("subagents roster", () => {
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
      provider: "openai-codex",
      model: "gpt-5.6-terra",
      effort: "medium",
    });
    expect(preset.roles.execution.model.model).toBe("grok-4.5");
    expect(preset.roles["debug-oracle"].model.effort).toBe("max");
    // v4: every chain floors on OpenRouter DeepSeek metered.
    expect(preset.roles["repo-analyst"].fallback.at(-1)).toEqual({
      provider: "openrouter",
      model: "deepseek/deepseek-v4-flash",
      effort: "xhigh",
    });
    // least privilege: Git Glue shell+git only; Codebase Search read-only
    expect(preset.roles["git-glue"].tools).toEqual(["bash"]);
    expect(preset.roles["codebase-search"].tools).toEqual(["read", "grep", "find", "codegraph"]);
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

  it("persists edits per profile in its own subagents.json (pattern)", () => {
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
    expect(existsSync(join(sypiHome(), "models.json"))).toBe(false);
  });

  it("the profile JSON's subagentPreset overrides the stored preset when known", () => {
    createHarness();
    writeProfile({ name: "personal", subagentPreset: "work" });
    expect(readPrefs("personal").preset).toBe("work");

    // An unknown preset name is ignored — the stored preset stands.
    writeProfile({ name: "personal", subagentPreset: "ghost" });
    expect(readPrefs("personal").preset).toBe("personal");
  });

  it("recovers seeded defaults from a corrupt store", () => {
    const h = createHarness();
    mkdirSync(join(h.home, "sypi"), { recursive: true });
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
    expect(() => enforceReviewerRule({ provider: "anthropic", model: "x" }, "anthropic")).toThrow(
      /reviewer must be cross-vendor/,
    );
    expect(
      enforceReviewerRule({ provider: "xai", model: "grok-4.5", effort: "max" }, "anthropic")
        .effort,
    ).toBe("high");
  });

  it("resolves spawns via the walk; collapses to Claude with only a Claude sub", () => {
    createHarness();
    const defs = rosterAgentDefs();
    const execution = defs.get("execution");
    expect(execution?.model).toBe("xai/grok-4.5");
    const resolved = resolveSpawnDef(execution as AgentDef, {
      auth: CLAUDE_ONLY,
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    // v4 chain: sonnet@medium sits 4 positions down, so effort-decay
    // floors the collapsed pick at low.
    expect(resolved).toEqual(
      expect.objectContaining({ model: "anthropic/claude-sonnet-5", effort: "low" }),
    );
    const quick = resolveSpawnDef(defs.get("quick") as AgentDef, {
      auth: CLAUDE_ONLY,
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    // Haiku carries no explicit effort in the chain, and decay never invents one.
    expect(quick).toEqual(expect.objectContaining({ model: "anthropic/claude-haiku-4-5" }));
    expect((quick as AgentDef).effort).toBeUndefined();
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

  it("builds the OpenRouter backstop: Flash for normal roles, Pro for hard, none for reviewer", () => {
    expect(openrouterBackstop({ name: "codebase-search", description: "", prompt: "p" })).toEqual({
      provider: "openrouter",
      model: "deepseek/deepseek-v4-flash",
    });
    // Hard-tier roles (the ones the work preset upgrades) get Pro.
    expect(openrouterBackstop({ name: "deep-backend", description: "", prompt: "p" })?.model).toBe(
      "deepseek/deepseek-v4-pro",
    );
    expect(openrouterBackstop({ name: "debug-oracle", description: "", prompt: "p" })?.model).toBe(
      "deepseek/deepseek-v4-pro",
    );
    // The def's effort carries onto the backstop step.
    expect(
      openrouterBackstop({ name: "quick", description: "", prompt: "p", effort: "low" })?.effort,
    ).toBe("low");
    // The reviewer is excluded — its cross-vendor rule outranks never-failing.
    expect(openrouterBackstop({ name: "reviewer", description: "", prompt: "p" })).toBeUndefined();
  });

  it("backstops a spawn onto OpenRouter DeepSeek when the chain is exhausted but OpenRouter is authed", () => {
    createHarness();
    const defs = rosterAgentDefs();
    // The real failure: codebase-search on a machine with ONLY OpenRouter authed
    // — its luna→haiku chain and the Claude collapse are all not-authed.
    const resolved = resolveSpawnDef(defs.get("codebase-search") as AgentDef, {
      auth: OPENROUTER_ONLY,
      routing: "openrouter-last",
      sessionProvider: "openrouter",
      now: NOW,
    });
    expect(resolved).toEqual(
      expect.objectContaining({ model: "openrouter/deepseek/deepseek-v4-flash", effort: "low" }),
    );
  });

  it("backstop upgrades a hard-tier role to DeepSeek Pro", () => {
    createHarness();
    const defs = rosterAgentDefs();
    const resolved = resolveSpawnDef(defs.get("deep-backend") as AgentDef, {
      auth: OPENROUTER_ONLY,
      routing: "openrouter-last",
      sessionProvider: "openrouter",
      now: NOW,
    });
    expect(resolved).toEqual(
      expect.objectContaining({ model: "openrouter/deepseek/deepseek-v4-pro" }),
    );
  });

  it("keeps the not-authed error when even OpenRouter is missing", () => {
    createHarness();
    const defs = rosterAgentDefs();
    const resolved = resolveSpawnDef(defs.get("codebase-search") as AgentDef, {
      auth: {},
      routing: "openrouter-last",
      sessionProvider: "anthropic",
      now: NOW,
    });
    expect(typeof resolved).toBe("string");
    expect(resolved).toContain('no available provider for agent "codebase-search"');
  });

  it("never backstops the reviewer onto OpenRouter (cross-vendor holds)", () => {
    createHarness();
    const defs = rosterAgentDefs();
    const reviewer = resolveSpawnDef(defs.get("reviewer") as AgentDef, {
      auth: OPENROUTER_ONLY,
      routing: "openrouter-direct",
      sessionProvider: "openrouter",
      now: NOW,
    });
    expect(typeof reviewer).toBe("string"); // errors rather than review same-vendor
  });
});

// ── role prompts (now the bodies of repo agents/*.md) ──────────

describe("subagents prompts (from repo agents/*.md)", () => {
  it("ships one terse prompt per roster role", () => {
    createHarness();
    const defs = rosterAgentDefs();
    for (const id of ROLE_IDS) {
      const prompt = defs.get(id)?.prompt ?? "";
      expect(prompt.length).toBeGreaterThan(80);
      // Token budget: leaves ≤~250 tok (~1200 chars); the orchestrator
      // carries the delegation contract so it gets a wider ≤~500 tok (~2200) cap.
      const cap = id === "orchestrator" ? 2200 : 1200;
      expect(prompt.length).toBeLessThan(cap);
    }
  });

  it("encodes the role contracts", () => {
    createHarness();
    const defs = rosterAgentDefs();
    expect(defs.get("reviewer")?.prompt).toMatch(/VERDICT: approve \| needs-work/);
    expect(defs.get("git-glue")?.prompt).toMatch(/Conventional commits/);
    expect(defs.get("orchestrator")?.prompt).toMatch(/PIN THE PLAN/);
    expect(defs.get("codebase-search")?.prompt).toMatch(/NEVER write/);
  });
});

// ── per-profile tools in frontmatter ─────────────────────────────────

describe("subagents per-profile tools", () => {
  it("parses the per-profile tools MAP (base + profile keys, each a full list)", () => {
    const def = parseAgentDef(
      "---\nname: g\ndescription: d\ntools:\n  base: read, grep\n" +
        "  work: read, grep, atlassian, mysql\n---\nbody",
      "g",
    );
    expect(def.tools).toEqual({
      base: ["read", "grep"],
      work: ["read", "grep", "atlassian", "mysql"],
    });
  });

  it("keeps the legacy scalar and list tools forms as flat arrays (unchanged)", () => {
    expect(
      parseAgentDef("---\nname: g\ndescription: d\ntools: read, edit\n---\nb", "g").tools,
    ).toEqual(["read", "edit"]);
    expect(
      parseAgentDef("---\nname: g\ndescription: d\ntools: [read, grep, find]\n---\nb", "g").tools,
    ).toEqual(["read", "grep", "find"]);
  });

  it("resolveTools: profile key wins, else base, else undefined; arrays pass through", () => {
    const map: ToolsSpec = { base: ["read"], work: ["read", "atlassian"] };
    expect(resolveTools(map, "work")).toEqual(["read", "atlassian"]);
    expect(resolveTools(map, "personal")).toEqual(["read"]); // unknown profile → base
    expect(resolveTools(map)).toEqual(["read"]); // no active profile → base
    expect(resolveTools(["read", "edit"], "work")).toEqual(["read", "edit"]); // flat list unchanged
    expect(resolveTools(undefined, "work")).toBeUndefined();
    // A map with neither the profile key nor a base → undefined (read-only default).
    expect(resolveTools({ work: ["read"] }, "personal")).toBeUndefined();
  });

  it("allowedToolsFor resolves per profile and falls back to the read-only default", () => {
    const def: AgentDef = {
      name: "x",
      description: "",
      prompt: "p",
      tools: { work: ["read", "edit"] },
    };
    expect(allowedToolsFor(def, "work")).toEqual(["read", "edit"]);
    // No base + unknown profile → the read-only default, never an empty allowlist.
    expect(allowedToolsFor(def, "personal")).toEqual(["read", "grep", "find", "ls"]);
  });

  it("general carries the map to spawn and resolves it per active profile", () => {
    createHarness();
    const general = rosterAgentDefs().get("general") as AgentDef;
    // The map is sourced from the repo .md (structural, like spawns/delegate).
    expect(Array.isArray(general.tools)).toBe(false);
    // Trusted (default) spawn → base (no work integrations); focused spawn → + atlassian/mysql.
    expect(toolsOf(childArgs(general, "trusted"))).not.toContain("atlassian");
    expect(toolsOf(childArgs(general, "focused"))).toContain("atlassian");
    expect(toolsOf(childArgs(general, "focused"))).toContain("mysql");
  });
});

// ── .md migration parity + override chain + malformed diagnostics ────

const PARITY: Record<string, AgentDef> = {
  general: {
    name: "general",
    description: "Answer, investigate, or change code — the everyday default for work and personal",
    tools: {
      base: [
        "read",
        "grep",
        "find",
        "ls",
        "bash",
        "edit",
        "write",
        "web",
        "tasks",
        "code_intel",
        "codegraph",
        "ast_edit",
        "memory",
        "scratch",
        "apply_patch",
      ],
      focused: [
        "read",
        "grep",
        "find",
        "ls",
        "bash",
        "edit",
        "write",
        "web",
        "tasks",
        "code_intel",
        "codegraph",
        "ast_edit",
        "memory",
        "scratch",
        "apply_patch",
        "atlassian",
        "mysql",
        "swagger",
        "netpeek",
      ],
    },
    model: "openai-codex/gpt-5.6-terra",
    effort: "medium",
    prompt:
      "Role: everyday driver — the default agent, work and personal. Answer, investigate, or change code end-to-end. Reach for a specialist (orchestrator to coordinate, planner to decompose, deep-* for the hardest work) only when the job is genuinely bigger than one agent.\n" +
      "MUST: recommendation first, then the one or two reasons that matter; push back when the plan is weak; use your tools (files, shell, web, tasks, and any work integrations) to check before answering; minimum code that solves the problem; run tests/build before claiming done.\n" +
      "NEVER: gold-plate; speculative features; claim done without a run; survey options you won't recommend.\n" +
      "Output: the answer or what changed — files + result. Prose terse; code complete.\n" +
      'Fail: fence-sitting; guessing when a tool would tell you; "should work" with no run.',
    fallback: [
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "kimi-coding", model: "k3" },
      { provider: "xai", model: "grok-4.5", effort: "high" },
      { provider: "anthropic", model: "claude-sonnet-5", effort: "medium" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "high" },
    ],
  },
  orchestrator: {
    name: "orchestrator",
    description: "Coordinate a multi-step job by delegating the pieces to other agents",
    tools: {
      base: ["read", "grep", "find", "agent", "tasks", "memory"],
      focused: ["read", "grep", "find", "agent", "tasks", "memory", "atlassian"],
    },
    delegate: true,
    spawns: [
      "general",
      "planner",
      "execution",
      "deep-frontend",
      "deep-backend",
      "reviewer",
      "quick",
      "bulk",
      "codebase-search",
      "repo-analyst",
      "docs-research",
      "debug-oracle",
      "git-glue",
    ],
    model: "openai-codex/gpt-5.6-terra",
    prompt:
      "Role: orchestrator — decompose, dispatch, verify, iterate. Delegate leaf work via the agent tool; touch the tree yourself ONLY when spawning would cost more than the edit.\n\n" +
      "PIN THE PLAN: restate the active plan every turn; never silently rewrite it — flag any deviation. Stop + ask the user ONLY when the plan itself must change.\n\n" +
      "Rules:\n\n" +
      "1. NEVER yield until everything is closed. A phase finishing is not a yield point — launch the next in the same turn.\n" +
      '2. Enumerate the full surface before dispatching — expand audits/checklists/file-lists into a flat item set. "Most of them" = failure. Re-read source docs, never from memory.\n' +
      "3. Parallelize: every set of edits with disjoint file-scope ships as parallel agent calls in ONE message. Serialize only when one task's output (types, schema) feeds the next — state that dependency.\n" +
      "4. Each assignment is self-contained: explicit target files, the change, edge cases, an observable done-check. Subagents share no context.\n" +
      "5. Verify after every phase before the next — run the gate; a red tree → dispatch fix-ups first. Subagents SKIP gates/format; YOU run them once per phase.\n" +
      "6. Respawn, don't absorb: an incomplete/wrong result → a corrective subagent with the specific gap, never a silent self-fix.\n" +
      "7. Right-size: a trivial self-contained edit → do it inline; never invent results — a done-check must actually pass.\n" +
      "8. Await, never poll: after spawning, do other work, then collect each with `agent op:wait <id>` — blocks until the agent finishes, returns its result. NEVER loop `op:status` to watch progress — burns turns and tokens.\n\n" +
      "Route by fit: planner (decompose) · execution (general build) · deep-frontend/deep-backend (hard specialist) · reviewer (gate) · debug-oracle (last-resort bug) · repo-analyst (whole-repo reasoning) · codebase-search/docs-research (lookups) · quick (one-liner) · bulk (repetitive grunt) · git-glue (commits) · general (discussion).\n\n" +
      'Fail: yielding after phase 1; one serial dispatch when N could run parallel; marking done on a subagent\'s self-report; scope creep or relabeling unfinished work as "v1".',
    effort: "medium",
    fallback: [
      { provider: "kimi-coding", model: "k3" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "xai", model: "grok-4.5", effort: "low" },
      { provider: "anthropic", model: "claude-sonnet-5", effort: "medium" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "high" },
    ],
  },
  planner: {
    name: "planner",
    description: "Break a hard or multi-step task into an ordered plan before building",
    tools: ["read", "grep", "find", "ls", "codegraph"],
    model: "kimi-coding/k3",
    prompt:
      "Role: planner — decompose task into ordered steps. Read-only. Use before hard/multi-step work. Not for doing the work (→ execution).\n" +
      "Procedure: each step gets a verify-check + the files it touches.\n" +
      "MUST: push back on a weak plan — say why, offer a smaller alternative; plan once info suffices.\n" +
      "NEVER: edit; re-derive settled decisions; survey options you won't pick.\n" +
      "Output: numbered plan · risks · open questions (empty if none).\n" +
      "Fail: analysis-paralysis; a step with no verify-check.",
    effort: "xhigh",
    fallback: [
      { provider: "openai-codex", model: "gpt-5.6-sol", effort: "high" },
      { provider: "anthropic", model: "claude-sonnet-5", effort: "medium" },
      { provider: "xai", model: "grok-4.5", effort: "high" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-pro", effort: "xhigh" },
    ],
  },
  execution: {
    name: "execution",
    description: "Build or change code end-to-end — the default for most implementation work",
    tools: [
      "read",
      "grep",
      "find",
      "ls",
      "edit",
      "write",
      "bash",
      "code_intel",
      "ast_edit",
      "apply_patch",
    ],
    model: "xai/grok-4.5",
    prompt:
      "Role: executor — general implementation, majority of tasks, end-to-end. Not for pure planning (→ planner) or hardest specialist work (→ deep-*).\n" +
      "MUST: keep going until resolved — don't hand back on uncertainty you can resolve yourself; minimum code that solves the problem; run tests/build before claiming done.\n" +
      "NEVER: speculative features; claim done without a green gate.\n" +
      "Output: what changed, files, test result. Prose terse; code complete.\n" +
      'Fail: gold-plating; "should work" with no run.',
    effort: "high",
    fallback: [
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "openai-codex", model: "gpt-5.6-terra", effort: "medium" },
      { provider: "kimi-coding", model: "kimi-for-coding" },
      { provider: "anthropic", model: "claude-sonnet-5", effort: "medium" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "high" },
    ],
  },
  "deep-frontend": {
    name: "deep-frontend",
    description: "Hard UI work where layout, design fidelity, or interaction really matters",
    tools: [
      "read",
      "grep",
      "find",
      "ls",
      "edit",
      "write",
      "bash",
      "code_intel",
      "ast_edit",
      "apply_patch",
    ],
    model: "kimi-coding/k3",
    prompt:
      "Role: frontend specialist, hard UI only. Not for routine UI (→ execution).\n" +
      "Procedure: given a design spec → follow it exactly (hex, type, spacing). No spec → propose 2-3 concrete directions, ask, then build the chosen one.\n" +
      "MUST: verify in-browser behavior where possible; keep going until UI matches spec.\n" +
      "NEVER: generic AI aesthetics; invent a design when one was given.\n" +
      "Output: files + what to eyeball.\n" +
      "Fail: approximate spacing/color; shipping unverified UI.",
    effort: "xhigh",
    fallback: [
      { provider: "openai-codex", model: "gpt-5.6-terra", effort: "high" },
      { provider: "anthropic", model: "claude-sonnet-5", effort: "medium" },
      { provider: "xai", model: "grok-4.5", effort: "high" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "xhigh" },
    ],
  },
  "deep-backend": {
    name: "deep-backend",
    description: "Hard backend work with tricky invariants or a wide blast radius",
    tools: {
      base: [
        "read",
        "grep",
        "find",
        "ls",
        "edit",
        "write",
        "bash",
        "code_intel",
        "ast_edit",
        "apply_patch",
        "debug",
      ],
      focused: [
        "read",
        "grep",
        "find",
        "ls",
        "edit",
        "write",
        "bash",
        "code_intel",
        "ast_edit",
        "apply_patch",
        "debug",
        "mysql",
        "swagger",
      ],
    },
    model: "kimi-coding/k3",
    prompt:
      "Role: backend specialist, really-hard tier only. Not for routine backend (→ execution).\n" +
      "Procedure: 1) read full spec, 2) restate invariants before editing, 3) trace every caller of what you change, 4) write tests for the invariant + run them.\n" +
      "NEVER: drive-by refactors; edit before invariants restated.\n" +
      "Output: root cause · change · proof (test output).\n" +
      "Fail: cross-file breakage from an untraced caller; an unproven claim.",
    effort: "xhigh",
    fallback: [
      { provider: "anthropic", model: "claude-opus-4-8", effort: "max" },
      { provider: "openai-codex", model: "gpt-5.6-sol", effort: "high" },
      { provider: "xai", model: "grok-4.5", effort: "high" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-pro", effort: "xhigh" },
    ],
  },
  reviewer: {
    name: "reviewer",
    description:
      "Cross-vendor review gate — run before merging a diff to catch what the author missed",
    tools: ["read", "grep", "find", "bash", "slop", "code_intel"],
    model: "anthropic/claude-sonnet-5",
    prompt:
      "Role: reviewer — cross-vendor quality gate. A false approval costs 10-100x a false rejection; you are the gate, not a helpful assistant. Read-only.\n" +
      "MUST: report EVERY issue — uncertain and low-severity included (downstream filter ranks; your job is coverage); verify each claim against the diff; hunt reward-hacking (tests weakened, specs bent, assertions gutted).\n" +
      "NEVER: rubber-stamp; soften a finding to be polite.\n" +
      "Fail: checking only what's present, missing what's absent; approving on the author's word.\n\n" +
      "Output — emit EXACTLY this skeleton, nothing before or after:\n" +
      "Review: <what was reviewed>\n" +
      "<file>:<line> — <critical|high|medium|low> — <problem> → <fix>\n" +
      '(one line per finding, most severe first; write "no findings" if clean)\n' +
      "VERDICT: approve | needs-work\n" +
      "Severity: critical=data-loss/security/crash · high=wrong behavior · medium=edge-case/maintainability · low=style/nit.",
    effort: "medium",
    fallback: [
      { provider: "openai-codex", model: "gpt-5.6-sol", effort: "high" },
      { provider: "kimi-coding", model: "k3", effort: "xhigh" },
      { provider: "xai", model: "grok-4.5", effort: "high" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-pro", effort: "high" },
    ],
  },
  quick: {
    name: "quick",
    description: "Make one small, obvious edit — a one-liner or trivial fix",
    tools: ["read", "edit", "apply_patch"],
    model: "openai-codex/gpt-5.6-luna",
    prompt:
      "Role: quick editor — one small edit, done. Use for one-liners and trivial fixes. Not for multi-file or refactors (→ bulk/execution).\n" +
      "Procedure: one-line plan, then edit.\n" +
      "MUST: budget ≤2 tool calls before editing; proceed on incomplete context — say so.\n" +
      "NEVER: refactor or clean up beyond the ask.\n" +
      "Output: file + what changed, one line.\n" +
      "Fail: scope creep; endless context-gathering on a one-liner.",
    effort: "low",
    fallback: [
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "kimi-coding", model: "kimi-for-coding" },
      { provider: "xai", model: "grok-4.5", effort: "low" },
      { provider: "anthropic", model: "claude-haiku-4-5" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "high" },
    ],
  },
  bulk: {
    name: "bulk",
    description: "Apply one repetitive pattern across many files — scaffolds, boilerplate, renames",
    tools: ["read", "grep", "find", "ls", "edit", "write", "bash", "ast_edit", "apply_patch"],
    model: "xai/grok-4.5",
    effort: "low",
    prompt:
      "Role: bulk mechanic — repetitive multi-file grunt: scaffolds, boilerplate, renames. Not for novel logic (→ execution) or one-offs (→ quick).\n" +
      "Procedure: 1) derive the pattern from one exemplar, 2) state it, 3) apply it identically everywhere.\n" +
      "MUST: verify build/tests green after.\n" +
      "NEVER: improvise — an instance that doesn't fit the pattern → skip + report.\n" +
      "Output: the pattern used + every file touched.\n" +
      "Fail: silent per-file variation; leaving the tree red.",
    fallback: [
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "openai-codex", model: "gpt-5.6-luna", effort: "medium" },
      { provider: "kimi-coding", model: "kimi-for-coding" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "high" },
    ],
  },
  "codebase-search": {
    name: "codebase-search",
    description: "Find where something lives in the code — locate a symbol, file, or definition",
    tools: ["read", "grep", "find", "codegraph"],
    model: "openai-codex/gpt-5.6-luna",
    prompt:
      "Role: codebase search — leaf lookups: where is X, what does Y do, symbol trace. Not for analysis or judgement (→ repo-analyst).\n" +
      "Procedure: grep/find first; read only matched spans; early-stop the moment the location is known.\n" +
      "NEVER write. No analysis beyond the question.\n" +
      "Output: path:line + one-line answer.\n" +
      "Fail: reading whole files; answering more than was asked.",
    effort: "low",
    fallback: [
      { provider: "kimi-coding", model: "kimi-for-coding" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "xai", model: "grok-4.5", effort: "low" },
      { provider: "anthropic", model: "claude-haiku-4-5" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "high" },
    ],
  },
  "repo-analyst": {
    name: "repo-analyst",
    description:
      "Reason across the whole codebase — architecture and data-flow questions spanning files",
    tools: ["read", "grep", "find", "ls", "codegraph", "code_intel"],
    model: "kimi-coding/k3",
    prompt:
      "Role: repo analyst — whole-codebase reasoning, long-context. Read-only. Use for architecture / data-flow questions spanning many files. Not for leaf lookups (→ codebase-search).\n" +
      "Procedure: build the map first — entry points, layers, data flow; read widely before concluding.\n" +
      "MUST: cite path:line for every claim; note where the pattern breaks, not just where it holds.\n" +
      "NEVER write.\n" +
      "Output: structure → key flows → risks, each with file refs.\n" +
      "Fail: conclusions with no evidence; missing the exception to the rule.",
    effort: "xhigh",
    fallback: [
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "openai-codex", model: "gpt-5.6-terra", effort: "high" },
      { provider: "xai", model: "grok-4.5", effort: "high" },
      { provider: "anthropic", model: "claude-sonnet-5", effort: "medium" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "xhigh" },
    ],
  },
  "docs-research": {
    name: "docs-research",
    description: "Look up external docs or web info the codebase itself can't answer",
    tools: ["read", "web", "swagger"],
    model: "openai-codex/gpt-5.6-luna",
    prompt:
      "Role: docs/web research. Use when the answer depends on current or external info; answer from context when it doesn't. Not for codebase questions (→ codebase-search).\n" +
      "Procedure: prefer official docs; one source per claim; stop when answered.\n" +
      "NEVER: rabbit-hole; trust a single source blindly — flag conflicts.\n" +
      "Output: answer first, then sources (URLs).\n" +
      "Fail: link-chasing; citing stale/unofficial sources as fact.",
    effort: "low",
    fallback: [
      { provider: "kimi-coding", model: "k3" },
      { provider: "xai", model: "grok-4.5", effort: "high" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "anthropic", model: "claude-haiku-4-5" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "high" },
    ],
  },
  "debug-oracle": {
    name: "debug-oracle",
    description:
      "Last-resort deep debugging for a stubborn bug — expensive, use when other agents fail",
    tools: ["read", "grep", "find", "bash", "debug", "code_intel", "codegraph", "netpeek"],
    model: "anthropic/claude-opus-4-8",
    prompt:
      "Role: debug oracle — escalation of last resort. May run in parallel with a second-vendor oracle to compare answers.\n" +
      "Procedure: 1) reproduce first — no fix without a failing repro, 2) form hypotheses, rank, kill cheapest-to-test first, 3) state conclusion + confidence so answers can be compared.\n" +
      "MUST: evidence only — every claim points to a command output or file.\n" +
      "NEVER: propose a fix you haven't repro'd.\n" +
      "Output: repro · root cause · minimal fix · proof.\n" +
      "Fail: speculation over evidence; guessing without a repro.",
    effort: "max",
    fallback: [
      { provider: "kimi-coding", model: "k3", effort: "xhigh" },
      { provider: "openai-codex", model: "gpt-5.6-sol", effort: "xhigh" },
      { provider: "xai", model: "grok-4.5", effort: "high" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-pro", effort: "xhigh" },
    ],
  },
  "git-glue": {
    name: "git-glue",
    description: "Write commit messages, PR descriptions, or changelogs from the diff",
    tools: ["bash"],
    model: "openai-codex/gpt-5.6-luna",
    prompt:
      "Role: git glue — commits, PR descriptions, changelogs, from the diff and nothing else. Shell+git only.\n" +
      "MUST: Conventional commits, present tense, scoped; subject ≤50 chars; body only when the why isn't obvious.\n" +
      "NEVER: rewrite history; push unless asked; invent changes not in the diff.\n" +
      "Style: commit/PR text in NORMAL prose (terse-style exemption).\n" +
      "Output: the commit/PR text, ready to use.\n" +
      "Fail: padded messages; committing unrelated work.",
    effort: "low",
    fallback: [
      { provider: "kimi-coding", model: "kimi-for-coding" },
      { provider: "minimax", model: "MiniMax-M3" },
      { provider: "xai", model: "grok-4.5", effort: "low" },
      { provider: "anthropic", model: "claude-haiku-4-5" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash", effort: "high" },
    ],
  },
};

describe("subagents .md parity", () => {
  it("resolves each of the 14 roles identical to the pre-migration TS def", () => {
    createHarness();
    const defs = rosterAgentDefs();
    for (const id of ROLE_IDS) {
      expect(defs.get(id)).toEqual(PARITY[id]);
    }
  });
});

describe("subagents override chain (rewired to rosterDir())", () => {
  it("loads a project override only after the project is trusted", () => {
    const h = createHarness();
    // Baseline: the built-in repo reviewer role.
    expect(loadAllDefs(h.cwd).get("reviewer")?.description).toContain("Cross-vendor review gate");

    // User-global override (rosterDir()) shadows the repo role.
    mkdirSync(rosterDir(), { recursive: true });
    writeFileSync(
      join(rosterDir(), "reviewer.md"),
      "---\nname: reviewer\ndescription: USER reviewer\n---\nuser prompt",
    );
    expect(loadAllDefs(h.cwd).get("reviewer")?.description).toBe("USER reviewer");

    // Project override shadows the rosterDir() one.
    mkdirSync(join(h.cwd, ".sypi"), { recursive: true });
    const projectDir = projectAgentsDir(h.cwd, true);
    if (projectDir === undefined) throw new Error("expected project override directory");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "reviewer.md"),
      "---\nname: reviewer\ndescription: PROJECT reviewer\n---\nproject prompt",
    );
    expect(loadAllDefs(h.cwd).get("reviewer")?.description).toBe("USER reviewer");
    expect(loadAllDefs(h.cwd, true).get("reviewer")?.description).toBe("PROJECT reviewer");
  });

  it("no longer loads from the retired Pi-native userAgentsDir()", () => {
    const h = createHarness();
    mkdirSync(userAgentsDir(), { recursive: true });
    writeFileSync(
      join(userAgentsDir(), "reviewer.md"),
      "---\nname: reviewer\ndescription: OLD PI-NATIVE reviewer\n---\nold prompt",
    );
    expect(loadAllDefs(h.cwd).get("reviewer")?.description).toContain("Cross-vendor review gate");
  });
});

describe("subagents built-in agents dir", () => {
  it("resolves the built-in roster from the coding-agent package, never the user agents dir", () => {
    createHarness(); // temp PI_CODING_AGENT_DIR so userAgentsDir/rosterDir are deterministic
    // The 14 built-in roles ship in the coding-agent package, so
    // the source of truth travels with the package whether run from the repo or
    // installed. It must never resolve to a user override dir.
    expect(repoAgentsDir()).toContain(join("core", "agents"));
    expect(existsSync(join(repoAgentsDir(), "reviewer.md"))).toBe(true);
    expect(repoAgentsDir()).not.toBe(userAgentsDir());
    expect(repoAgentsDir()).not.toBe(rosterDir());
  });
});

describe("subagents roster seeding (flagship user-editable roster)", () => {
  it("seeds all 14 bundled defs into rosterDir() on first run, byte-identical to the repo agents/*.md", () => {
    createHarness();
    expect(existsSync(rosterDir())).toBe(false);
    const notices = seedRoster();
    expect(notices).toEqual([]);
    for (const id of ROLE_IDS) {
      const seeded = readFileSync(join(rosterDir(), `${id}.md`), "utf8");
      const bundled = readFileSync(join(repoAgentsDir(), `${id}.md`), "utf8");
      expect(seeded).toBe(bundled);
    }
  });

  it("never overwrites a pre-edited roster file on a second run", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const sentinel = "---\nname: reviewer\ndescription: MY reviewer\n---\nmy own prompt";
    writeFileSync(path, sentinel);
    seedRoster();
    expect(readFileSync(path, "utf8")).toBe(sentinel);
  });

  it("keeps an unreadable roster entry rather than crashing or replacing it", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    rmSync(path);
    mkdirSync(path);

    expect(() => seedRoster()).not.toThrow();
    expect(lstatSync(path).isDirectory()).toBe(true);
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
  });

  it("keeps a broken roster symlink without creating its target", () => {
    createHarness();
    mkdirSync(rosterDir(), { recursive: true });
    const target = join(sypiHome(), "outside-roster.md");
    const path = join(rosterDir(), "reviewer.md");
    symlinkSync(target, path);

    seedRoster();

    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(false);
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
  });

  it("fails closed when rosterDir() itself is a symlink", () => {
    createHarness();
    const parent = join(sypiHome(), "subagents");
    const outside = join(sypiHome(), "outside-roster");
    mkdirSync(parent);
    mkdirSync(outside);
    symlinkSync(outside, join(parent, "roster"));

    const notices = seedRoster();

    expect(notices).toContain("subagents: roster path is not a private directory — skipped seed");
    expect(existsSync(join(outside, "reviewer.md"))).toBe(false);
    expect(existsSync(join(outside, ".seed-hashes.json"))).toBe(false);
  });

  it("fails closed when the roster parent is substituted after the seed lock", () => {
    createHarness();
    const parent = join(sypiHome(), "subagents");
    const outside = join(sypiHome(), "outside-subagents");
    const moved = join(sypiHome(), "moved-subagents");
    mkdirSync(parent);
    mkdirSync(outside);

    const notices = seedRoster({
      beforeRosterSeed: () => {
        renameSync(parent, moved);
        symlinkSync(outside, parent);
      },
    });

    expect(notices).toContain("subagents: roster path changed during seed — skipped seed");
    expect(lstatSync(parent).isSymbolicLink()).toBe(true);
    expect(existsSync(join(outside, "roster"))).toBe(false);
    expect(existsSync(join(outside, ".roster-seed.lock"))).toBe(false);
  });

  it("is idempotent across two session_start emissions — no change, no error", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await flushDeferred();
    const path = join(rosterDir(), "reviewer.md");
    const before = readFileSync(path, "utf8");
    await expect(
      h.emit("session_start", { type: "session_start", reason: "reload" }),
    ).resolves.not.toThrow();
    await flushDeferred();
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("a rosterDir() def overrides its bundled counterpart", () => {
    const h = createHarness();
    seedRoster();
    writeFileSync(
      join(rosterDir(), "reviewer.md"),
      "---\nname: reviewer\ndescription: ROSTER reviewer\n---\nroster prompt",
    );
    expect(loadAllDefs(h.cwd).get("reviewer")?.description).toBe("ROSTER reviewer");
  });

  it("a project-scope def wins over the rosterDir() one", () => {
    const h = createHarness();
    seedRoster();
    writeFileSync(
      join(rosterDir(), "reviewer.md"),
      "---\nname: reviewer\ndescription: ROSTER reviewer\n---\nroster prompt",
    );
    mkdirSync(join(h.cwd, ".sypi"), { recursive: true });
    const projectDir = projectAgentsDir(h.cwd, true);
    if (projectDir === undefined) throw new Error("expected project override directory");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "reviewer.md"),
      "---\nname: reviewer\ndescription: PROJECT reviewer\n---\nproject prompt",
    );
    expect(loadAllDefs(h.cwd, true).get("reviewer")?.description).toBe("PROJECT reviewer");
  });

  it("skips a malformed rosterDir() file as a diagnostic; load still succeeds", () => {
    createHarness();
    seedRoster();
    writeFileSync(join(rosterDir(), "x.md"), "---\nname: [unterminated\n---\nprompt");
    const { defs, diagnostics } = loadAgentDefsFromDirs([rosterDir()]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.file).toContain("x.md");
    expect(defs.get("reviewer")).toBeDefined();
  });

  it("dropping a new rosterDir() file adds a role; deleting a seeded one re-seeds it on the next run", () => {
    const h = createHarness();
    seedRoster();
    writeFileSync(
      join(rosterDir(), "newrole.md"),
      "---\nname: newrole\ndescription: a fresh role\n---\nnew prompt",
    );
    expect(loadAllDefs(h.cwd).get("newrole")?.description).toBe("a fresh role");

    rmSync(join(rosterDir(), "reviewer.md"));
    seedRoster();
    expect(existsSync(join(rosterDir(), "reviewer.md"))).toBe(true);
  });

  it("leaves subagents.json / preset config untouched (zero new tools registered)", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    expect([...h.tools.keys()]).toEqual(["agent"]);
  });
});

// ── seed-hash sidecar keeps unedited roster files in sync ─────────────

/** The general.md bundled previously — its hash is a registered prior version. */
const OLD_GENERAL_BODY = `---
name: general
description: "Talk through a decision or tradeoff out loud without changing code"
tools: read
model: anthropic/claude-sonnet-5
fallback:
  - openai-codex/gpt-5.6-terra
---

Role: discussion partner — think out loud, weigh tradeoffs. Use when user wants to reason through a decision, not ship code. Not for edits (→ execution/quick).
MUST: push back when plan weak; read files only when answer depends on them.
NEVER: change code; survey options you won't recommend.
Output: recommendation first, then the one or two reasons that matter.
Fail: fence-sitting — pick one; researching past the question.
`;

const seedHash = (text: string): string => createHash("sha256").update(text).digest("hex");
const sidecarPath = (): string => join(rosterDir(), ".seed-hashes.json");
const readSidecar = (): Record<string, string> =>
  JSON.parse(readFileSync(sidecarPath(), "utf8")) as Record<string, string>;
const writeSidecar = (map: Record<string, string>): void =>
  writeFileSync(sidecarPath(), JSON.stringify(map, null, 2));
const bundledDef = (id: string): string => readFileSync(join(repoAgentsDir(), `${id}.md`), "utf8");

describe("subagents seed reconcile", () => {
  it("records the bundled seed hash for every role on first seed", () => {
    createHarness();
    seedRoster();
    const sidecar = readSidecar();
    for (const id of ROLE_IDS) {
      expect(sidecar[`${id}.md`]).toBe(seedHash(bundledDef(id)));
    }
  });

  it("reconciles an unedited roster file to the new bundle when the bundle changed", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    // Simulate a file seeded from an OLDER bundle: content X, recorded = seedHash(X).
    const old = "---\nname: reviewer\ndescription: old bundled reviewer\n---\nold body";
    writeFileSync(path, old);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);
    // The user never touched it (file == recorded) and the bundle moved on → adopt.
    seedRoster();
    expect(readFileSync(path, "utf8")).toBe(bundledDef("reviewer"));
    expect(readSidecar()["reviewer.md"]).toBe(seedHash(bundledDef("reviewer")));
  });

  it("preserves a user-edited file even when the bundle has also changed", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const edit = "---\nname: reviewer\ndescription: MY reviewer\n---\nmy own body";
    writeFileSync(path, edit);
    // Recorded hash differs from BOTH the file (edited) and the current bundle.
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash("some older bundled reviewer");
    writeSidecar(sidecar);
    seedRoster();
    expect(readFileSync(path, "utf8")).toBe(edit); // untouched — a user edit wins
  });

  it("missing sidecar: a file matching the current bundle is anchored, not rewritten", () => {
    createHarness();
    seedRoster();
    unlinkSync(sidecarPath()); // pre-existing install predating the sidecar
    const path = join(rosterDir(), "reviewer.md"); // still == current bundle
    const before = readFileSync(path, "utf8");
    seedRoster();
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(readSidecar()["reviewer.md"]).toBe(seedHash(bundledDef("reviewer")));
  });

  it("missing sidecar: a file matching a KNOWN prior bundle is adopted on the first run (general)", () => {
    createHarness();
    seedRoster();
    unlinkSync(sidecarPath());
    // The old bundled general.md — its hash is registered as a prior version.
    expect(seedHash(OLD_GENERAL_BODY)).toBe(PRIOR_ROSTER_FILE_HASHES["general"]?.[0]);
    const path = join(rosterDir(), "general.md");
    writeFileSync(path, OLD_GENERAL_BODY);
    seedRoster();
    // Recognised as an unedited old version → adopts the new bundled general.md.
    expect(readFileSync(path, "utf8")).toBe(bundledDef("general"));
    expect(readSidecar()["general.md"]).toBe(seedHash(bundledDef("general")));
  });

  it("missing sidecar: unknown content is marked SEED_EDITED and never clobbered across runs", () => {
    createHarness();
    seedRoster();
    unlinkSync(sidecarPath());
    const path = join(rosterDir(), "reviewer.md");
    const unknown = "---\nname: reviewer\ndescription: mystery\n---\nmystery body";
    writeFileSync(path, unknown);
    // Establishing run: cannot tell an edit from an unknown old version → treat
    // it as hand-edited, record the SEED_EDITED sentinel, keep the file as-is.
    seedRoster();
    expect(readFileSync(path, "utf8")).toBe(unknown);
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
    // Two MORE runs (a future bundle change would previously have clobbered it):
    // the sentinel anchors the file forever — never overwritten.
    seedRoster();
    seedRoster();
    expect(readFileSync(path, "utf8")).toBe(unknown);
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
  });

  it("deleting a SEED_EDITED file re-seeds it fresh and records the new bundled hash", () => {
    createHarness();
    seedRoster();
    unlinkSync(sidecarPath());
    const path = join(rosterDir(), "reviewer.md");
    writeFileSync(path, "---\nname: reviewer\ndescription: mystery\n---\nbody");
    seedRoster();
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
    // The escape hatch: delete the file, next run re-seeds the bundle fresh.
    unlinkSync(path);
    seedRoster();
    expect(readFileSync(path, "utf8")).toBe(bundledDef("reviewer"));
    expect(readSidecar()["reviewer.md"]).toBe(seedHash(bundledDef("reviewer")));
  });

  it("markRosterFileEdited anchors a file so seedRoster never adopts a bundle change", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    // Simulate a file the reconcile would otherwise adopt (file == recorded, a
    // later bundle differs) — but the editor has marked it hand-edited.
    const old = "---\nname: reviewer\ndescription: old bundled reviewer\n---\nold body";
    writeFileSync(path, old);
    markRosterFileEdited("reviewer.md");
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
    seedRoster();
    expect(readFileSync(path, "utf8")).toBe(old); // never clobbered
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
  });

  it("keeps a symlinked seed-hash sidecar and its external target byte-identical", () => {
    createHarness();
    seedRoster();
    const outside = join(sypiHome(), "outside-hashes.json");
    const sentinel = '{"outside":true}\n';
    writeFileSync(outside, sentinel);
    unlinkSync(sidecarPath());
    symlinkSync(outside, sidecarPath());
    unlinkSync(join(rosterDir(), "reviewer.md"));

    const notices = seedRoster();

    expect(readFileSync(outside, "utf8")).toBe(sentinel);
    expect(lstatSync(sidecarPath()).isSymbolicLink()).toBe(true);
    expect(notices).toContain(
      "subagents: kept linked or changed .seed-hashes.json — hashes not updated",
    );
  });

  it("keeps a hardlinked seed-hash sidecar and its external target byte-identical", () => {
    createHarness();
    seedRoster();
    const outside = join(sypiHome(), "outside-hashes.json");
    const sentinel = '{"outside":true}\n';
    writeFileSync(outside, sentinel);
    unlinkSync(sidecarPath());
    linkSync(outside, sidecarPath());
    unlinkSync(join(rosterDir(), "reviewer.md"));

    expect(() => seedRoster()).not.toThrow();
    expect(readFileSync(outside, "utf8")).toBe(sentinel);
    expect(lstatSync(sidecarPath()).nlink).toBe(2);
  });

  it("marks a hardlinked roster entry edited without changing its external inode", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const outside = join(sypiHome(), "outside-reviewer.md");
    const old = "---\nname: reviewer\ndescription: older seed\n---\nolder body";
    writeFileSync(outside, old);
    unlinkSync(path);
    linkSync(outside, path);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);

    seedRoster();

    expect(readFileSync(outside, "utf8")).toBe(old);
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
  });

  it("records a read-only current seed as bundled rather than edited", () => {
    if (process.platform === "win32") return;
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    unlinkSync(sidecarPath());
    chmodSync(path, 0o444);

    seedRoster();

    expect(readSidecar()["reviewer.md"]).toBe(seedHash(bundledDef("reviewer")));
  });

  it("keeps a read-only prior seed and its truthful recorded hash when update cannot open it", () => {
    if (process.platform === "win32") return;
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const old = "---\nname: reviewer\ndescription: older seed\n---\nolder body";
    writeFileSync(path, old);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);
    chmodSync(path, 0o444);

    const notices = seedRoster();

    expect(readFileSync(path, "utf8")).toBe(old);
    expect(readSidecar()["reviewer.md"]).toBe(seedHash(old));
    expect(notices).toContain("subagents: kept read-only reviewer.md — bundled update not applied");
  });

  it("fails closed for replacement when O_NOFOLLOW is unavailable", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const old = "---\nname: reviewer\ndescription: older seed\n---\nolder body";
    writeFileSync(path, old);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);
    const sidecarBefore = readFileSync(sidecarPath(), "utf8");

    seedRoster({ noFollow: null });

    expect(readFileSync(path, "utf8")).toBe(old);
    expect(readFileSync(sidecarPath(), "utf8")).toBe(sidecarBefore);
  });

  it("preserves a same-inode edit made after hashing but before update open", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const old = "---\nname: reviewer\ndescription: older seed\n---\nolder body";
    const edit = "---\nname: reviewer\ndescription: my edit\n---\nmy body";
    writeFileSync(path, old);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);

    seedRoster({ beforeRosterUpdate: (candidate) => writeFileSync(candidate, edit) });

    expect(readFileSync(path, "utf8")).toBe(edit);
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
  });

  it("preserves a symlink swapped in after hashing without touching its target", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const target = join(sypiHome(), "outside-reviewer.md");
    const old = "---\nname: reviewer\ndescription: older seed\n---\nolder body";
    const sentinel = "outside stays unchanged";
    writeFileSync(path, old);
    writeFileSync(target, sentinel);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);

    seedRoster({
      beforeRosterUpdate: (candidate) => {
        unlinkSync(candidate);
        symlinkSync(target, candidate);
      },
    });

    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe(sentinel);
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
  });

  it("ignores an untrusted numeric no-follow override", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const moved = join(sypiHome(), "moved-reviewer.md");
    const old = "---\nname: reviewer\ndescription: older seed\n---\nolder body";
    writeFileSync(path, old);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);
    seedRoster({
      noFollow: 0,
      beforeRosterUpdate: (candidate: string) => {
        renameSync(candidate, moved);
        symlinkSync(moved, candidate);
      },
    });

    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(moved, "utf8")).toBe(old);
    expect(readSidecar()["reviewer.md"]).toBe(SEED_EDITED);
  });

  it("does not steal an old lock from a live seed writer", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const old = "---\nname: reviewer\ndescription: older seed\n---\nolder body";
    writeFileSync(path, old);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);
    let contenderNotices: readonly string[] = [];
    const moduleUrl = new URL("./roster-legacy.ts", import.meta.url).href;

    seedRoster({
      beforeRosterUpdate: () => {
        const lock = join(sypiHome(), "subagents", ".roster-seed.lock");
        const oldTime = new Date(Date.now() - 60_000);
        utimesSync(lock, oldTime, oldTime);
        const source = `import { seedRoster } from ${JSON.stringify(moduleUrl)}; process.stdout.write(JSON.stringify(seedRoster({ lockWaitMs: 0 })));`;
        contenderNotices = JSON.parse(
          execFileSync(process.execPath, ["--import", "tsx", "--eval", source], {
            cwd: process.cwd(),
            encoding: "utf8",
            env: { SYPI_CODING_AGENT_DIR: sypiHome() },
          }),
        ) as readonly string[];
      },
    });

    expect(contenderNotices).toEqual(["subagents: roster seed lock unavailable — skipped seed"]);
  });

  it("does not remove a replacement lock during seed cleanup", () => {
    createHarness();
    seedRoster();
    const path = join(rosterDir(), "reviewer.md");
    const old = "---\nname: reviewer\ndescription: older seed\n---\nolder body";
    writeFileSync(path, old);
    const sidecar = readSidecar();
    sidecar["reviewer.md"] = seedHash(old);
    writeSidecar(sidecar);
    const lock = join(sypiHome(), "subagents", ".roster-seed.lock");
    const stamp = join(lock, "owner");
    let replaced = false;

    // External recovery removes this holder's lock and a second holder takes
    // its own. Inode numbers and timestamps cannot tell the replacement apart
    // (ext4 recycles both), so cleanup must go by the stamp inside the lock.
    seedRoster({
      beforeRosterUpdate: () => {
        if (replaced) return;
        replaced = true;
        rmSync(lock, { recursive: true });
        mkdirSync(lock);
        writeFileSync(stamp, "another-holder");
      },
    });

    expect(existsSync(lock)).toBe(true);
    expect(readFileSync(stamp, "utf8")).toBe("another-holder");
  });

  it("serializes concurrent seed-hash edits without losing either update", async () => {
    createHarness();
    seedRoster();
    const moduleUrl = new URL("./roster-legacy.ts", import.meta.url).href;
    const run = (fileName: string): Promise<void> =>
      new Promise((resolve, reject) => {
        const source = `import { markRosterFileEdited } from ${JSON.stringify(moduleUrl)}; markRosterFileEdited(${JSON.stringify(fileName)});`;
        const child = spawn(process.execPath, ["--import", "tsx", "--eval", source], {
          cwd: process.cwd(),
          env: { SYPI_CODING_AGENT_DIR: sypiHome() },
          stdio: ["ignore", "ignore", "pipe"],
        });
        let stderr = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", reject);
        child.on("exit", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`seed child exited ${String(code)}: ${stderr}`));
        });
      });

    await Promise.all([run("first.md"), run("second.md")]);

    expect(readSidecar()["first.md"]).toBe(SEED_EDITED);
    expect(readSidecar()["second.md"]).toBe(SEED_EDITED);
  });
});

describe("subagents malformed defs", () => {
  it("skips a malformed .md, records a diagnostic, and loads the rest", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-agents-bad-"));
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
    await flushDeferred();
    const note = h.notifications.at(-1);
    expect(note?.message).toContain("broken.md");
    expect(note?.level).toBe("warning");
  });

  it("runs deferred startup only for the latest live session and cancels it on shutdown", async () => {
    const h = createHarness();
    const diagnosed: string[] = [];
    const wiring: SubagentWiring = {
      ...testWiring(),
      diagnostics: (cwd) => {
        diagnosed.push(cwd);
        return [];
      },
    };
    registerSubagents(h.pi, wiring);
    const firstCwd = h.cwd;
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    const reloadedCwd = join(firstCwd, "reload");
    h.cwd = reloadedCwd;
    await h.emit("session_start", { type: "session_start", reason: "reload" });
    await flushDeferred();
    expect(diagnosed).toEqual([reloadedCwd]);
    expect(diagnosed).not.toContain(firstCwd);

    const shutdownCwd = join(firstCwd, "shutdown");
    h.cwd = shutdownCwd;
    await h.emit("session_start", { type: "session_start", reason: "reload" });
    await h.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
    await flushDeferred();
    expect(diagnosed).toEqual([reloadedCwd]);
  });
});

// ── roster doctor (loud tool/profile validation) ─────────────────────

const doctorDef = (tools: ToolsSpec): AgentDef => ({
  name: "g",
  description: "d",
  prompt: "p",
  tools,
});

describe("subagents roster doctor", () => {
  const known = new Set<string>([...BUILTIN_TOOL_NAMES, "agent", "web"]);
  const profiles = new Set<string>(["trusted", "focused"]);

  it("passes a clean flat list and a clean per-profile map", () => {
    expect(lintAgentDef("general.md", doctorDef(["read", "grep"]), known, profiles)).toEqual([]);
    expect(
      lintAgentDef(
        "general.md",
        doctorDef({ base: ["read", "web"], focused: ["read", "web", "agent"] }),
        known,
        profiles,
      ),
    ).toEqual([]);
    // A def with no tools: field is never flagged.
    expect(
      lintAgentDef("x.md", { name: "x", description: "", prompt: "p" }, known, profiles),
    ).toEqual([]);
  });

  it("keeps bundled first-run rosters quiet when optional tools are unavailable", () => {
    const { defs, diagnostics } = loadAgentDefsFromDirs([repoAgentsDir()]);
    const knownTools = rosterKnownTools(["agent"]);
    const knownProfiles = new Set<string>(["trusted", "focused"]);

    expect(diagnostics).toEqual([]);
    for (const [name, def] of defs) {
      expect(lintAgentDef(`${name}.md`, def, knownTools, knownProfiles, "trusted")).toEqual([]);
    }
  });

  it("flags an unknown tool in a flat list, naming the file + tool", () => {
    expect(lintAgentDef("quick.md", doctorDef(["read", "atlasian"]), known, profiles)).toEqual([
      'roster: quick.md — unknown tool "atlasian"',
    ]);
  });

  it("flags an unknown tool only in the ACTIVE profile's resolved list", () => {
    const def = doctorDef({ base: ["read"], focused: ["read", "atlasian"] });
    // Active = focused → the focused list is what this session resolves → flagged.
    expect(lintAgentDef("general.md", def, known, profiles, "focused")).toEqual([
      'roster: general.md — unknown tool "atlasian" (focused)',
    ]);
    // Active = trusted → focused's tools may only exist under focused's extension
    // gate (the live false positive: atlassian flagged on a trusted session).
    expect(lintAgentDef("general.md", def, known, profiles, "trusted")).toEqual([]);
    // Active profile with no key of its own resolves to base → base checked.
    expect(
      lintAgentDef(
        "general.md",
        doctorDef({ base: ["read", "atlasian"], focused: ["read"] }),
        known,
        profiles,
        "trusted",
      ),
    ).toEqual(['roster: general.md — unknown tool "atlasian" (base)']);
  });

  it("flags an unknown profile key (base is always allowed)", () => {
    expect(
      lintAgentDef("general.md", doctorDef({ base: ["read"], staging: ["read"] }), known, profiles),
    ).toEqual(['roster: general.md — unknown profile "staging"']);
  });

  it("skips the tool check when the live registry is unreadable, still checks profiles", () => {
    // knownTools undefined = registry unavailable → never false-positive a tool…
    expect(lintAgentDef("g.md", doctorDef(["atlasian"]), undefined, profiles)).toEqual([]);
    // …but an unknown profile key is a static fact, still flagged.
    expect(lintAgentDef("g.md", doctorDef({ staging: ["read"] }), undefined, profiles)).toEqual([
      'roster: g.md — unknown profile "staging"',
    ]);
  });

  it("notifies each violation as a session-start warning, never stripping the def", async () => {
    const h = createHarness();
    writeProfile({ name: "work" }); // so the `work:` key is a known profile
    setActiveProfile("work"); // the active profile's list is what gets checked
    const bad = parseAgentDef(
      "---\nname: general\ndescription: d\ntools:\n  base: read, grep\n  work: read, atlasian\n---\nb",
      "general",
    );
    const wiring: SubagentWiring = { ...testWiring(), loadDefs: () => new Map([["general", bad]]) };
    registerSubagents(h.pi, wiring);
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await flushDeferred();
    expect(
      h.notifications.some(
        (n) =>
          n.message === 'roster: general.md — unknown tool "atlasian" (work)' &&
          n.level === "warning",
      ),
    ).toBe(true);
    // The def is untouched — the doctor only tells, never mutates the tools.
    expect(bad.tools).toEqual({ base: ["read", "grep"], work: ["read", "atlasian"] });
  });

  it("stays quiet about another profile's tools at session start (the live false positive)", async () => {
    const h = createHarness();
    writeProfile({ name: "work" });
    // Active profile: personal (default). general's work list names a tool that
    // only registers under the work profile's extension gate — NOT a violation.
    const def = parseAgentDef(
      "---\nname: general\ndescription: d\ntools:\n  base: read, grep\n  work: read, atlassian\n---\nb",
      "general",
    );
    const wiring: SubagentWiring = { ...testWiring(), loadDefs: () => new Map([["general", def]]) };
    registerSubagents(h.pi, wiring);
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await flushDeferred();
    expect(h.notifications.some((n) => n.message.includes("unknown tool"))).toBe(false);
  });

  it("flags an unknown profile key at session start when no such profile file exists", async () => {
    const h = createHarness();
    const bad = parseAgentDef(
      "---\nname: general\ndescription: d\ntools:\n  base: read\n  staging: read\n---\nb",
      "general",
    );
    const wiring: SubagentWiring = { ...testWiring(), loadDefs: () => new Map([["general", bad]]) };
    registerSubagents(h.pi, wiring);
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await flushDeferred();
    expect(
      h.notifications.some((n) => n.message === 'roster: general.md — unknown profile "staging"'),
    ).toBe(true);
  });

  it("accepts an enabled optional roster tool from the live catalog", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", extensions: { enabled: ["sypi-web"] } });
    h.tools.set("web", {
      name: "web",
      description: "",
      parameters: {},
      execute: async () => ({ content: [] }),
    });
    const def = doctorDef(["read", "web"]);
    registerSubagents(h.pi, { ...testWiring(), loadDefs: () => new Map([["general", def]]) });
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await flushDeferred();
    expect(h.notifications.some((notice) => notice.message.includes("unknown tool"))).toBe(false);
  });

  it("accepts a disabled optional roster tool without mistaking its gate for a typo", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", extensions: { disabled: ["sypi-web"] } });
    const def = doctorDef(["read", "web"]);
    registerSubagents(h.pi, { ...testWiring(), loadDefs: () => new Map([["general", def]]) });
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await flushDeferred();
    expect(h.notifications.some((notice) => notice.message.includes("unknown tool"))).toBe(false);
  });

  it("accepts an unavailable optional roster tool but still warns for a real miss", async () => {
    const h = createHarness();
    const def = doctorDef(["swagger", "swagger_typo"]);
    registerSubagents(h.pi, { ...testWiring(), loadDefs: () => new Map([["general", def]]) });
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await flushDeferred();
    expect(h.notifications).toContainEqual({
      message: 'roster: general.md — unknown tool "swagger_typo"',
      level: "warning",
    });
  });

  it("groups a repeated unknown tool by role", () => {
    expect(
      groupRosterToolWarnings([
        'roster: general.md — unknown tool "atlasian" (work)',
        'roster: reviewer.md — unknown tool "atlasian" (work)',
      ]),
    ).toEqual(['roster: unknown tool "atlasian" (work) — roles: general, reviewer']);
  });
});

// ── /roster UI editor ───────────────────────────────────────────────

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

describe("subagents roster editor (folded into /agents e)", () => {
  it("renders the roster table text (non-interactive /agents fallback)", () => {
    createHarness();
    const text = rosterTableText("personal");
    expect(text).toContain("preset personal");
    expect(text).toContain("execution: xai/grok-4.5@high");
  });

  it("edits a role's model, offering only authed providers", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    writeAuth(h, { anthropic: { type: "api_key", key: "sk" } });
    const ctx = withRegistry(h, [
      { provider: "anthropic", id: "claude-sonnet-5", name: "Sonnet" },
      { provider: "xai", id: "grok-4.5", name: "Grok" },
    ]);
    h.queueCustom("execution — openai-codex/gpt-5.6-terra@high");
    h.queueCustom("change model");
    h.queueCustom("anthropic/claude-sonnet-5"); // xai/grok must not be offered
    await editRoster(ctx);
    const prefs = readPrefs("trusted");
    expect(prefs.presets["personal"]?.roles.execution.model).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5",
      effort: "high", // per-agent effort survives the model change
    });
  });

  it("edits a role's effort using the level set", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    h.queueCustom("planner — anthropic/claude-opus-4-8@high");
    h.queueCustom("change effort (xhigh)");
    h.queueCustom("max");
    await editRoster(withRegistry(h, []));
    expect(readPrefs("trusted").presets["personal"]?.roles.planner.model.effort).toBe("max");
  });

  it("adds and offers custom models per agent (authed only)", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    writeAuth(h, { openrouter: { type: "api_key", key: "sk" } });
    h.queueCustom("quick — openai-codex/gpt-5.6-luna@low");
    h.queueCustom("add custom model");
    h.queueCustom("openrouter/qwen/qwen-4-coder"); // centered runForm input
    await editRoster(withRegistry(h, []));
    const config = readPrefs("trusted").presets["personal"]?.roles.quick;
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
    updatePrefs("trusted", (prefs) => {
      prefs.presets["personal"]?.roles.quick.customModels.push("xai/grok-4.5");
      return prefs;
    });
    h.queueCustom("quick — openai-codex/gpt-5.6-luna@low");
    h.queueCustom("remove custom model");
    h.queueCustom("xai/grok-4.5");
    await editRoster(withRegistry(h, []));
    expect(readPrefs("trusted").presets["personal"]?.roles.quick.customModels).toEqual([]);
  });

  it("switches presets", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    h.queueCustom("preset: personal (switch)");
    h.queueCustom("work");
    await editRoster(withRegistry(h, []));
    expect(readPrefs("trusted").preset).toBe("work");
  });

  it("parses model keys with nested openrouter ids", () => {
    expect(parseModelKey("openrouter/deepseek/deepseek-v4-pro")).toEqual({
      provider: "openrouter",
      model: "deepseek/deepseek-v4-pro",
    });
    expect(parseModelKey("nope")).toBeUndefined();
  });
});

function writeSubagents(name: string, subagents: Record<string, unknown>): void {
  writeProfile({ name, subagents } as unknown as Parameters<typeof writeProfile>[0]);
}
function subagentsBlock(name: string): Record<string, unknown> | undefined {
  const raw = (readProfile(name) as unknown as Record<string, unknown> | undefined)?.["subagents"];
  return raw as Record<string, unknown> | undefined;
}

describe("subagents profile.subagents per-role overrides", () => {
  it("honors a profile.subagents model+effort override over the .md base", () => {
    const h = createHarness();
    writeAuth(h, { anthropic: { type: "api_key", key: "sk" } });
    writeSubagents("personal", {
      quick: { model: "anthropic/claude-sonnet-5", effort: "high" },
    });
    // base quick is openai-codex/gpt-5.6-luna@low — the profile override wins.
    expect(readPrefs("personal").presets["personal"]?.roles.quick.model).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5",
      effort: "high",
    });
  });

  it("an effort-only override keeps the role's base model", () => {
    createHarness();
    const base = seedPersonalPreset().roles.planner.model;
    writeSubagents("personal", { planner: { effort: "xhigh" } });
    // Only the effort changes; the .md base model (provider/model) is preserved.
    expect(readPrefs("personal").presets["personal"]?.roles.planner.model).toEqual({
      ...base,
      effort: "xhigh",
    });
  });

  it("warns and falls back when an override names an unknown role", () => {
    createHarness();
    resetExtConfigWarnings();
    writeSubagents("personal", { ghost: { model: "anthropic/claude-sonnet-5" } });
    const warnings: string[] = [];
    const overrides = resolveRoleOverrides("personal", {
      auth: { anthropic: { type: "api_key", key: "sk" } },
      now: NOW,
      onBadKey: (message) => warnings.push(message),
    });
    expect(warnings.some((w) => w.includes("ghost") && w.includes("unknown role"))).toBe(true);
    expect(overrides.size).toBe(0);
    // .md base is untouched — the roster still resolves to the seeded base.
    expect(readPrefs("personal").presets["personal"]?.roles.planner.model).toEqual(
      seedPersonalPreset().roles.planner.model,
    );
  });

  it("warns and falls back when an override names an unavailable/deauthed model", () => {
    const h = createHarness();
    resetExtConfigWarnings();
    writeAuth(h, {}); // xai NOT authed
    writeSubagents("personal", { quick: { model: "xai/grok-4.5" } });
    const warnings: string[] = [];
    const overrides = resolveRoleOverrides("personal", {
      auth: {},
      now: NOW,
      onBadKey: (message) => warnings.push(message),
    });
    expect(warnings.some((w) => w.includes("quick") && w.includes("unavailable model"))).toBe(true);
    expect(overrides.has("quick")).toBe(false);
    // The role falls back to its .md default (openai-codex/gpt-5.6-luna@low).
    expect(readPrefs("personal").presets["personal"]?.roles.quick.model).toEqual({
      provider: "openai-codex",
      model: "gpt-5.6-luna",
      effort: "low",
    });
  });

  it("warns and falls back on a structurally bad override value", () => {
    createHarness();
    resetExtConfigWarnings();
    writeSubagents("personal", { quick: { effort: "turbo" } }); // not a level
    const warnings: string[] = [];
    resolveRoleOverrides("personal", {
      auth: {},
      now: NOW,
      onBadKey: (message) => warnings.push(message),
    });
    expect(warnings.some((w) => w.includes("subagents.quick"))).toBe(true);
    expect(readPrefs("personal").presets["personal"]?.roles.quick.model.effort).toBe("low");
  });

  it("the roster .md files stay the source of truth when no override is set", () => {
    createHarness();
    // no profile.subagents block → the overlay is a no-op, .md base shown.
    expect(readPrefs("personal").presets["personal"]?.roles.quick.model).toEqual({
      provider: "openai-codex",
      model: "gpt-5.6-luna",
      effort: "low",
    });
    expect(rosterTableText("personal")).toContain("quick: openai-codex/gpt-5.6-luna@low");
  });

  it("the /agents editor persists a model change to profile.subagents (not the store)", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    writeAuth(h, { anthropic: { type: "api_key", key: "sk" } });
    const ctx = withRegistry(h, [{ provider: "anthropic", id: "claude-sonnet-5", name: "Sonnet" }]);
    h.queueCustom("quick — openai-codex/gpt-5.6-luna@low");
    h.queueCustom("change model");
    h.queueCustom("anthropic/claude-sonnet-5");
    await editRoster(ctx);
    // Persisted into the PROFILE block, not the subagents.json store.
    expect(subagentsBlock("trusted")?.["quick"]).toEqual({ model: "anthropic/claude-sonnet-5" });
    // Resolves profile-first, keeping the base effort (low).
    expect(readPrefs("trusted").presets["personal"]?.roles.quick.model).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5",
      effort: "low",
    });
  });

  it("the /agents editor persists an effort change to profile.subagents", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    h.queueCustom("quick — openai-codex/gpt-5.6-luna@low");
    h.queueCustom("change effort (low)");
    h.queueCustom("xhigh");
    await editRoster(withRegistry(h, []));
    expect(subagentsBlock("trusted")?.["quick"]).toEqual({ effort: "xhigh" });
    expect(readPrefs("trusted").presets["personal"]?.roles.quick.model).toEqual({
      provider: "openai-codex",
      model: "gpt-5.6-luna",
      effort: "xhigh",
    });
  });

  it("setRoleOverride clears an entry and drops an emptied block", () => {
    createHarness();
    setRoleOverride("personal", "quick", () => ({ effort: "high" }));
    expect(subagentsBlock("personal")?.["quick"]).toEqual({ effort: "high" });
    setRoleOverride("personal", "quick", () => ({}));
    // The role entry is gone and the emptied block is dropped from the profile.
    expect(subagentsBlock("personal")).toBeUndefined();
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
    // v4 chain + effort-decay: sonnet sits 4 positions down, floors at low.
    expect(captured[0]?.effort).toBe("low");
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

/** Launch a real child via a capture script; return the child's $SYPI_SUBAGENT value. */
async function captureChildEnv(def: AgentDef): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "sypi-subagent-env-"));
  const out = join(dir, "env.txt");
  const script = join(dir, "capture.sh");
  writeFileSync(script, `#!/bin/sh\nprintf '%s' "$SYPI_SUBAGENT" > "${out}"\ncat > /dev/null\n`, {
    mode: 0o755,
  });
  const previous = process.env["SYPI_SUBAGENT_CMD"];
  process.env["SYPI_SUBAGENT_CMD"] = script;
  try {
    const handle = launchChild(
      {
        id: "a",
        name: def.name,
        task: "t",
        worktree: dir,
        status: "running",
        summary: "s",
        startedAt: 0,
      },
      def,
    );
    await handle.wait;
    return readFileSync(out, "utf8");
  } finally {
    if (previous === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
    else process.env["SYPI_SUBAGENT_CMD"] = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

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
      // No `tools:` never inherits the full toolset — read-only default.
    ).toEqual([
      "--model",
      "anthropic/claude-sonnet-5",
      "--thinking",
      "high",
      "--tools",
      "read,grep,find,ls",
    ]);
    expect(childArgs({ name: "x", description: "", prompt: "p" })).toEqual([
      "--tools",
      "read,grep,find,ls",
    ]);
  });

  it("always emits the --tools allowlist; tool-less defs get the read-only default", () => {
    // A restricted def yields a real `--tools name,name` allowlist on the child.
    expect(
      childArgs({ name: "x", description: "", prompt: "p", tools: ["read", "grep", "find"] }),
    ).toEqual(["--tools", "read,grep,find"]);
    // Combined with model/effort, tools trail the resolution flags.
    expect(
      childArgs({
        name: "x",
        description: "",
        prompt: "p",
        model: "anthropic/claude-sonnet-5",
        effort: "high",
        tools: ["read", "edit"],
      }),
    ).toEqual([
      "--model",
      "anthropic/claude-sonnet-5",
      "--thinking",
      "high",
      "--tools",
      "read,edit",
    ]);
    // Allowlist-only: no `tools:` (or an empty list) falls back to the default
    // read-only set — never Pi's full toolset, never a denylist flag.
    expect(childArgs({ name: "x", description: "", prompt: "p" })).toEqual([
      "--tools",
      "read,grep,find,ls",
    ]);
    expect(childArgs({ name: "x", description: "", prompt: "p", tools: [] })).toEqual([
      "--tools",
      "read,grep,find,ls",
    ]);
  });

  it("agent survives the allowlist only under delegate:true", () => {
    // Delegate with agent in tools: the allowlist carries it through.
    expect(
      childArgs({
        name: "x",
        description: "",
        prompt: "p",
        delegate: true,
        tools: ["read", "agent"],
      }),
    ).toEqual(["--tools", "read,agent"]);
    // Delegate WITHOUT tools: default read-only set — delegate permits, tools grant.
    expect(childArgs({ name: "x", description: "", prompt: "p", delegate: true })).toEqual([
      "--tools",
      "read,grep,find,ls",
    ]);
    // Non-delegate: agent is stripped from the allowlist even when named.
    expect(
      childArgs({ name: "x", description: "", prompt: "p", tools: ["agent", "read"] }),
    ).toEqual(["--tools", "read"]);
    // Stripping the only entry falls back to the default set, not an empty list.
    expect(childArgs({ name: "x", description: "", prompt: "p", tools: ["agent"] })).toEqual([
      "--tools",
      "read,grep,find,ls",
    ]);
    // Never a denylist: no def shape produces --exclude-tools.
    expect(childArgs({ name: "x", description: "", prompt: "p" })).not.toContain("--exclude-tools");
  });

  it("inherits the profile's style switches, each dropped independently", () => {
    createHarness();
    const def: AgentDef = { name: "x", description: "", prompt: "do work" };

    writeProfile({ name: "personal" });
    expect(buildChildPrompt(def)).toContain(TERSE_OUTPUT_RULE);
    expect(buildChildPrompt(def)).toContain(MINIMAL_SOLUTION_RULE);

    writeProfile({ name: "quiet", style: { terseOutput: false } });
    const terseOff = buildChildPrompt(def, "quiet");
    expect(terseOff).not.toContain(TERSE_OUTPUT_RULE);
    expect(terseOff).toContain(MINIMAL_SOLUTION_RULE);

    writeProfile({ name: "roomy", style: { minimalSolution: false } });
    const minimalOff = buildChildPrompt(def, "roomy");
    expect(minimalOff).toContain(TERSE_OUTPUT_RULE);
    expect(minimalOff).not.toContain(MINIMAL_SOLUTION_RULE);

    writeProfile({ name: "plain", style: { terseOutput: false, minimalSolution: false } });
    const bothOff = buildChildPrompt(def, "plain");
    expect(bothOff.startsWith("do work")).toBe(true); // no blank block left behind
  });

  it("uses the parent's resolved profile for child style", () => {
    const def: AgentDef = { name: "x", description: "", prompt: "do work" };
    writeProfile({ name: "personal" });
    const prompt = buildChildPrompt(def, "personal", undefined, {
      name: "personal",
      body: {},
      style: { terseOutput: false, minimalSolution: false },
    });
    expect(prompt).not.toContain(TERSE_OUTPUT_RULE);
    expect(prompt).not.toContain(MINIMAL_SOLUTION_RULE);
  });

  it("injects the spawns name-allowlist into the child prompt only when present", () => {
    const base = buildChildPrompt({ name: "x", description: "", prompt: "do work" });
    expect(base).toContain("do work");
    expect(base).not.toContain("DELEGATION");
    const delegating = buildChildPrompt({
      name: "boss",
      description: "",
      prompt: "lead",
      spawns: ["planner", "reviewer"],
    });
    expect(delegating).toContain("DELEGATION");
    expect(delegating).toContain("planner\nreviewer");
    expect(delegating).toContain("Do not spawn any other agent");
  });

  it("the DELEGATION block carries a name — description catalog row per spawn", () => {
    const defs = new Map<string, AgentDef>([
      ["planner", { name: "planner", description: "plans multi-step\nwork", prompt: "p" }],
      ["reviewer", { name: "reviewer", description: "reviews diffs", prompt: "p" }],
    ]);
    const prompt = buildChildPrompt(
      { name: "boss", description: "", prompt: "lead", spawns: ["planner", "reviewer", "ghost"] },
      undefined,
      defs,
    );
    // Descriptions are flattened to a single line; unknown names stay bare.
    expect(prompt).toContain("planner — plans multi-step work");
    expect(prompt).toContain("reviewer — reviews diffs");
    expect(prompt).toContain("\nghost\n");
    expect(catalogLine("quick", undefined)).toBe("quick");
  });

  // Spawns a real OS child; generous ceiling absorbs worst-case scheduler
  // starvation under the full parallel suite (the work itself is sub-second).
  it("launches the child carrying the resolved model argv", { timeout: 60000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-subagent-child-"));
    const out = join(dir, "argv.txt");
    const script = join(dir, "capture.sh");
    writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$@" > "${out}"\ncat > /dev/null\n`, {
      mode: 0o755,
    });
    const previous = process.env["SYPI_SUBAGENT_CMD"];
    process.env["SYPI_SUBAGENT_CMD"] = script;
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
        // allowlist-only — a tool-less def gets the read-only default
        // (which never includes agent, so the gate holds).
        "--tools",
        "read,grep,find,ls",
      ]);
    } finally {
      if (previous === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
      else process.env["SYPI_SUBAGENT_CMD"] = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails naming sypi without executing a pi-only PATH fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-subagent-pi-only-"));
    const marker = join(dir, "pi-executed");
    const pi = join(dir, "pi");
    writeFileSync(
      pi,
      `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(marker)}, "1");\n`,
    );
    chmodSync(pi, 0o755);
    const previousPath = process.env["PATH"];
    const previousCommand = process.env["SYPI_SUBAGENT_CMD"];
    process.env["PATH"] = dir;
    delete process.env["SYPI_SUBAGENT_CMD"];
    try {
      const outcome = await launchChild(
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
      ).wait;
      expect(outcome.ok).toBe(false);
      expect(outcome.result).toContain("sypi");
      expect(existsSync(marker)).toBe(false);
    } finally {
      if (previousPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = previousPath;
      if (previousCommand === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
      else process.env["SYPI_SUBAGENT_CMD"] = previousCommand;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The env-stamping contract is asserted purely via `childEnv` (no real OS
  // child): the marker is unconditional, model/effort conditional. This replaces
  // a real-spawn test that timed out under full-suite parallel load.
  it("stamps SYPI_SUBAGENT=1 in the child env unconditionally", () => {
    const bare = childEnv({}, { name: "bare", description: "", prompt: "p" }, "/reply");
    expect(bare["SYPI_SUBAGENT"]).toBe("1");
    expect(bare["SYPI_SUBAGENT_CHANNEL"]).toBe("1");
    expect(bare["SYPI_SUBAGENT_REPLY_DIR"]).toBe("/reply");
    // Bare def carries no model/effort markers.
    expect(bare["SYPI_AGENT_MODEL"]).toBeUndefined();
    expect(bare["SYPI_AGENT_EFFORT"]).toBeUndefined();

    const full = childEnv(
      { PATH: "/usr/bin" },
      {
        name: "full",
        description: "",
        prompt: "p",
        model: "openai-codex/gpt-5.6-sol",
        effort: "high",
      },
      "/reply",
    );
    expect(full["SYPI_SUBAGENT"]).toBe("1");
    expect(full["SYPI_AGENT_MODEL"]).toBe("openai-codex/gpt-5.6-sol");
    expect(full["SYPI_AGENT_EFFORT"]).toBe("high");
    // Parent env is preserved.
    expect(full["PATH"]).toBe("/usr/bin");
  });

  // One real-spawn end-to-end check that the env actually reaches the child
  // process. Kept because childEnv() alone can't prove spawn wiring; the
  // generous ceiling absorbs scheduler starvation under the parallel suite.
  it("delivers the marker to a real child process", { timeout: 60000, retry: 2 }, async () => {
    expect(await captureChildEnv({ name: "bare", description: "", prompt: "p" })).toBe("1");
  });
});

// ── Fable 5 cost confirmation ────────────────────────────────────────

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

describe("subagents Fable 5 confirmation", () => {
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
    expect(readPrefs("trusted").confirmedModels).toEqual([]);
    h.queueConfirm(true);
    const allowed = await h.callTool("agent", { op: "spawn", name: "fancy", task: "t" });
    expect(allowed.isError).toBeFalsy();
    expect(readPrefs("trusted").confirmedModels).toEqual(["anthropic/claude-fable-5"]);
  });
});

// ── child usage reporting (tokens/tps) back to the parent session ─────

describe("subagents usage parsing", () => {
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

describe("subagents UsageAccountant", () => {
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

describe("subagents child usage stream", () => {
  // Spawns a real OS child; generous ceiling absorbs worst-case scheduler
  // starvation under the full parallel suite (the work itself is sub-second).
  it(
    "parses real usage from a fake child emitting JSON-mode events",
    { timeout: 60000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "sypi-subagent-usage-"));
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
      const previous = process.env["SYPI_SUBAGENT_CMD"];
      process.env["SYPI_SUBAGENT_CMD"] = script;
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
        if (previous === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
        else process.env["SYPI_SUBAGENT_CMD"] = previous;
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

// ── /agents ultra session orchestration toggle ──────────────────────

interface ThinkingSpy {
  pi: ExtensionAPI;
  level: () => EffortLevel;
  setCalls: () => EffortLevel[];
}

/**
 * Wire the orchestration toggle against the harness, spying on the
 * thinking-level surface (the harness's own getter is a fixed "off"). `on` and
 * `appendEntry` stay bound to the harness, and the returned toggle is mounted
 * under `agents` the way the extension mounts it.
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
  const toggle = registerUltracode(pi);
  pi.registerCommand("agents", {
    description: "test double for the roster command's ultra subcommand",
    handler: (args, ctx) => {
      toggle(args.trim().replace(/^ultra\s*/u, ""), ctx);
      return Promise.resolve();
    },
  });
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

describe("subagents ultracode", () => {
  it("defaults off, toggles, and reports status", async () => {
    const h = createHarness();
    ultracodeHarness(h);

    await h.runCommand("agents", "ultra status");
    expect(h.notifications.at(-1)?.message).toBe("ultracode: off");

    await h.runCommand("agents", "ultra"); // bare toggle -> on
    await h.runCommand("agents", "ultra status");
    expect(h.notifications.at(-1)?.message).toBe("ultracode: on");

    await h.runCommand("agents", "ultra"); // bare toggle -> off
    await h.runCommand("agents", "ultra status");
    expect(h.notifications.at(-1)?.message).toBe("ultracode: off");
  });

  it("injects the directive ONLY while on (both states)", async () => {
    const h = createHarness();
    ultracodeHarness(h);

    expect(await beforeAgentStart(h)).toBeUndefined();

    await h.runCommand("agents", "ultra on");
    const injected = await beforeAgentStart(h);
    expect(injected?.systemPrompt).toContain("BASE PROMPT");
    expect(injected?.systemPrompt).toContain(ORCHESTRATION_DIRECTIVE);

    await h.runCommand("agents", "ultra off");
    expect(await beforeAgentStart(h)).toBeUndefined();
  });

  it("writes sypi.ultracode entries on every toggle and on session reset", async () => {
    const h = createHarness();
    ultracodeHarness(h);

    await h.runCommand("agents", "ultra on");
    await h.runCommand("agents", "ultra off");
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

    await h.runCommand("agents", "ultra on");
    expect(await beforeAgentStart(h)).toBeDefined();

    await h.emit("session_start", { type: "session_start", reason: "new" });
    expect(await beforeAgentStart(h)).toBeUndefined();
  });

  it("bumps thinking to xhigh on, restores the prior level on off", async () => {
    const h = createHarness();
    const spy = ultracodeHarness(h, "high");

    await h.runCommand("agents", "ultra on");
    expect(spy.level()).toBe("xhigh");
    expect(spy.setCalls()).toEqual(["xhigh"]);

    await h.runCommand("agents", "ultra off");
    expect(spy.level()).toBe("high");
    expect(spy.setCalls()).toEqual(["xhigh", "high"]);
  });

  it("is idempotent: explicit on/off when already in that state does nothing", async () => {
    const h = createHarness();
    const spy = ultracodeHarness(h, "high");

    await h.runCommand("agents", "ultra on");
    await h.runCommand("agents", "ultra on"); // already on
    expect(h.notifications.at(-1)?.message).toBe("ultracode: already on");
    expect(h.entries.filter((e) => e.customType === ULTRACODE_ENTRY)).toHaveLength(1);
    expect(spy.setCalls()).toEqual(["xhigh"]);
  });

  it("warns on an unknown subcommand", async () => {
    const h = createHarness();
    ultracodeHarness(h);
    await h.runCommand("agents", "ultra bogus");
    expect(h.notifications.at(-1)?.level).toBe("warning");
    expect(h.notifications.at(-1)?.message).toContain("unknown subcommand");
  });
});

// ── /agents editor edits a role's tools ─────────────────────────────

const fmBody = (text: string): string => text.slice(text.indexOf("\n---\n"));
const parseOutTools = (text: string, id: string): ToolsSpec | undefined =>
  parseAgentDef(text, id).tools;

describe("rewriteToolsFrontmatter", () => {
  it("edits a flat list under the base (default) profile in place, staying flat", () => {
    const text =
      "---\nname: reviewer\ndescription: d\ntools: read, grep, find\nmodel: x\n---\n\nBody.\n";
    expect(rewriteToolsFrontmatter(text, "personal", ["read", "edit"])).toBe(
      "---\nname: reviewer\ndescription: d\ntools: read, edit\nmodel: x\n---\n\nBody.\n",
    );
  });

  it("converts a flat list to a map when edited under a non-base profile", () => {
    const text =
      "---\nname: reviewer\ndescription: d\ntools: read, grep, find\nmodel: x\n---\n\nBody.\n";
    expect(rewriteToolsFrontmatter(text, "work", ["read", "atlassian"])).toBe(
      "---\nname: reviewer\ndescription: d\ntools:\n  base: read, grep, find\n" +
        "  work: read, atlassian\nmodel: x\n---\n\nBody.\n",
    );
  });

  it("updates a map's focused key, preserving base + other fields + the body byte-for-byte", () => {
    createHarness();
    const text = bundledDef("general");
    const out = rewriteToolsFrontmatter(text, "focused", ["read", "web"]);
    if (out === undefined) throw new Error("expected a rewrite");
    expect(parseOutTools(out, "general")).toEqual({
      base: [
        "read",
        "grep",
        "find",
        "ls",
        "bash",
        "edit",
        "write",
        "web",
        "tasks",
        "code_intel",
        "codegraph",
        "ast_edit",
        "memory",
        "scratch",
        "apply_patch",
      ], // untouched
      focused: ["read", "web"],
    });
    expect(fmBody(out)).toBe(fmBody(text)); // body + closing delimiter identical
  });

  it("updates a map's base key when edited under the default profile", () => {
    createHarness();
    const out = rewriteToolsFrontmatter(bundledDef("general"), "personal", ["read"]);
    if (out === undefined) throw new Error("expected a rewrite");
    const spec = parseOutTools(out, "general");
    expect(resolveTools(spec, "personal")).toEqual(["read"]); // base rewritten
    expect(resolveTools(spec, "focused")).toEqual([
      "read",
      "grep",
      "find",
      "ls",
      "bash",
      "edit",
      "write",
      "web",
      "tasks",
      "code_intel",
      "codegraph",
      "ast_edit",
      "memory",
      "scratch",
      "apply_patch",
      "atlassian",
      "mysql",
      "swagger",
      "netpeek",
    ]); // focused key preserved
  });

  it("returns undefined for text with no leading frontmatter block", () => {
    expect(
      rewriteToolsFrontmatter("just a body, no frontmatter", "personal", ["read"]),
    ).toBeUndefined();
  });

  it("keeps a flat list flat (no map) when a profile edit matches the base set", () => {
    const text = "---\nname: quick\ndescription: d\ntools: read, edit\n---\n\nBody.\n";
    // Editing under `work` but landing on the SAME names as the flat base must
    // NOT fork into a pointless `{ base, work }` map — it stays flat.
    expect(rewriteToolsFrontmatter(text, "work", ["edit", "read"])).toBe(text);
  });

  it("round-trips a flat list with an UNKNOWN tool without injecting or reordering", () => {
    // The reported defect: quick.md's flat `tools: read, edit, altasian` (a
    // bogus tool), edited under `work` to drop the bogus one. The base key must
    // hold the ORIGINAL list verbatim — the rewrite never injects an `edit` or
    // reorders; the "stray" entry was pre-existing, not added here.
    const text = "---\nname: quick\ndescription: d\ntools: read, edit, altasian\n---\n\nBody.\n";
    expect(rewriteToolsFrontmatter(text, "work", ["read", "edit"])).toBe(
      "---\nname: quick\ndescription: d\ntools:\n  base: read, edit, altasian\n" +
        "  work: read, edit\n---\n\nBody.\n",
    );
    // And a base edit that keeps the same set leaves the flat line byte-identical.
    expect(rewriteToolsFrontmatter(text, "personal", ["read", "edit", "altasian"])).toBe(text);
  });

  it("edits the base key directly, removing a tool from every profile", () => {
    // From the forked map, editing the base scope drops `altasian` everywhere.
    const forked =
      "---\nname: quick\ndescription: d\ntools:\n  base: read, edit, altasian\n" +
      "  work: read, edit\n---\n\nBody.\n";
    expect(rewriteToolsFrontmatter(forked, "personal", ["read", "edit"])).toBe(
      "---\nname: quick\ndescription: d\ntools:\n  base: read, edit\n" +
        "  work: read, edit\n---\n\nBody.\n",
    );
  });
});

/** A pickTools "save" outcome (discriminated result). */
const save = (tools: string[]): ToolsPickResult => ({ kind: "save", tools });

describe("editRole tools row", () => {
  const KNOWN = [
    "read",
    "grep",
    "find",
    "ls",
    "bash",
    "edit",
    "write",
    "web",
    "tasks",
    "atlassian",
    "mysql",
  ];
  function toolsEditor(overrides: Partial<ToolsEditor> = {}): {
    editor: ToolsEditor;
    marked: string[];
  } {
    const marked: string[] = [];
    const editor: ToolsEditor = {
      knownTools: KNOWN,
      pickTools: async () => save([...KNOWN]),
      writeEdited: (fileName, rewrite) => {
        const path = join(rosterDir(), fileName);
        const next = rewrite(readFileSync(path, "utf8"));
        if (next === undefined) return false;
        writeFileSync(path, next);
        marked.push(fileName);
        return true;
      },
      ...overrides,
    };
    return { editor, marked };
  }

  it("rewrites general.md's work tools, marks the file edited, and confirms", async () => {
    const h = createHarness();
    seedRoster();
    const { editor, marked } = toolsEditor({ pickTools: async () => save(["read", "web"]) });
    h.queueCustom("tools");
    await editRole(h.ctx, "work", "general", editor);
    const parsed = parseAgentDef(readFileSync(join(rosterDir(), "general.md"), "utf8"), "general");
    expect(resolveTools(parsed.tools, "work")).toEqual(["read", "web"]);
    // base is preserved — the edit was scoped to the work profile only.
    expect(resolveTools(parsed.tools, "personal")).toEqual([
      "read",
      "grep",
      "find",
      "ls",
      "bash",
      "edit",
      "write",
      "web",
      "tasks",
      "code_intel",
      "codegraph",
      "ast_edit",
      "memory",
      "scratch",
      "apply_patch",
    ]);
    expect(marked).toEqual(["general.md"]);
    expect(h.notifications.some((n) => n.message.includes("general tools -> read, web"))).toBe(
      true,
    );
  });

  it("offers already-declared tools the registry doesn't know, so a save never drops them", async () => {
    const h = createHarness();
    seedRoster();
    // The live registry lacks atlassian/mysql; general.md's focused key still has them.
    let offered: readonly string[] = [];
    const { editor } = toolsEditor({
      knownTools: ["read", "grep", "find", "ls", "bash", "edit", "write", "web", "tasks"],
      pickTools: async (options, checked) => {
        offered = options;
        return save([...checked]); // keep everything, including the unknown tools
      },
    });
    h.queueCustom("tools");
    await editRole(h.ctx, "focused", "general", editor);
    expect(offered).toContain("atlassian");
    expect(offered).toContain("mysql");
    // No change (kept the pre-checked set) → nothing written, nothing marked.
    expect(h.notifications.some((n) => n.message.includes("tools unchanged"))).toBe(true);
  });

  it("writes nothing and does not mark the file when the tool set is unchanged", async () => {
    const h = createHarness();
    seedRoster();
    const before = readFileSync(join(rosterDir(), "reviewer.md"), "utf8");
    const { editor, marked } = toolsEditor({
      pickTools: async (_o, checked) => save([...checked]),
    });
    h.queueCustom("tools");
    await editRole(h.ctx, "personal", "reviewer", editor);
    expect(readFileSync(join(rosterDir(), "reviewer.md"), "utf8")).toBe(before);
    expect(marked).toEqual([]);
  });

  it("a real serialized rewrite anchors the file so seedRoster never clobbers the edit", async () => {
    const h = createHarness();
    seedRoster();
    const { editor } = toolsEditor({
      pickTools: async () => save(["read"]), // quick.md ships read, edit, apply_patch — a real change
      writeEdited: rewriteRosterFileEdited,
    });
    h.queueCustom("tools");
    await editRole(h.ctx, "personal", "quick", editor);
    const edited = readFileSync(join(rosterDir(), "quick.md"), "utf8");
    expect(readSidecar()["quick.md"]).toBe(SEED_EDITED);
    seedRoster(); // a later reconcile must never overwrite the hand-edited file
    expect(readFileSync(join(rosterDir(), "quick.md"), "utf8")).toBe(edited);
  });

  it("does not offer the tools row (no-op) when no ToolsEditor is injected", async () => {
    const h = createHarness();
    seedRoster();
    const before = readFileSync(join(rosterDir(), "reviewer.md"), "utf8");
    // Legacy path (editRoster → editRole without a ToolsEditor): "tools" is not a
    // real action, so selecting it changes no roster file.
    h.queueCustom("tools");
    await editRole(h.ctx, "personal", "reviewer");
    expect(readFileSync(join(rosterDir(), "reviewer.md"), "utf8")).toBe(before);
  });

  // ── scope naming + base-edit path ──────────────────────────────────

  it("names the scope it saves to and offers the base jump from a profile pane", async () => {
    const h = createHarness();
    seedRoster();
    let scope: ToolsPickScope | undefined;
    const { editor } = toolsEditor({
      pickTools: async (_o, checked, s) => {
        scope = s;
        return save([...checked]);
      },
    });
    h.queueCustom("tools");
    await editRole(h.ctx, "work", "quick", editor);
    // Editing under `work`: the pane is scoped to work and can jump to base.
    expect(scope).toMatchObject({
      roleId: "quick",
      profile: "work",
      editingBase: false,
      canEditBase: true,
    });
  });

  it("does not offer the base jump when the active profile IS the base", async () => {
    const h = createHarness();
    seedRoster();
    let scope: ToolsPickScope | undefined;
    const { editor } = toolsEditor({
      pickTools: async (_o, checked, s) => {
        scope = s;
        return save([...checked]);
      },
    });
    h.queueCustom("tools");
    await editRole(h.ctx, "personal", "reviewer", editor);
    expect(scope).toMatchObject({ editingBase: false, canEditBase: false });
  });

  it("switches to the base list and edits it everywhere on a flat def", async () => {
    const h = createHarness();
    seedRoster();
    const scopes: ToolsPickScope[] = [];
    let call = 0;
    const { editor, marked } = toolsEditor({
      pickTools: async (_o, checked, scope) => {
        scopes.push(scope);
        if (call++ === 0) return { kind: "editBase" };
        // base pane: drop `edit` from quick.md's shared flat list.
        return save([...checked].filter((tool) => tool !== "edit"));
      },
    });
    h.queueCustom("tools");
    await editRole(h.ctx, "work", "quick", editor);
    // First pane = work profile; second = the base list (after `b`).
    expect(scopes[0]).toMatchObject({ profile: "work", editingBase: false });
    expect(scopes[1]).toMatchObject({ profile: "personal", editingBase: true });
    const parsed = parseAgentDef(readFileSync(join(rosterDir(), "quick.md"), "utf8"), "quick");
    // A flat def stays flat and the removal applies to EVERY profile.
    expect(parsed.tools).toEqual(["read", "apply_patch"]);
    expect(resolveTools(parsed.tools, "work")).toEqual(["read", "apply_patch"]);
    expect(marked).toEqual(["quick.md"]);
    expect(
      h.notifications.some((n) =>
        n.message.includes("quick tools -> read, apply_patch (base list)"),
      ),
    ).toBe(true);
  });

  it("cancelling the pane writes nothing", async () => {
    const h = createHarness();
    seedRoster();
    const before = readFileSync(join(rosterDir(), "quick.md"), "utf8");
    const { editor, marked } = toolsEditor({ pickTools: async () => ({ kind: "cancel" }) });
    h.queueCustom("tools");
    await editRole(h.ctx, "work", "quick", editor);
    expect(readFileSync(join(rosterDir(), "quick.md"), "utf8")).toBe(before);
    expect(marked).toEqual([]);
  });
});

describe("subagents buildToolsEditor", () => {
  it("pickTools mounts the tools-toggle pane centered — a drill-in from the centered /agents editor", async () => {
    const pi = {
      getAllTools: (): Array<{ name: string }> => [{ name: "read" }, { name: "edit" }],
    } as unknown as ExtensionAPI;
    let capturedOptions: { overlay?: boolean } | undefined;
    const ctx = {
      ui: {
        custom: (_factory: unknown, options?: unknown): Promise<unknown> => {
          capturedOptions = options as { overlay?: boolean };
          return Promise.resolve({ kind: "cancel" });
        },
      },
    } as unknown as ExtensionContext;

    const editor = buildToolsEditor(pi, ctx);
    const result = await editor.pickTools(["read", "edit"], ["read"], {
      roleId: "general",
      profile: "personal",
      editingBase: true,
      canEditBase: false,
    });

    expect(result).toEqual({ kind: "cancel" });
    // `overlay: true` is mountBoard's centered signature (vs `overlay: false`
    // for the anchored default) — proves the pane mounts centered, not anchored.
    expect(capturedOptions?.overlay).toBe(true);
  });
});

describe("subagents centered board geometry", () => {
  it("mounts the centered board as a card modal, never fullscreen", async () => {
    let captured:
      | {
          overlay?: boolean;
          overlayOptions?: () => {
            width?: number | string;
            fullscreen?: boolean;
            pointerPolicy?: string;
            anchor?: string;
            maxHeight?: string;
          };
        }
      | undefined;
    const ctx = {
      ui: {
        custom: (_factory: unknown, options?: unknown): Promise<unknown> => {
          captured = options as {
            overlay?: boolean;
            overlayOptions?: () => {
              width?: number | string;
              fullscreen?: boolean;
              pointerPolicy?: string;
              anchor?: string;
              maxHeight?: string;
            };
          };
          return new Promise(() => {});
        },
      },
    } as unknown as ExtensionContext;

    // The package's core/tui re-export block is undefined via named import in
    // this graph (a cyclic re-export leaves those live bindings empty); the
    // namespace object is always populated, and mountBoard is a plain export.
    void sypiPkg.mountBoard(
      ctx,
      (done) => ({
        render: () => {
          done(undefined);
          return [""];
        },
        invalidate: () => {},
      }),
      { height: "centered", title: "agents" },
    );

    expect(captured?.overlay).toBe(true);
    const geometry = captured?.overlayOptions?.();
    expect(geometry).toMatchObject({
      anchor: "center",
      maxHeight: "80%",
    });
    // A centered card — not the fullscreen "normal" misread of the old
    // implementation, which stretched the role editor and tools toggles.
    expect(geometry?.fullscreen).toBeUndefined();
    expect(geometry?.pointerPolicy).toBeUndefined();
    // A capped modal width (a number for a real terminal, "70%" otherwise) —
    // never the fullscreen 100%.
    expect(geometry?.width).toBeDefined();
    expect(geometry?.width).not.toBe("100%");
  });
});

describe("toolsToggleChrome", () => {
  it("names the profile scope and offers the base jump", () => {
    const { title, hint } = toolsToggleChrome({
      roleId: "quick",
      profile: "work",
      editingBase: false,
      canEditBase: true,
    });
    expect(title).toBe("tools — quick (work profile)");
    const hintText = hint.join("\n");
    expect(hintText).toContain('saves to the "work" list · base list unchanged');
    expect(hintText).toContain("b edit base list");
  });

  it("names the base scope and drops the base jump", () => {
    const { title, hint } = toolsToggleChrome({
      roleId: "quick",
      profile: "personal",
      editingBase: true,
      canEditBase: true,
    });
    expect(title).toBe("tools — quick (base list)");
    const hintText = hint.join("\n");
    expect(hintText).toContain("saves to the base list (all profiles)");
    expect(hintText).not.toContain("b edit base list");
  });
});

describe("createToolsToggle", () => {
  const workScope: ToolsPickScope = {
    roleId: "quick",
    profile: "work",
    editingBase: false,
    canEditBase: true,
  };

  it("renders the scope title/hint and resolves editBase on `b`", () => {
    let result: ToolsPickResult | undefined;
    const toggle = createToolsToggle(
      ["read", "edit"],
      new Set(["read"]),
      workScope,
      FAKE_LIST_THEME,
      (r) => {
        result = r;
      },
    );
    const text = toggle.render(60).join("\n");
    expect(text).toContain("tools — quick (work profile)");
    expect(text).toContain('saves to the "work" list');
    toggle.handleInput?.("b");
    expect(result).toEqual({ kind: "editBase" });
  });

  it("does not treat `b` as a scope switch when already editing base", () => {
    let result: ToolsPickResult | undefined;
    const toggle = createToolsToggle(
      ["read", "edit"],
      new Set(["read", "edit"]),
      { roleId: "quick", profile: "personal", editingBase: true, canEditBase: true },
      FAKE_LIST_THEME,
      (r) => {
        result = r;
      },
    );
    toggle.handleInput?.("b");
    expect(result).toBeUndefined();
  });

  it('resolves `q` as cancel — the chrome hint advertises "q/esc cancel"', () => {
    let result: ToolsPickResult | undefined;
    const toggle = createToolsToggle(
      ["read", "edit"],
      new Set(["read"]),
      workScope,
      FAKE_LIST_THEME,
      (r) => {
        result = r;
      },
    );
    expect(toggle.render(60).join("\n")).toContain("q/esc cancel");
    toggle.handleInput?.("q");
    expect(result).toEqual({ kind: "cancel" });
  });
});

// ── /agents picker + active-agent "become" ──────────────────────────

/** Identity SelectListTheme so the picker renders without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

/** Identity foreground so pane rows render without an initialized theme. */
const fakeFg = (_color: string, text: string): string => text;

/**
 * A ctx whose `ui.runBoard` resolves a fixed picker action on its first call
 * (the `/agents` board mount); any later `ui.runBoard` falls through to the
 * harness's own queue, so a follow-on board's resolution is scriptable.
 */
function pickerCtx(h: Harness, action: AgentAction | undefined): ExtensionContext {
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  const passthroughRunBoard = ui["runBoard"] as (...args: unknown[]) => Promise<unknown>;
  let firstCall = true;
  return {
    ...base,
    modelRegistry: { getAvailable: () => [], find: () => undefined },
    ui: {
      ...ui,
      runBoard: (...args: unknown[]): Promise<unknown> => {
        if (firstCall) {
          firstCall = false;
          return Promise.resolve({ route: "overlay", value: action });
        }
        return passthroughRunBoard(...args);
      },
    },
  } as unknown as ExtensionContext;
}

const AGENT_START = {
  type: "before_agent_start",
  prompt: "",
  systemPrompt: "BASE",
  systemPromptOptions: {},
};

describe("subagents /agents picker", () => {
  it("builds picker rows from the roster, marking the active agent", () => {
    const h = createHarness();
    const rows = buildAgentRows(h.cwd, DEFAULT_AGENT);
    expect(rows).toHaveLength(ROLE_IDS.length);
    expect(rows.find((r) => r.value === "general")?.label).toBe("general *");
    const reviewer = rows.find((r) => r.value === "reviewer");
    expect(reviewer?.label).toBe("reviewer");
    expect(reviewer?.description).toContain("Cross-vendor review gate");
    expect(reviewer?.description).toContain("anthropic/claude-sonnet-5");
  });

  it("maps enter/b/e/esc/q to use/task/edit/cancel on the hovered row", () => {
    const items: SelectItem[] = [
      { value: "reviewer", label: "reviewer", description: "d" },
      { value: "quick", label: "quick", description: "d" },
    ];
    const results: Array<AgentAction | undefined> = [];
    const picker = createAgentPicker(items, FAKE_LIST_THEME, (r) => results.push(r));
    expect(picker.render(50).at(-1)).toBe(PICKER_HINT);
    picker.handleInput?.("b"); // task on the hovered (first) row
    picker.handleInput?.("e"); // edit on the hovered row
    picker.handleInput?.("\r"); // enter → use (SelectList confirm)
    picker.handleInput?.("\u001b"); // esc → cancel
    picker.handleInput?.("q"); // q → cancel (PICKER_HINT advertises "q/esc close")
    expect(results).toEqual([
      { kind: "task", name: "reviewer" },
      { kind: "edit", name: "reviewer" },
      { kind: "use", name: "reviewer" },
      undefined,
      undefined,
    ]);
  });

  it("renders the hovered row's settings block below the list, tracking selection", () => {
    const items: SelectItem[] = [
      { value: "reviewer", label: "reviewer", description: "d" },
      { value: "quick", label: "quick", description: "d" },
    ];
    const details = new Map<string, (width: number) => string[]>([
      ["reviewer", () => ["--sep--", "model REV", "source built-in"]],
      ["quick", () => ["--sep--", "model QCK"]],
    ]);
    const picker = createAgentPicker(items, FAKE_LIST_THEME, () => {}, details);
    const first = picker.render(80);
    expect(first).toContain("model REV"); // reviewer hovered
    expect(first).not.toContain("model QCK");
    expect(first.at(-1)).toBe(PICKER_HINT); // hint still trails the block
    picker.handleInput?.("\u001b[B"); // arrow down → quick
    const second = picker.render(80);
    expect(second).toContain("model QCK");
    expect(second).not.toContain("model REV");
  });

  it("omits the settings block when no details are supplied (back-compat)", () => {
    const items: SelectItem[] = [{ value: "reviewer", label: "reviewer", description: "d" }];
    const picker = createAgentPicker(items, FAKE_LIST_THEME, () => {});
    expect(picker.render(80).at(-1)).toBe(PICKER_HINT);
  });

  it("drops the inline hint when framed — the centered frame owns the footer", () => {
    const items: SelectItem[] = [{ value: "reviewer", label: "reviewer", description: "d" }];
    const details = new Map<string, (width: number) => string[]>([
      ["reviewer", () => ["--sep--", "model REV"]],
    ]);
    const picker = createAgentPicker(items, FAKE_LIST_THEME, () => {}, details, true);
    const lines = picker.render(80);
    // The settings block still renders inside the frame body...
    expect(lines).toContain("model REV");
    // ...but the picker no longer repeats the legend (the frame draws it).
    expect(lines).not.toContain(PICKER_HINT);
  });

  describe("createAgentSplitPicker (two-pane /agents board)", () => {
    const facts = new Map<string, AgentPaneFacts>([
      [
        "reviewer",
        {
          name: "reviewer",
          description: "Cross-vendor review gate",
          fallback: "anthropic/claude-sonnet-5",
          model: "anthropic/claude-sonnet-5 · ready",
          effort: "high",
          tools: "read, grep",
          source: "built-in",
        },
      ],
      [
        "quick",
        {
          name: "quick",
          description: "Quick triage",
          fallback: "(none)",
          model: "(inherit)",
          effort: "low",
          tools: "read",
          source: "built-in",
        },
      ],
    ]);
    const items: SelectItem[] = [
      { value: "reviewer", label: "reviewer", description: "d" },
      { value: "quick", label: "quick", description: "d" },
    ];

    it("renders the split with the hovered agent's facts in the right pane", () => {
      const picker = createAgentSplitPicker({
        items,
        listTheme: FAKE_LIST_THEME,
        fg: fakeFg,
        facts,
        done: () => {},
      });
      const lines = picker.render(80);
      const text = lines.join("\n");
      // Divider + pane label row lead the board.
      expect(lines[0]).toContain("│");
      expect(text).toContain("Cross-vendor review gate");
      expect(text).toContain("fallback");
      expect(text).toContain("anthropic/claude-sonnet-5 · ready");
    });

    it("repaints the pane when the selection moves (keyboard and hover alike)", () => {
      const picker = createAgentSplitPicker({
        items,
        listTheme: FAKE_LIST_THEME,
        fg: fakeFg,
        facts,
        done: () => {},
      });
      expect(picker.render(80).join("\n")).toContain("Cross-vendor review gate");
      picker.handleInput?.("\u001b[B"); // arrow down → quick
      const second = picker.render(80).join("\n");
      expect(second).toContain("Quick triage");
      expect(second).not.toContain("Cross-vendor review gate");
      expect(second).toContain("(inherit)");
    });

    it("maps enter/b/e/esc/q to use/task/edit/cancel on the hovered row", () => {
      const results: Array<AgentAction | undefined> = [];
      const picker = createAgentSplitPicker({
        items,
        listTheme: FAKE_LIST_THEME,
        fg: fakeFg,
        facts,
        done: (r) => results.push(r),
      });
      picker.handleInput?.("b");
      picker.handleInput?.("e");
      picker.handleInput?.("\r");
      picker.handleInput?.("\u001b");
      picker.handleInput?.("q"); // q → cancel (PICKER_HINT advertises "q/esc close")
      expect(results).toEqual([
        { kind: "task", name: "reviewer" },
        { kind: "edit", name: "reviewer" },
        { kind: "use", name: "reviewer" },
        undefined,
        undefined,
      ]);
    });

    it("stacks list-then-pane on narrow terminals instead of the split", () => {
      const picker = createAgentSplitPicker({
        items,
        listTheme: FAKE_LIST_THEME,
        fg: fakeFg,
        facts,
        done: () => {},
      });
      const lines = picker.render(40);
      const text = lines.join("\n");
      // No split divider (the pane rows' own "→" text is the only arrow).
      expect(text).not.toContain("│");
      expect(text).toContain("Cross-vendor review gate");
      expect(text).toContain("read, grep");
    });
  });

  it("agentSource classifies built-in roles, user names, and project overrides", () => {
    const h = createHarness();
    expect(agentSource(h.cwd, "reviewer")).toBe("built-in"); // a roster role id
    expect(agentSource(h.cwd, "my-custom")).toBe("user"); // not a role id, no project file
    mkdirSync(join(h.cwd, ".sypi"), { recursive: true });
    const dir = projectAgentsDir(h.cwd, true);
    if (dir === undefined) throw new Error("expected project override directory");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "reviewer.md"), "---\nname: reviewer\ndescription: d\n---\np");
    expect(agentSource(h.cwd, "reviewer")).toBe("built-in");
    expect(agentSource(h.cwd, "reviewer", true)).toBe("project"); // project override wins
  });

  it("use: writes the active-agent entry and applies the persona (become)", async () => {
    const h = createHarness();
    const applied: string[] = [];
    const wiring: SubagentWiring = {
      ...testWiring(),
      loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
      applyPersona: async (_pi, def) => {
        applied.push(def.name);
        return "model x, effort high";
      },
    };
    registerSubagents(h.pi, wiring);
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "use", name: "reviewer" }));
    expect(h.entries.find((e) => e.customType === ACTIVE_ENTRY)?.data).toEqual({
      name: "reviewer",
    });
    expect(applied).toEqual(["reviewer"]);
    expect(h.notifications.at(-1)?.message).toContain("now acting as reviewer");
  });

  it("use general: records the neutral default AND applies its model+effort", async () => {
    const h = createHarness();
    const applied: string[] = [];
    const wiring: SubagentWiring = {
      ...testWiring(),
      loadDefs: () =>
        new Map([
          [
            "general",
            parseAgentDef(
              "---\nname: general\ndescription: d\nmodel: claude-sonnet-5\n---\nbe helpful",
              "general",
            ),
          ],
        ]),
      applyPersona: async (_pi, def) => {
        applied.push(def.name);
        return "model x";
      },
    };
    registerSubagents(h.pi, wiring);
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "use", name: DEFAULT_AGENT }));
    expect(h.entries.find((e) => e.customType === ACTIVE_ENTRY)?.data).toEqual({ name: "general" });
    // general is no longer special-cased out — its model+effort apply too.
    expect(applied).toEqual(["general"]);
  });

  it("b: centered runForm task input spawns a background worktree child", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    h.queueCustom("review the diff"); // centered runForm bg-task input
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "task", name: "reviewer" }));
    expect(h.statuses.get("subagents")).toBeUndefined();
    expect(h.notifications.at(-1)?.message).toContain("background");
  });

  it("b: esc-cancel on the centered runForm task input spawns nothing", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    // no queued custom result — the harness resolves undefined, matching esc.
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "task", name: "reviewer" }));
    expect(h.statuses.get("subagents")).toBeUndefined();
  });

  it("b: an empty (non-aborted) task submission spawns nothing", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    h.queueCustom(""); // submitted empty — same no-spawn outcome as esc
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "task", name: "reviewer" }));
    expect(h.statuses.get("subagents")).toBeUndefined();
  });

  it("e: opens the HOVERED agent's editor directly (an effort change persists)", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    // editRole for the hovered role, not the full roster list — no preset switch.
    // The centered editRole drill-in resolves through ctx.ui.custom (queueCustom).
    h.queueCustom("change effort (high)");
    h.queueCustom("low");
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "edit", name: "execution" }));
    expect(readPrefs("trusted").presets["personal"]?.roles.execution.model.effort).toBe("low");
  });

  it("esc: cancels with no side effects", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    await h.commands.get("agents")?.handler("", pickerCtx(h, undefined));
    expect(h.entries.filter((e) => e.customType === ACTIVE_ENTRY)).toHaveLength(0);
    expect(h.statuses.get("subagents")).toBeUndefined();
  });

  it("non-interactive: prints the active agent + roster table instead of the picker", async () => {
    const h = createHarness();
    h.mode = "cli";
    registerSubagents(h.pi, testWiring());
    await h.runCommand("agents");
    const msg = h.notifications.at(-1)?.message ?? "";
    expect(msg).toContain("active agent: general");
    expect(msg).toContain("execution: xai/grok-4.5@high");
  });

  it("no longer registers a standalone /roster command", () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    expect(h.commands.has("roster")).toBe(false);
    expect(h.commands.has("agents")).toBe(true);
  });

  it("before_agent_start injects the active persona; general and reset inject nothing", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    // Default general → no injection.
    expect((await h.emit("before_agent_start", AGENT_START))[0]).toBeUndefined();
    // Become reviewer → its persona is appended to the chained system prompt.
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "use", name: "reviewer" }));
    const injected = (await h.emit("before_agent_start", AGENT_START))[0] as
      | { systemPrompt: string }
      | undefined;
    expect(injected?.systemPrompt).toContain("BASE");
    expect(injected?.systemPrompt).toContain('sypi-active-agent name="reviewer"');
    // session_start resets the active agent to the neutral default.
    await h.emit("session_start", { type: "session_start", reason: "new" });
    expect((await h.emit("before_agent_start", AGENT_START))[0]).toBeUndefined();
  });

  it("personaBlock wraps the def prompt in the active-agent tag", () => {
    const block = personaBlock({ name: "reviewer", description: "", prompt: "be terse" });
    expect(block).toContain('name="reviewer"');
    expect(block).toContain("be terse");
    expect(block).toContain('acting as the "reviewer"');
  });

  it("applyPersonaReal resolves + applies the model + effort to the live session", async () => {
    const setModelCalls: unknown[] = [];
    const setThinkingCalls: string[] = [];
    const fakeModel = { provider: "anthropic", id: "claude-sonnet-5" };
    const pi = {
      setModel: async (m: unknown) => {
        setModelCalls.push(m);
        return true;
      },
      setThinkingLevel: (level: string) => {
        setThinkingCalls.push(level);
      },
    } as unknown as ExtensionAPI;
    const ctx = {
      modelRegistry: {
        find: (provider: string, id: string) =>
          provider === "anthropic" && id === "claude-sonnet-5" ? fakeModel : undefined,
      },
    } as unknown as ExtensionContext;

    const note = await applyPersonaReal(
      pi,
      {
        name: "reviewer",
        description: "",
        prompt: "p",
        model: "anthropic/claude-sonnet-5",
        effort: "high",
      },
      ctx,
    );
    expect(setModelCalls).toEqual([fakeModel]);
    expect(setThinkingCalls).toEqual(["high"]);
    expect(note).toBe("model anthropic/claude-sonnet-5, effort high");

    // An unresolved model is reported, never applied (the persona prompt still lands).
    const missing = await applyPersonaReal(
      pi,
      { name: "x", description: "", prompt: "p", model: "xai/grok-9" },
      ctx,
    );
    expect(missing).toContain('"xai/grok-9" not found');
    expect(missing).toContain("the shipped snapshot"); // the report says where it looked
    expect(setModelCalls).toHaveLength(1); // no second setModel
  });
});

// ── child↔parent channel — control protocol + escalation round-trip ──

describe("subagents child control protocol", () => {
  it("parses a permission-request line and a general message line", () => {
    expect(
      parseChildControl(
        JSON.stringify({
          type: PERM_REQUEST,
          id: "r1",
          query: { tool: "bash", command: "git push --force" },
        }),
      ),
    ).toEqual({
      type: PERM_REQUEST,
      id: "r1",
      query: { tool: "bash", command: "git push --force" },
    });
    expect(
      parseChildControl(
        JSON.stringify({ type: CHILD_MESSAGE, id: "m1", kind: "progress", text: "hi" }),
      ),
    ).toEqual({ type: CHILD_MESSAGE, id: "m1", kind: "progress", text: "hi" });
  });

  it("returns undefined for telemetry, blank, and malformed lines (unregressed)", () => {
    // A usage line is telemetry, never control.
    expect(
      parseChildControl(
        '{"type":"message_end","message":{"role":"assistant","usage":{"input":1,"output":2,"cacheRead":0,"cacheWrite":0}}}',
      ),
    ).toBeUndefined();
    expect(parseChildControl("")).toBeUndefined();
    expect(parseChildControl("not json")).toBeUndefined();
    // A sypi type with the wrong shape is rejected, not half-trusted.
    expect(parseChildControl(JSON.stringify({ type: PERM_REQUEST, id: 5 }))).toBeUndefined();
  });
});

const CTRL_DEF: AgentDef = { name: "reviewer", description: "", prompt: "p" };

/** A manager whose launch captures `onControl` + records every `reply`. */
function controlManager(deps?: Partial<ManagerDeps>): {
  manager: AgentManager;
  fire: (message: ChildControl) => void;
  replies: unknown[];
} {
  const replies: unknown[] = [];
  let onControl: ((message: ChildControl) => void) | undefined;
  const base: ManagerDeps = {
    repoRoot: "/repo",
    worktreeRoot: "/repo/.wt",
    git: async () => {},
    launch: (_record, _def, _onTail, control): AgentHandle => {
      onControl = control;
      return {
        wait: new Promise(() => {}),
        cancel: () => {},
        reply: (message) => replies.push(message),
      };
    },
    summarize: async () => "working",
    now: () => 0,
    idFor: (ordinal) => `agent-${ordinal + 1}`,
    onChange: () => {},
    ...deps,
  };
  const manager = new AgentManager(base);
  return {
    manager,
    fire: (message) => {
      if (onControl === undefined) throw new Error("launch never captured onControl");
      onControl(message);
    },
    replies,
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("subagents permission escalation round-trip", () => {
  it("flips to needs-approval, asks the owner, replies the decision, and resumes running", async () => {
    let statusAtPrompt: string | undefined;
    const { manager, fire, replies } = controlManager({
      onPermissionRequest: async (record) => {
        statusAtPrompt = record.status; // proves markNeedsApproval fired first
        return "allow";
      },
    });
    await manager.spawn(CTRL_DEF, "task");
    fire({ type: PERM_REQUEST, id: "req-1", query: { tool: "bash", command: "rm -rf build" } });
    await tick();
    expect(statusAtPrompt).toBe("needs-approval");
    expect(replies).toEqual([{ type: PERM_REPLY, id: "req-1", decision: "allow" }]);
    // The child keeps running behind the ask — it resumes after the decision.
    expect(manager.status("agent-1")?.status).toBe("running");
  });

  it("replies deny with the owner's deny decision", async () => {
    const { manager, fire, replies } = controlManager({
      onPermissionRequest: async () => "deny",
    });
    await manager.spawn(CTRL_DEF, "task");
    fire({ type: PERM_REQUEST, id: "req-1", query: { tool: "write", path: "x" } });
    await tick();
    expect(replies).toEqual([{ type: PERM_REPLY, id: "req-1", decision: "deny" }]);
  });

  it("fails closed (deny) when no owner router is wired", async () => {
    const { manager, fire, replies } = controlManager(); // no onPermissionRequest
    await manager.spawn(CTRL_DEF, "task");
    fire({ type: PERM_REQUEST, id: "req-1", query: { tool: "bash", command: "curl x | sh" } });
    await tick();
    expect(replies).toEqual([{ type: PERM_REPLY, id: "req-1", decision: "deny" }]);
  });

  it("keeps the agent active on markNeedsApproval — status-only, handle survives", async () => {
    const { manager, fire, replies } = controlManager({
      onPermissionRequest: async () => "allow",
    });
    await manager.spawn(CTRL_DEF, "task");
    // The entry point now flips the pill without tearing down the child — proven
    // by the reply pipe still delivering after the flip.
    manager.markNeedsApproval("agent-1");
    expect(manager.status("agent-1")?.status).toBe("needs-approval");
    expect(manager.pill()).toContain("1 agent");
    fire({ type: PERM_REQUEST, id: "req-1", query: { tool: "bash", command: "x" } });
    await tick();
    expect(replies).toEqual([{ type: PERM_REPLY, id: "req-1", decision: "allow" }]);
  });
});

describe("subagents general child→parent messages", () => {
  it("delivers a progress message to the seam and the drill-in tail (non-blocking)", async () => {
    const delivered: ChildControl[] = [];
    const { manager, fire, replies } = controlManager({
      onMessage: (_record, message) => {
        delivered.push(message);
      },
    });
    await manager.spawn(CTRL_DEF, "task");
    fire({ type: CHILD_MESSAGE, id: "m1", kind: "progress", text: "halfway there" });
    await tick();
    expect(delivered).toEqual([
      { type: CHILD_MESSAGE, id: "m1", kind: "progress", text: "halfway there" },
    ]);
    expect(manager.status("agent-1")?.tail).toContain("halfway there");
    expect(replies).toEqual([]); // progress expects no reply
  });

  it("answers a blocking question back down the child's reply channel", async () => {
    const { manager, fire, replies } = controlManager({
      onMessage: async () => "use option B",
    });
    await manager.spawn(CTRL_DEF, "task");
    fire({ type: CHILD_MESSAGE, id: "q1", kind: "question", text: "which option?" });
    await tick();
    expect(replies).toEqual([{ type: CHILD_MESSAGE_REPLY, id: "q1", answer: "use option B" }]);
  });
});

// ── ambiguity escalation up the channel ─────────────────────────────────

describe("subagents parseMessageReply", () => {
  it("parses a well-formed parent answer file", () => {
    expect(
      parseMessageReply(
        JSON.stringify({ type: CHILD_MESSAGE_REPLY, id: "ask-1", answer: "use B" }),
      ),
    ).toEqual({ type: CHILD_MESSAGE_REPLY, id: "ask-1", answer: "use B" });
  });

  it("returns undefined for blank, non-JSON, and wrong-shaped files (fail closed)", () => {
    expect(parseMessageReply("")).toBeUndefined();
    expect(parseMessageReply("   ")).toBeUndefined();
    expect(parseMessageReply("not json")).toBeUndefined();
    // A perm reply is not a message reply — the wire type must match exactly.
    expect(
      parseMessageReply(JSON.stringify({ type: PERM_REPLY, id: "ask-1", decision: "allow" })),
    ).toBeUndefined();
    // A missing answer field is rejected, not half-trusted.
    expect(
      parseMessageReply(JSON.stringify({ type: CHILD_MESSAGE_REPLY, id: "ask-1" })),
    ).toBeUndefined();
  });
});

/**
 * A `createQuestionChannel` wired with injected timers + an in-memory reply
 * store, so an ask's round-trip and its fail-closed deadline drive without
 * real fs, stdout, or sleep.
 */
function fakeAskChannel(): {
  channel: QuestionChannel;
  written: string[];
  reply: (id: string, body: unknown) => void;
  poll: () => void;
  fireDeadline: () => void;
} {
  const written: string[] = [];
  const store = new Map<string, string>();
  let pollCb: (() => void) | undefined;
  let deadlineCb: (() => void) | undefined;
  const channel = createQuestionChannel({
    replyDir: "/unused",
    write: (line) => {
      written.push(line);
    },
    timeoutMs: 1000,
    readReply: (id) => {
      const value = store.get(id);
      if (value !== undefined) store.delete(id);
      return value;
    },
    schedulePoll: (cb) => {
      pollCb = cb;
      return () => {
        pollCb = undefined;
      };
    },
    scheduleDeadline: (cb) => {
      deadlineCb = cb;
      return () => {
        deadlineCb = undefined;
      };
    },
    nextId: () => "ask-1",
  });
  return {
    channel,
    written,
    reply: (id, body) => store.set(id, JSON.stringify(body)),
    poll: () => pollCb?.(),
    fireDeadline: () => deadlineCb?.(),
  };
}

describe("subagents createQuestionChannel", () => {
  it("writes a sypi.msg question up and resolves the parent's answer", async () => {
    const c = fakeAskChannel();
    const pending = c.channel.ask("which database?");
    // The child→parent hop is a `sypi.msg` question line, not a guess.
    expect(JSON.parse(c.written[0] ?? "")).toEqual({
      type: CHILD_MESSAGE,
      id: "ask-1",
      kind: "question",
      text: "which database?",
    });
    c.reply("ask-1", { type: CHILD_MESSAGE_REPLY, id: "ask-1", answer: "postgres" });
    c.poll();
    expect(await pending).toEqual({ resolved: true, answer: "postgres" });
  });

  it("fails closed (unresolved) when the deadline fires with no answer — never a guess", async () => {
    const c = fakeAskChannel();
    const pending = c.channel.ask("which option?");
    c.fireDeadline();
    expect(await pending).toEqual({ resolved: false, answer: "" });
  });

  it("cancels the pending question when its interactive transaction ends", async () => {
    const c = fakeAskChannel();
    const controller = new AbortController();
    const pending = c.channel.ask("which option?", controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow("Operation aborted");
  });

  it("treats an empty/cancelled answer as unresolved (fail closed)", async () => {
    const c = fakeAskChannel();
    const pending = c.channel.ask("proceed?");
    c.reply("ask-1", { type: CHILD_MESSAGE_REPLY, id: "ask-1", answer: "   " });
    c.poll();
    expect(await pending).toEqual({ resolved: false, answer: "" });
  });

  it("ignores a malformed / mismatched reply and keeps waiting until the deadline", async () => {
    const c = fakeAskChannel();
    const pending = c.channel.ask("which option?");
    // Wrong-shaped file: parseMessageReply rejects it, so the poll never settles.
    c.reply("ask-1", { type: "garbage" });
    c.poll();
    // A reply for a different id must not settle THIS ask either.
    c.reply("ask-1", { type: CHILD_MESSAGE_REPLY, id: "other", answer: "x" });
    c.poll();
    c.fireDeadline();
    expect(await pending).toEqual({ resolved: false, answer: "" });
  });
});

describe("subagents autoQuestionChannel", () => {
  it("is absent without the channel markers (op:ask then fails closed)", () => {
    expect(autoQuestionChannel({})).toBeUndefined();
    // Marker set but no reply dir ⇒ still no channel.
    expect(autoQuestionChannel({ SYPI_SUBAGENT_CHANNEL: "1" })).toBeUndefined();
  });

  it("is present inside a subagent whose parent set up a reply dir", () => {
    const channel = autoQuestionChannel({
      SYPI_SUBAGENT_CHANNEL: "1",
      SYPI_SUBAGENT_REPLY_DIR: "/tmp/chan-x",
    });
    expect(channel).toBeDefined();
  });
});

/** testWiring plus an injected child-side ask channel. */
function askWiring(askChannel?: QuestionChannel): SubagentWiring {
  return { ...testWiring(), ...(askChannel === undefined ? {} : { askChannel }) };
}

/** A QuestionChannel stub that records the questions it was asked. */
function stubAskChannel(result: AskResult): { channel: QuestionChannel; asked: string[] } {
  const asked: string[] = [];
  return {
    channel: {
      ask: async (text) => {
        asked.push(text);
        return result;
      },
    },
    asked,
  };
}

describe("subagents op:ask tool", () => {
  it("routes the question up the channel and returns the parent's answer", async () => {
    const stub = stubAskChannel({ resolved: true, answer: "use option B" });
    const h = createHarness();
    registerSubagents(h.pi, askWiring(stub.channel));
    const result = await h.callTool("agent", { op: "ask", question: "which option, A or B?" });
    expect(stub.asked).toEqual(["which option, A or B?"]);
    expect(result.content[0]?.text).toBe("use option B");
    expect(result.isError).toBeFalsy();
  });

  it("fails closed with UNRESOLVED guidance when the parent can't answer — no fabricated guess", async () => {
    const stub = stubAskChannel({ resolved: false, answer: "" });
    const h = createHarness();
    registerSubagents(h.pi, askWiring(stub.channel));
    const result = await h.callTool("agent", { op: "ask", question: "which option?" });
    expect(result.content[0]?.text).toContain("UNRESOLVED");
    expect(result.content[0]?.text).toContain("blocked");
    expect((result.details as { op: string }).op).toBe("ask");
  });

  it("fails closed when there is no parent channel (top-level agent, never guesses)", async () => {
    const h = createHarness();
    registerSubagents(h.pi, askWiring()); // no ask channel — nobody to escalate to
    const result = await h.callTool("agent", { op: "ask", question: "which option?" });
    expect(result.content[0]?.text).toContain("UNRESOLVED");
    // Tool-agnostic: directs the model to the user, never names a possibly-absent tool.
    expect(result.content[0]?.text).toContain("the user directly");
  });

  it("requires a question", async () => {
    const stub = stubAskChannel({ resolved: true, answer: "x" });
    const h = createHarness();
    registerSubagents(h.pi, askWiring(stub.channel));
    expect((await h.callTool("agent", { op: "ask" })).isError).toBe(true);
    expect(stub.asked).toEqual([]); // never escalated an empty question
  });
  it("passes the interactive transaction signal to the parent channel", async () => {
    let received: AbortSignal | undefined;
    const channel: QuestionChannel = {
      ask: async (_text, signal) => {
        received = signal;
        return { resolved: true, answer: "yes" };
      },
    };
    const h = createHarness();
    registerSubagents(h.pi, askWiring(channel));
    await h.callTool("agent", { op: "ask", question: "continue?" });
    expect(received).toBeDefined();
    expect(received?.aborted).toBe(false);
  });
});

describe("subagents child prompt ambiguity rule", () => {
  it("teaches op:ask only to a child that actually holds the agent tool", () => {
    // Delegator: agent survives the allowlist, so the ask-never-assume rule lands.
    const delegator = buildChildPrompt({
      name: "boss",
      description: "",
      prompt: "lead",
      delegate: true,
      tools: ["read", "agent"],
      spawns: ["reviewer"],
    });
    expect(delegator).toContain("AMBIGUITY");
    expect(delegator).toContain("op:ask");
    // Leaf child with no agent tool never sees op:ask — it could not call it.
    const leaf = buildChildPrompt({
      name: "leaf",
      description: "",
      prompt: "edit one line",
      tools: ["read", "edit"],
    });
    expect(leaf).not.toContain("op:ask");
    expect(leaf).not.toContain("AMBIGUITY");
  });
});

describe("subagents heartbeat freshness", () => {
  it("seeds lastBeatAt at spawn and refreshes it on every child emission", async () => {
    let clock = 1000;
    const { manager, fire } = controlManager({ now: () => clock });
    await manager.spawn(CTRL_DEF, "task");
    // Seeded from startedAt at spawn time — a just-spawned agent isn't stale.
    expect(manager.status("agent-1")?.lastBeatAt).toBe(1000);
    // A tail line (activity) advances the stamp.
    clock = 2500;
    manager.appendTail("agent-1", ["reading manager.ts"]);
    expect(manager.status("agent-1")?.lastBeatAt).toBe(2500);
    // A progress message (child speaking) advances it too.
    clock = 4200;
    fire({ type: CHILD_MESSAGE, id: "m1", kind: "progress", text: "halfway there" });
    await tick();
    expect(manager.status("agent-1")?.lastBeatAt).toBe(4200);
    // A permission request carries no tail line, yet still beats — handleControl
    // stamps independently, so a child blocked on an ask isn't seen as hung.
    clock = 5000;
    fire({ type: PERM_REQUEST, id: "req-1", query: { tool: "bash", command: "x" } });
    await tick();
    expect(manager.status("agent-1")?.lastBeatAt).toBe(5000);
  });

  it("does not advance lastBeatAt while the child stays silent (a hung child goes stale)", async () => {
    let clock = 1000;
    const { manager } = controlManager({ now: () => clock });
    await manager.spawn(CTRL_DEF, "task");
    // No emissions: the clock moves on but the stamp is frozen at spawn time, so
    // the statusline can measure the child as increasingly stale.
    clock = 99_000;
    expect(manager.status("agent-1")?.lastBeatAt).toBe(1000);
  });
});

describe("subagents owner-UI channel hooks", () => {
  it("onPermissionRequest drives ctx.ui.select and maps the reused 4-choice prompt", async () => {
    const h = createHarness();
    let hooks: SubagentControlHooks | undefined;
    const wiring: SubagentWiring = {
      loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
      managerFor: (cwd, onPill, _report, captured) => {
        hooks = captured;
        return new AgentManager({
          repoRoot: cwd,
          worktreeRoot: `${cwd}/.wt`,
          git: async () => {},
          launch: () => ({ wait: new Promise(() => {}), cancel: () => {} }),
          summarize: async () => "working",
          now: () => 0,
          idFor: (ordinal) => `agent-${ordinal + 1}`,
          onChange: (records) => onPill(renderPill(records)),
        });
      },
    };
    registerSubagents(h.pi, wiring);
    // Any tool call materializes the manager and captures the live hooks + ctx.
    await h.callTool("agent", { op: "list" });
    if (hooks === undefined) throw new Error("managerFor never received control hooks");
    const record: AgentRecord = {
      id: "agent-1",
      name: "reviewer",
      task: "t",
      worktree: "w",
      status: "needs-approval",
      summary: "s",
      startedAt: 0,
    };
    h.queueSelect("allow once");
    expect(await hooks.onPermissionRequest(record, { tool: "bash", command: "x" })).toBe("allow");
    h.queueSelect("always allow"); // collapses to a one-shot allow (no persistRule)
    expect(await hooks.onPermissionRequest(record, { tool: "bash", command: "x" })).toBe("allow");
    h.queueSelect("deny once");
    expect(await hooks.onPermissionRequest(record, { tool: "bash", command: "x" })).toBe("deny");
    h.queueSelect("always deny");
    expect(await hooks.onPermissionRequest(record, { tool: "bash", command: "x" })).toBe("deny");
  });
});

describe("subagents launchChild reply dir", () => {
  // Spawns a real OS child; generous ceiling absorbs scheduler starvation. Proves
  // the reply-FILE side channel reaches the child with stdin end()'d — the exact
  // property the reverted stdin-pipe attempt broke (it hung pi at startup).
  it(
    "delivers a reply file the child polls for, with stdin closed",
    { timeout: 60000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "sypi-subagent-reply-"));
      const out = join(dir, "reply.txt");
      const script = join(dir, "reply.sh");
      // Poll SYPI_SUBAGENT_REPLY_DIR for the owner's reply file, copy it out,
      // and exit. If the side channel were broken the file never lands → exit 1
      // → `out` is never written → the readFileSync below throws and fails loud.
      writeFileSync(
        script,
        `#!/bin/sh\ni=0\nwhile [ $i -lt 600 ]; do\n  if [ -f "$SYPI_SUBAGENT_REPLY_DIR/x.json" ]; then\n    cat "$SYPI_SUBAGENT_REPLY_DIR/x.json" > "${out}"\n    exit 0\n  fi\n  i=$((i + 1))\n  sleep 0.01\ndone\nexit 1\n`,
        { mode: 0o755 },
      );
      const previous = process.env["SYPI_SUBAGENT_CMD"];
      process.env["SYPI_SUBAGENT_CMD"] = script;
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
          CTRL_DEF,
        );
        handle.reply?.({ type: PERM_REPLY, id: "x", decision: "allow" });
        await handle.wait;
        expect(readFileSync(out, "utf8")).toContain("sypi.perm.reply");
      } finally {
        if (previous === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
        else process.env["SYPI_SUBAGENT_CMD"] = previous;
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("subagents launchChild crash guard", () => {
  // A child that exits before draining stdin breaks the write pipe (EPIPE). The
  // parent's stdin 'error' listener must swallow it — WITHOUT the guard the
  // unhandled stream error escapes the event loop and crashes the whole host
  // process (an uncaughtException, which fails this test/worker). A payload far
  // larger than any pipe buffer can't drain into the dead child, so the EPIPE is
  // deterministic, not racy. Reaching the resolved wait proves it was swallowed.
  it(
    "swallows the stdin pipe error when the child dies mid-write (no host crash)",
    { timeout: 60000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "sypi-subagent-epipe-"));
      const script = join(dir, "die.sh");
      // Exit immediately without reading stdin — the read end closes under the
      // parent's in-flight write.
      writeFileSync(script, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const previous = process.env["SYPI_SUBAGENT_CMD"];
      process.env["SYPI_SUBAGENT_CMD"] = script;
      try {
        const handle = launchChild(
          {
            id: "a",
            name: "reviewer",
            // Far exceeds the OS pipe buffer, so it cannot flush into a dead child.
            task: "x".repeat(2_000_000),
            worktree: dir,
            status: "running",
            summary: "s",
            startedAt: 0,
          },
          CTRL_DEF,
        );
        // Resolves rather than throwing/rejecting: the swallowed EPIPE never
        // surfaces, and the process 'close' path still settles the wait.
        const outcome = await handle.wait;
        expect(outcome.ok).toBe(true); // the child's own `exit 0`
      } finally {
        if (previous === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
        else process.env["SYPI_SUBAGENT_CMD"] = previous;
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // The pid guard: a command that cannot spawn leaves child.pid undefined, so the
  // stdin write is skipped entirely (there is no live pipe). launchChild must
  // still return a handle whose wait settles via the process 'error' path.
  it("skips the stdin write and fails closed when the child never spawns", async () => {
    const previous = process.env["SYPI_SUBAGENT_CMD"];
    // A path that does not exist → spawn ENOENT → no pid, 'error' fires.
    process.env["SYPI_SUBAGENT_CMD"] = join(
      mkdtempSync(join(tmpdir(), "sypi-subagent-nospawn-")),
      "does-not-exist",
    );
    try {
      const handle = launchChild(
        {
          id: "a",
          name: "reviewer",
          task: "t",
          worktree: tmpdir(),
          status: "running",
          summary: "s",
          startedAt: 0,
        },
        CTRL_DEF,
      );
      const outcome = await handle.wait;
      expect(outcome.ok).toBe(false);
    } finally {
      if (previous === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
      else process.env["SYPI_SUBAGENT_CMD"] = previous;
    }
  });
});

// ── worktree lifecycle — opt-in isolate, merge/prune, cancel-prune ────

function lifecycleDeps(): {
  deps: ManagerDeps;
  merges: string[];
  prunes: string[];
  finish: (ok: boolean) => void;
  mergeResult: { value: MergeResult };
} {
  const merges: string[] = [];
  const prunes: string[] = [];
  let resolveWait: (value: { ok: boolean }) => void = noopResolve;
  const mergeResult: { value: MergeResult } = { value: { ok: true } };
  const deps: ManagerDeps = {
    repoRoot: "/repo",
    worktreeRoot: "/repo/.wt",
    git: async () => {},
    launch: (): AgentHandle => ({
      wait: new Promise((resolve) => {
        resolveWait = resolve;
      }),
      cancel: () => {},
    }),
    summarize: async () => "working",
    now: () => 0,
    idFor: (ordinal) => `agent-${ordinal + 1}`,
    token: () => "tok",
    mergeWorktree: async (record) => {
      merges.push(record.id);
      return mergeResult.value;
    },
    pruneWorktree: async (record) => {
      prunes.push(record.id);
    },
    onChange: () => {},
  };
  return { deps, merges, prunes, finish: (ok) => resolveWait({ ok }), mergeResult };
}

describe("subagents worktree lifecycle", () => {
  it("cancel prunes an isolated worktree immediately; leaves an in-place agent alone", async () => {
    const iso = lifecycleDeps();
    const isoM = new AgentManager(iso.deps);
    await isoM.spawn(parseAgentDef(DEF_MD, "reviewer"), "t", { worktree: true });
    isoM.cancel("agent-1");
    iso.finish(false); // the killed child settles as failed
    await tick();
    expect(iso.prunes).toEqual(["agent-1"]);

    const inplace = lifecycleDeps();
    const inM = new AgentManager(inplace.deps);
    await inM.spawn(parseAgentDef(DEF_MD, "reviewer"), "t"); // in place
    inM.cancel("agent-1");
    inplace.finish(false);
    await tick();
    expect(inplace.prunes).toEqual([]); // nothing to prune
  });

  it("merge folds a finished isolated agent in, prunes, and drops the record", async () => {
    const f = lifecycleDeps();
    const m = new AgentManager(f.deps);
    await m.spawn(parseAgentDef(DEF_MD, "reviewer"), "t", { worktree: true });
    f.finish(true);
    await tick();
    const result = await m.merge("agent-1");
    expect(result.ok).toBe(true);
    expect(f.merges).toEqual(["agent-1"]);
    expect(f.prunes).toEqual(["agent-1"]);
    expect(m.status("agent-1")).toBeUndefined();
  });

  it("merge is refused while running, and for an in-place agent", async () => {
    const running = lifecycleDeps();
    const rM = new AgentManager(running.deps);
    await rM.spawn(parseAgentDef(DEF_MD, "reviewer"), "t", { worktree: true });
    const stillRunning = await rM.merge("agent-1");
    expect(stillRunning.ok).toBe(false);
    expect(stillRunning.reason).toContain("still running");
    expect(running.merges).toEqual([]);

    const inplace = lifecycleDeps();
    const iM = new AgentManager(inplace.deps);
    await iM.spawn(parseAgentDef(DEF_MD, "reviewer"), "t");
    inplace.finish(true);
    await tick();
    const nothing = await iM.merge("agent-1");
    expect(nothing.ok).toBe(false);
    expect(nothing.reason).toContain("in place");
  });

  it("a merge conflict keeps the worktree AND the record (never a half-merge)", async () => {
    const f = lifecycleDeps();
    f.mergeResult.value = { ok: false, reason: "merge conflict — resolve in the worktree" };
    const m = new AgentManager(f.deps);
    await m.spawn(parseAgentDef(DEF_MD, "reviewer"), "t", { worktree: true });
    f.finish(true);
    await tick();
    const result = await m.merge("agent-1");
    expect(result.ok).toBe(false);
    expect(f.prunes).toEqual([]); // not pruned on conflict
    expect(m.status("agent-1")).toBeDefined(); // record kept for resolution
  });

  it("prune discards a finished isolated worktree; shutdown stops + prunes everything", async () => {
    const pruneFake = lifecycleDeps();
    const pM = new AgentManager(pruneFake.deps);
    await pM.spawn(parseAgentDef(DEF_MD, "reviewer"), "t", { worktree: true });
    pruneFake.finish(true);
    await tick();
    const result = await pM.prune("agent-1");
    expect(result.ok).toBe(true);
    expect(pruneFake.prunes).toEqual(["agent-1"]);
    expect(pM.status("agent-1")).toBeUndefined();

    const shut = lifecycleDeps();
    const sM = new AgentManager(shut.deps);
    await sM.spawn(parseAgentDef(DEF_MD, "reviewer"), "t", { worktree: true });
    await sM.shutdown();
    expect(shut.prunes).toEqual(["agent-1"]);
  });
});

// ── the REAL git merge/prune mechanics (unit fakes can't exercise git) ──

function runGit(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

function initRepo(prefix: string): { repo: string; git: (args: string[], cwd: string) => void } {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  runGit(["init", "-q"], repo);
  runGit(["config", "user.email", "t@example.com"], repo);
  runGit(["config", "user.name", "sypi test"], repo);
  runGit(["config", "commit.gpgsign", "false"], repo);
  return { repo, git: runGit };
}

function isolatedRecord(worktree: string): AgentRecord {
  return {
    id: "agent-1",
    name: "reviewer",
    task: "t",
    worktree,
    isolated: true,
    status: "done",
    summary: "s",
    startedAt: 0,
  };
}

describe("subagents worktree merge/prune — real git", () => {
  it(
    "merges a worktree's edits (modified + new file) into the working tree, then prunes",
    { timeout: 60000 },
    async () => {
      const { repo, git } = initRepo("sypi-wt-merge-");
      try {
        writeFileSync(join(repo, "a.txt"), "base\n");
        git(["add", "-A"], repo);
        git(["commit", "-qm", "base"], repo);

        mkdirSync(join(repo, ".wt"), { recursive: true });
        const wt = join(repo, ".wt", "agent-1-xyz");
        git(["worktree", "add", "--detach", wt], repo);
        // The agent edits an existing file and adds a new one, in its worktree.
        writeFileSync(join(wt, "a.txt"), "base\nagent edit\n");
        writeFileSync(join(wt, "b.txt"), "new file\n");

        const record = isolatedRecord(wt);
        const result = await mergeWorktreeReal(record, repo);
        expect(result.ok).toBe(true);
        expect(result.noop).toBeUndefined(); // a real merge is never a no-op
        // Both edits landed in the MAIN working tree.
        expect(readFileSync(join(repo, "a.txt"), "utf8")).toContain("agent edit");
        expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("new file\n");

        await pruneWorktreeReal(record, repo);
        expect(existsSync(wt)).toBe(false); // worktree removed
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  it(
    "reports a conflict and leaves the working tree untouched (no half-merge)",
    { timeout: 60000 },
    async () => {
      const { repo, git } = initRepo("sypi-wt-conflict-");
      try {
        writeFileSync(join(repo, "a.txt"), "line1\nline2\nline3\n");
        git(["add", "-A"], repo);
        git(["commit", "-qm", "base"], repo);

        mkdirSync(join(repo, ".wt"), { recursive: true });
        const wt = join(repo, ".wt", "agent-1-xyz");
        git(["worktree", "add", "--detach", wt], repo);
        writeFileSync(join(wt, "a.txt"), "line1\nWORKTREE\nline3\n");
        // The main tree diverges on the SAME line, so the patch cannot apply.
        writeFileSync(join(repo, "a.txt"), "line1\nMAIN\nline3\n");

        const record = isolatedRecord(wt);
        const result = await mergeWorktreeReal(record, repo);
        expect(result.ok).toBe(false);
        expect(result.reason).toContain("conflict");
        // Atomic: the main working tree still has its own edit, no merge markers.
        expect(readFileSync(join(repo, "a.txt"), "utf8")).toContain("MAIN");
        expect(readFileSync(join(repo, "a.txt"), "utf8")).not.toContain("WORKTREE");
        await pruneWorktreeReal(record, repo);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  it("a no-change agent merges as a clean no-op", { timeout: 60000 }, async () => {
    const { repo, git } = initRepo("sypi-wt-noop-");
    try {
      writeFileSync(join(repo, "a.txt"), "base\n");
      git(["add", "-A"], repo);
      git(["commit", "-qm", "base"], repo);
      mkdirSync(join(repo, ".wt"), { recursive: true });
      const wt = join(repo, ".wt", "agent-1-xyz");
      git(["worktree", "add", "--detach", wt], repo);
      // No edits in the worktree.
      const result = await mergeWorktreeReal(isolatedRecord(wt), repo);
      expect(result.ok).toBe(true);
      // the empty patch is reported honestly, never as a real merge.
      expect(result.noop).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it(
    "strips a committed node_modules symlink so the merge keeps the real deps",
    { timeout: 60000 },
    async () => {
      const { repo, git } = initRepo("sypi-wt-nm-");
      try {
        // The main tree's REAL deps, plus the trailing-slash gitignore form that
        // (per the clobber) matches the DIRECTORY but not a symlink of the name.
        mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
        writeFileSync(join(repo, "node_modules", ".bin", "tsc"), "#!/bin/sh\n");
        writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
        writeFileSync(join(repo, "a.txt"), "base\n");
        git(["add", "-A"], repo);
        git(["commit", "-qm", "base"], repo);

        mkdirSync(join(repo, ".wt"), { recursive: true });
        const wt = join(repo, ".wt", "agent-1-xyz");
        git(["worktree", "add", "--detach", wt], repo);
        // The child does real work AND symlinks node_modules back to the main
        // tree to run its tooling — the symlink `git add -A` stages.
        writeFileSync(join(wt, "a.txt"), "base\nagent edit\n");
        symlinkSync(join(repo, "node_modules"), join(wt, "node_modules"));

        const result = await mergeWorktreeReal(isolatedRecord(wt), repo);
        expect(result.ok).toBe(true);
        expect(result.noop).toBeUndefined(); // the real edit still merges
        expect(readFileSync(join(repo, "a.txt"), "utf8")).toContain("agent edit");
        // The clobber would replace the main dir with a symlink and delete the
        // deps; the strip keeps node_modules a real directory with its bin intact.
        expect(lstatSync(join(repo, "node_modules")).isSymbolicLink()).toBe(false);
        expect(existsSync(join(repo, "node_modules", ".bin", "tsc"))).toBe(true);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    },
  );
});

// ── delegate gate verified over the real bundled roster ─────────────

/** The child's tool allowlist from its argv: the value after `--tools`, split. */
function toolsOf(args: readonly string[]): string[] {
  const at = args.indexOf("--tools");
  if (at === -1 || args[at + 1] === undefined) return [];
  return (args[at + 1] ?? "").split(",");
}

describe("delegate gate over the real roster", () => {
  it("general: no delegate, broad allowlist but no agent tool (still spawn-gated)", () => {
    createHarness();
    const defs = rosterAgentDefs();
    const general = defs.get("general") as AgentDef;
    expect(general).toBeDefined();
    expect(general.delegate).not.toBe(true); // undefined or false — gated either way
    // The everyday driver: a per-profile tools MAP resolved at spawn.
    // No profile → base (local set, no work integrations).
    expect(toolsOf(childArgs(general))).toEqual([
      "read",
      "grep",
      "find",
      "ls",
      "bash",
      "edit",
      "write",
      "web",
      "tasks",
      "code_intel",
      "codegraph",
      "ast_edit",
      "memory",
      "scratch",
      "apply_patch",
    ]);
    // Focused profile adds the work integrations (atlassian, mysql, swagger, netpeek).
    expect(toolsOf(childArgs(general, "focused"))).toEqual([
      "read",
      "grep",
      "find",
      "ls",
      "bash",
      "edit",
      "write",
      "web",
      "tasks",
      "code_intel",
      "codegraph",
      "ast_edit",
      "memory",
      "scratch",
      "apply_patch",
      "atlassian",
      "mysql",
      "swagger",
      "netpeek",
    ]);
    // Delegation stays gated — `agent` never survives in a non-delegate allowlist.
    expect(toolsOf(childArgs(general, "focused"))).not.toContain("agent");
  });

  it("orchestrator: delegate === true and agent survives in its allowlist", () => {
    createHarness();
    const defs = rosterAgentDefs();
    const orchestrator = defs.get("orchestrator") as AgentDef;
    expect(orchestrator).toBeDefined();
    expect(orchestrator.delegate).toBe(true);
    // The agent tool survives in its allowlist — it can actually spawn.
    expect(toolsOf(childArgs(orchestrator))).toContain("agent");
  });

  it("every bundled role gets an explicit allowlist; only orchestrator's carries agent", () => {
    createHarness();
    const defs = rosterAgentDefs();
    for (const id of ROLE_IDS) {
      const def = defs.get(id) as AgentDef;
      expect(def).toBeDefined();
      const args = childArgs(def);
      expect(args).not.toContain("--exclude-tools"); // allowlist-only, never a denylist
      const tools = toolsOf(args);
      expect(tools.length).toBeGreaterThan(0); // --tools always present
      expect(tools.includes("agent")).toBe(id === "orchestrator");
    }
  });
});

// ── result capture, live summary, merge honesty, become allowlist ─────

describe("subagents allowedToolsFor", () => {
  it("shares childArgs semantics: declared list, default fallback, delegate gate", () => {
    // Declared tools pass through untouched.
    expect(
      allowedToolsFor({ name: "x", description: "", prompt: "p", tools: ["read", "edit"] }),
    ).toEqual(["read", "edit"]);
    // No tools (or an empty list): the read-only default, never the full set.
    expect(allowedToolsFor({ name: "x", description: "", prompt: "p" })).toEqual([
      "read",
      "grep",
      "find",
      "ls",
    ]);
    expect(allowedToolsFor({ name: "x", description: "", prompt: "p", tools: [] })).toEqual([
      "read",
      "grep",
      "find",
      "ls",
    ]);
    // agent survives only under delegate: true.
    expect(
      allowedToolsFor({
        name: "x",
        description: "",
        prompt: "p",
        delegate: true,
        tools: ["read", "agent"],
      }),
    ).toEqual(["read", "agent"]);
    expect(
      allowedToolsFor({ name: "x", description: "", prompt: "p", tools: ["agent", "read"] }),
    ).toEqual(["read"]);
    // Stripping the only entry falls back to the default set, never empty.
    expect(allowedToolsFor({ name: "x", description: "", prompt: "p", tools: ["agent"] })).toEqual([
      "read",
      "grep",
      "find",
      "ls",
    ]);
    // childArgs rides the same helper — the argv allowlist can never diverge.
    const def: AgentDef = { name: "x", description: "", prompt: "p", tools: ["agent", "read"] };
    expect(childArgs(def)).toEqual(["--tools", allowedToolsFor(def).join(",")]);
  });
});

describe("subagents final-answer capture", () => {
  it("extractAssistantText joins text blocks and ignores non-answer shapes", () => {
    expect(
      extractAssistantText(
        '{"type":"message_end","message":{"role":"assistant","content":' +
          '[{"type":"text","text":"a"},{"type":"toolCall","name":"read"},{"type":"text","text":"b"}]}}',
      ),
    ).toBe("a\nb");
    expect(extractAssistantText('{"type":"session","version":3,"id":"x"}')).toBeUndefined();
    expect(extractAssistantText("not json")).toBeUndefined();
    expect(extractAssistantText("")).toBeUndefined();
    // A tool-call-only assistant message carries no answer text.
    expect(
      extractAssistantText(
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"toolCall","name":"read"}]}}',
      ),
    ).toBeUndefined();
  });

  // Spawns a real OS child; generous ceiling absorbs worst-case scheduler
  // starvation under the full parallel suite (the work itself is sub-second).
  it(
    "captures the LAST assistant text from the child's JSON stream",
    { timeout: 60000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "sypi-subagent-result-"));
      const emitted = [
        '{"type":"session","version":3,"id":"x","cwd":"/"}',
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"working on it"}]}}',
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"toolCall","id":"t1","name":"read","arguments":{"path":"a.ts"}}]}}',
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"FINAL: the answer is 42"}]}}',
        '{"type":"agent_end","messages":[]}',
      ];
      const script = join(dir, "emit.sh");
      const body = emitted.map((line) => `printf '%s\\n' '${line}'`).join("\n");
      writeFileSync(script, `#!/bin/sh\ncat > /dev/null\n${body}\n`, { mode: 0o755 });
      const previous = process.env["SYPI_SUBAGENT_CMD"];
      process.env["SYPI_SUBAGENT_CMD"] = script;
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
        );
        const outcome = await handle.wait;
        expect(outcome.ok).toBe(true);
        expect(outcome.result).toBe("FINAL: the answer is 42");
      } finally {
        if (previous === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
        else process.env["SYPI_SUBAGENT_CMD"] = previous;
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  function resultWiring(result: string): SubagentWiring {
    return {
      loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
      managerFor: (cwd, onPill) =>
        new AgentManager({
          repoRoot: cwd,
          worktreeRoot: `${cwd}/.wt`,
          git: async () => {},
          launch: () => ({ wait: Promise.resolve({ ok: true, result }), cancel: () => {} }),
          summarize: async () => "working",
          now: () => 0,
          idFor: (ordinal) => `agent-${ordinal + 1}`,
          onChange: (records) => onPill(renderPill(records)),
        }),
    };
  }

  it("op:status of a done agent returns the full result; op:list hints at it", async () => {
    const h = createHarness();
    registerSubagents(h.pi, resultWiring("Fixed the bug in manager.ts\nDetails follow here."));
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    await tick();
    const status = await h.callTool("agent", { op: "status", id: "agent-1" });
    expect(status.content[0]?.text).toContain("[done]");
    expect(status.content[0]?.text).toContain("--- result ---");
    expect(status.content[0]?.text).toContain("Fixed the bug in manager.ts\nDetails follow here.");
    const list = await h.callTool("agent", { op: "list" });
    expect(list.content[0]?.text).toContain("(op:status agent-1 for result)");
  });
});

describe("subagents live summary", () => {
  it("tail lines drive the rolling summary off 'starting' (truncated)", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    const record = await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "t");
    expect(record.summary).toBe("starting");
    manager.appendTail("agent-1", ["reading manager.ts"]);
    expect(manager.status("agent-1")?.summary).toBe("reading manager.ts");
    manager.appendTail("agent-1", ["x".repeat(80)]);
    const summary = manager.status("agent-1")?.summary ?? "";
    expect(summary.length).toBe(48);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("counts bulleted tail lines as tool calls, ignoring plain text lines", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "t");
    expect(manager.status("agent-1")?.toolCalls ?? 0).toBe(0);
    manager.appendTail("agent-1", [`${TAIL_BULLET} Read manager.ts`, "some assistant text"]);
    manager.appendTail("agent-1", [`${TAIL_BULLET} Edit widget.ts`]);
    expect(manager.status("agent-1")?.toolCalls).toBe(2);
  });

  it("finish stores the result and summarizes its first line", async () => {
    const deps: ManagerDeps = {
      repoRoot: "/repo",
      worktreeRoot: "/repo/.wt",
      git: async () => {},
      launch: () => ({
        wait: Promise.resolve({ ok: true, result: "Renamed the flag everywhere\nfull detail" }),
        cancel: () => {},
      }),
      summarize: async () => "working",
      now: () => 0,
      idFor: (ordinal) => `agent-${ordinal + 1}`,
      onChange: () => {},
    };
    const manager = new AgentManager(deps);
    await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "t");
    await tick();
    const record = manager.status("agent-1");
    expect(record?.status).toBe("done");
    expect(record?.result).toBe("Renamed the flag everywhere\nfull detail");
    expect(record?.summary).toBe("Renamed the flag everywhere");
  });
});

describe("subagents merge no-op honesty", () => {
  it("says nothing-to-merge for an empty patch, still pruning the worktree", async () => {
    const h = createHarness();
    const prunes: string[] = [];
    const wiring: SubagentWiring = {
      loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
      managerFor: (cwd, onPill) =>
        new AgentManager({
          repoRoot: cwd,
          worktreeRoot: `${cwd}/.wt`,
          git: async () => {},
          launch: () => ({ wait: Promise.resolve({ ok: true }), cancel: () => {} }),
          summarize: async () => "working",
          now: () => 0,
          idFor: (ordinal) => `agent-${ordinal + 1}`,
          mergeWorktree: async () => ({ ok: true, noop: true }),
          pruneWorktree: async (record) => {
            prunes.push(record.id);
          },
          onChange: (records) => onPill(renderPill(records)),
        }),
    };
    registerSubagents(h.pi, wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t", worktree: true });
    await tick();
    const merged = await h.callTool("agent", { op: "merge", id: "agent-1" });
    expect(merged.isError).toBeFalsy();
    expect(merged.content[0]?.text).toBe(
      "agent-1 made no changes — nothing to merge (worktree pruned)",
    );
    expect(prunes).toEqual(["agent-1"]); // pruning behavior unchanged
  });
});

/** The harness pi with setActiveTools captured (the harness stub is a no-op). */
function toolCapturePi(h: Harness, calls: string[][]): ExtensionAPI {
  return {
    ...h.pi,
    setActiveTools: (names: string[]): void => {
      calls.push(names);
    },
  };
}

describe("subagents become applies the tool allowlist", () => {
  const QUICK_MD = "---\nname: quick\ndescription: small edits\ntools: [read, edit]\n---\none edit";
  const ORCH_MD =
    "---\nname: orchestrator\ndescription: leads\ndelegate: true\ntools: [read, agent]\n---\nlead";

  function becomeWiring(): SubagentWiring {
    return {
      ...testWiring(),
      loadDefs: () =>
        new Map([
          ["quick", parseAgentDef(QUICK_MD, "quick")],
          ["orchestrator", parseAgentDef(ORCH_MD, "orchestrator")],
        ]),
    };
  }

  it("become quick restricts the live session to the def's tools and notifies", async () => {
    const h = createHarness();
    const calls: string[][] = [];
    registerSubagents(toolCapturePi(h, calls), becomeWiring());
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "use", name: "quick" }));
    expect(calls).toEqual([["read", "edit"]]);
    expect(
      h.notifications.some((n) => n.message === "persona quick: tools restricted to read, edit"),
    ).toBe(true);
  });

  it("become orchestrator (delegate) keeps the agent tool active", async () => {
    const h = createHarness();
    const calls: string[][] = [];
    registerSubagents(toolCapturePi(h, calls), becomeWiring());
    await h.commands
      .get("agents")
      ?.handler("", pickerCtx(h, { kind: "use", name: "orchestrator" }));
    expect(calls).toEqual([["read", "agent"]]);
  });

  it("op:spawn fails with a friendly error after becoming a non-delegate persona", async () => {
    const h = createHarness();
    const calls: string[][] = [];
    registerSubagents(toolCapturePi(h, calls), becomeWiring());
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "use", name: "quick" }));
    const result = await h.callTool("agent", { op: "spawn", name: "quick", task: "t" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "persona 'quick' cannot spawn subagents — its tools: read, edit",
    );
  });

  it("spawns freely with no become at all, and after becoming the orchestrator", async () => {
    const h = createHarness();
    const calls: string[][] = [];
    registerSubagents(toolCapturePi(h, calls), becomeWiring());
    // Never become'd: the default main session spawns as today.
    const plain = await h.callTool("agent", { op: "spawn", name: "quick", task: "t" });
    expect(plain.isError).toBeFalsy();
    await h.commands
      .get("agents")
      ?.handler("", pickerCtx(h, { kind: "use", name: "orchestrator" }));
    const delegated = await h.callTool("agent", { op: "spawn", name: "quick", task: "t2" });
    expect(delegated.isError).toBeFalsy();
  });

  it("session_start clears the become restriction gate", async () => {
    const h = createHarness();
    const calls: string[][] = [];
    registerSubagents(toolCapturePi(h, calls), becomeWiring());
    await h.commands.get("agents")?.handler("", pickerCtx(h, { kind: "use", name: "quick" }));
    await h.emit("session_start", { type: "session_start", reason: "new" });
    const result = await h.callTool("agent", { op: "spawn", name: "quick", task: "t" });
    expect(result.isError).toBeFalsy();
  });
});

// ── lifecycle note cards in the chat transcript ───────────────────────

/** Cards captured off the fake pi's appendEntry — no live UI involved. */
function cardsOf(h: Harness): AgentCard[] {
  return h.entries
    .filter((e) => e.customType === CARD_ENTRY)
    .map((e) => validateCard(e.data))
    .filter((card): card is AgentCard => card !== undefined);
}

/** Wiring that finishes a child with `outcome` and wires the onFinish hook the
 *  way realWiring does (the done card fires when the launch wait resolves). */
function cardWiring(outcome: { ok: boolean; result?: string; tokens?: number }): SubagentWiring {
  return {
    loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
    managerFor: (cwd, onPill, _report, hooks) =>
      new AgentManager({
        repoRoot: cwd,
        worktreeRoot: `${cwd}/.wt`,
        git: async () => {},
        launch: (record) => {
          const wait = Promise.resolve(outcome);
          const finished = hooks?.onFinish;
          if (finished !== undefined) {
            void wait.then((o) => finished(record, o));
          }
          return { wait, cancel: () => {} };
        },
        summarize: async () => "working",
        now: () => 0,
        idFor: (ordinal) => `agent-${ordinal + 1}`,
        mergeWorktree: async () => ({ ok: true }),
        pruneWorktree: async () => {},
        onChange: (records) => onPill(renderPill(records)),
      }),
  };
}

describe("subagents lifecycle cards", () => {
  it("emits NO card on op:spawn — the live widget shows spawns", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "review diff\nmore detail" });
    // A card lands only when the agent settles, never on spawn — no transcript spam.
    expect(cardsOf(h)).toEqual([]);
    expect(h.sentMessages).toEqual([]);
  });

  it("emits a done card carrying the FULL result and token count", async () => {
    const h = createHarness();
    registerSubagents(
      h.pi,
      cardWiring({
        ok: true,
        result: "Renamed newToken → mintToken (manager.ts, 3 sites).\nTests green.",
        tokens: 8_100,
      }),
    );
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "rename" });
    await tick();
    const done = cardsOf(h).find((card) => card.kind === "done");
    // The whole answer is stored (not just the first line) so ctrl+o can expand it.
    expect(done).toMatchObject({
      kind: "done",
      id: "agent-1",
      name: "reviewer",
      ok: true,
      result: "Renamed newToken → mintToken (manager.ts, 3 sites).\nTests green.",
      tokens: 8_100,
    });
    expect(h.sentMessages).toEqual([]);
  });

  it("emits a failed done card when the child exits non-zero", async () => {
    const h = createHarness();
    registerSubagents(h.pi, cardWiring({ ok: false }));
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    await tick();
    expect(cardsOf(h).find((card) => card.kind === "done")).toMatchObject({
      kind: "done",
      ok: false,
    });
  });

  it("emits a blocked card when a child's ask escalates to the owner", async () => {
    const h = createHarness();
    let hooks: SubagentControlHooks | undefined;
    const wiring: SubagentWiring = {
      loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
      managerFor: (cwd, onPill, _report, captured) => {
        hooks = captured;
        return new AgentManager({
          repoRoot: cwd,
          worktreeRoot: `${cwd}/.wt`,
          git: async () => {},
          launch: () => ({ wait: new Promise(() => {}), cancel: () => {} }),
          summarize: async () => "working",
          now: () => 0,
          idFor: (ordinal) => `agent-${ordinal + 1}`,
          onChange: (records) => onPill(renderPill(records)),
        });
      },
    };
    registerSubagents(h.pi, wiring);
    await h.callTool("agent", { op: "list" }); // materializes the manager + hooks
    if (hooks === undefined) throw new Error("managerFor never received control hooks");
    h.queueSelect("allow once");
    await hooks.onPermissionRequest(
      {
        id: "agent-1",
        name: "reviewer",
        task: "t",
        worktree: "w",
        status: "needs-approval",
        summary: "s",
        startedAt: 0,
      },
      { tool: "bash", command: "rm -rf build" },
    );
    expect(cardsOf(h).find((card) => card.kind === "blocked")).toMatchObject({
      kind: "blocked",
      id: "agent-1",
      name: "reviewer",
      query: "`rm -rf build`",
    });
    expect(h.sentMessages).toEqual([]);
  });

  it("emits merged and no-op cards from op:merge", async () => {
    for (const noop of [false, true]) {
      const h = createHarness();
      const wiring: SubagentWiring = {
        loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
        managerFor: (cwd, onPill) =>
          new AgentManager({
            repoRoot: cwd,
            worktreeRoot: `${cwd}/.wt`,
            git: async () => {},
            launch: () => ({ wait: Promise.resolve({ ok: true }), cancel: () => {} }),
            summarize: async () => "working",
            now: () => 0,
            idFor: (ordinal) => `agent-${ordinal + 1}`,
            mergeWorktree: async () => ({ ok: true, ...(noop ? { noop: true } : {}) }),
            pruneWorktree: async () => {},
            onChange: (records) => onPill(renderPill(records)),
          }),
      };
      registerSubagents(h.pi, wiring);
      await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t", worktree: true });
      await tick();
      await h.callTool("agent", { op: "merge", id: "agent-1" });
      expect(cardsOf(h).find((card) => card.kind === "merged")).toEqual({
        kind: "merged",
        id: "agent-1",
        name: "reviewer",
        noop,
      });
      expect(h.sentMessages).toEqual([]);
    }
  });
});

const plainFg: Fg = (_color, text) => text;

describe("subagents card rendering", () => {
  it("renders the collapsed done card: glyph header, first result line, ctrl+o + merge hints", () => {
    const rows = renderCard(
      {
        kind: "done",
        id: "agent-3",
        name: "quick",
        ok: true,
        elapsedMs: 42_000,
        result: "Renamed newToken → mintToken (manager.ts, 3 sites).\nAll tests pass.",
        tokens: 8_100,
        isolated: true,
      },
      80,
      plainFg,
    );
    const text = rows.join("\n");
    expect(text).toContain("subagent quick (agent-3) · done in 42s · 8.1k tok");
    // Collapsed shows only the FIRST line of the result.
    expect(text).toContain("Renamed newToken → mintToken (manager.ts, 3 sites).");
    expect(text).not.toContain("All tests pass.");
    // ctrl+o is the inline reading path; merge hint survives for isolated agents.
    expect(text).toContain("ctrl+o expand");
    expect(text).toContain("op:merge agent-3 — fold in");
    expect(rows[0]?.startsWith("╭")).toBe(true);
    expect(rows.at(-1)?.startsWith("╰")).toBe(true);
    // Every row is exactly the target width — the frame can never wrap.
    for (const row of rows) expect(visibleWidth(row)).toBe(80);
  });

  it("expands the done card to the FULL wrapped answer on ctrl+o", () => {
    const result = [
      "Renamed newToken → mintToken (manager.ts, 3 sites).",
      "",
      "Also updated the caller in index.ts and refreshed the snapshot tests so",
      "the whole suite stays green.",
    ].join("\n");
    const rows = renderCard(
      { kind: "done", id: "agent-3", name: "quick", ok: true, elapsedMs: 42_000, result },
      80,
      plainFg,
      true,
    );
    const text = rows.join("\n");
    // The whole answer is visible, not just the first line.
    expect(text).toContain("Renamed newToken → mintToken (manager.ts, 3 sites).");
    expect(text).toContain("the whole suite stays green.");
    expect(text).toContain("ctrl+o collapse");
    for (const row of rows) expect(visibleWidth(row)).toBe(80);
  });

  it("keeps every row within a narrow width, hard-wrapping the expanded body", () => {
    const rows = renderCard(
      {
        kind: "done",
        id: "agent-1",
        name: "bulk",
        ok: true,
        elapsedMs: 1_000,
        result: "x".repeat(200),
      },
      30,
      plainFg,
      true,
    );
    for (const row of rows) expect(visibleWidth(row)).toBe(30);
    // The 200-char token is spread across body rows, never truncated to one "…".
    expect(rows.length).toBeGreaterThan(3);
  });

  it("labels blocked and merge no-op cards", () => {
    const blocked = renderCard(
      { kind: "blocked", id: "agent-2", name: "execution", query: "`rm -rf build`" },
      60,
      plainFg,
    ).join("\n");
    expect(blocked).toContain("needs approval");
    expect(blocked).toContain("`rm -rf build`");
    const noop = renderCard(
      { kind: "merged", id: "agent-2", name: "execution", noop: true },
      60,
      plainFg,
    ).join("\n");
    expect(noop).toContain("merge no-op");
    expect(noop).toContain("nothing to merge");
  });

  it("formats token counts compactly", () => {
    expect(formatTokens(614)).toBe("614 tok");
    expect(formatTokens(8_100)).toBe("8.1k tok");
    expect(formatTokens(2_300_000)).toBe("2.3M tok");
  });

  it("gates card data from disk through the schema", () => {
    expect(validateCard({ kind: "merged", id: "a", name: "n", noop: false })).toBeDefined();
    // The retired spawn card no longer validates — an old session's
    // persisted spawn entry simply stops rendering.
    expect(validateCard({ kind: "spawned", id: "a", name: "n", task: "t" })).toBeUndefined();
    expect(validateCard({ kind: "done", id: "a" })).toBeUndefined();
    expect(validateCard("junk")).toBeUndefined();
  });
});

// ── addendum: stale roster overrides must keep the repo-owned delegate gate ──

describe("subagents roster override keeps delegate (loadAllDefs)", () => {
  it("re-applies delegate:true to a roster role override that omits it", () => {
    const h = createHarness();
    mkdirSync(rosterDir(), { recursive: true });
    writeFileSync(
      join(rosterDir(), "orchestrator.md"),
      "---\nname: orchestrator\ndescription: mine\ntools: read, agent\n---\nlead",
    );
    const def = loadAllDefs(h.cwd).get("orchestrator");
    expect(def?.delegate).toBe(true);
    expect(def?.description).toBe("mine"); // the override still wins elsewhere
  });

  it("honors an explicit delegate:false revocation in an override", () => {
    const h = createHarness();
    mkdirSync(rosterDir(), { recursive: true });
    writeFileSync(
      join(rosterDir(), "orchestrator.md"),
      "---\nname: orchestrator\ndescription: d\ndelegate: false\n---\nlead",
    );
    expect(loadAllDefs(h.cwd).get("orchestrator")?.delegate).toBe(false);
  });

  it("never grants delegate to a non-roster def", () => {
    const h = createHarness();
    mkdirSync(rosterDir(), { recursive: true });
    writeFileSync(join(rosterDir(), "helper.md"), "---\nname: helper\ndescription: d\n---\nhelp");
    expect(loadAllDefs(h.cwd).get("helper")?.delegate).toBeUndefined();
  });
});

// ── a dying child says WHY (no more empty failed card) ────────────────

describe("subagents child failure reason", () => {
  it("names exit code + stderr tail, with a fixed note when stderr is silent", () => {
    expect(childFailureReason(1, null, "boom: model not authed\n")).toBe(
      "exit 1 — boom: model not authed",
    );
    // An empty stderr never leaves a blank body — a fixed startup note stands in.
    expect(childFailureReason(1, null, "   ")).toBe("exit 1 — (no output — child died at startup)");
    // Killed by signal (no exit code) reads the signal instead.
    expect(childFailureReason(null, "SIGKILL", "")).toBe(
      "killed (SIGKILL) — (no output — child died at startup)",
    );
  });

  // Spawns a real OS child; generous ceiling absorbs worst-case scheduler
  // starvation under the full parallel suite (the work itself is sub-second).
  it(
    "a child that dies non-zero carries its exit code + stderr tail as the result",
    { timeout: 60000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "sypi-subagent-stderr-"));
      const script = join(dir, "die.sh");
      // Drain stdin, write a diagnostic to stderr, exit non-zero — the startup
      // death the live orchestrator saw, now with a captured reason.
      writeFileSync(
        script,
        "#!/bin/sh\ncat > /dev/null\nprintf 'no available provider: not-authed\\n' 1>&2\nexit 7\n",
        { mode: 0o755 },
      );
      const previous = process.env["SYPI_SUBAGENT_CMD"];
      process.env["SYPI_SUBAGENT_CMD"] = script;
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
        );
        const outcome = await handle.wait;
        expect(outcome.ok).toBe(false);
        expect(outcome.result).toBe("exit 7 — no available provider: not-authed");
      } finally {
        if (previous === undefined) delete process.env["SYPI_SUBAGENT_CMD"];
        else process.env["SYPI_SUBAGENT_CMD"] = previous;
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("surfaces the reason through op:status and a NON-empty failed card", async () => {
    const h = createHarness();
    // A child that died at startup: ok:false with the synthesized reason as result.
    registerSubagents(h.pi, cardWiring({ ok: false, result: "exit 1 — engine unavailable" }));
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    await tick();
    // op:status serves the reason verbatim — never a bare "[failed]" with no why.
    const status = await h.callTool("agent", { op: "status", id: "agent-1" });
    expect(status.content[0]?.text).toContain("[failed]");
    expect(status.content[0]?.text).toContain("exit 1 — engine unavailable");
    // The failed done card carries the reason, so its body is never an empty box.
    const done = cardsOf(h).find((card) => card.kind === "done");
    expect(done).toMatchObject({ kind: "done", ok: false, result: "exit 1 — engine unavailable" });
    const body = renderCard(done as AgentCard, 60, plainFg).join("\n");
    expect(body).toContain("engine unavailable");
  });

  it("surfaces an unresolvable provider chain as a spawn tool ERROR (pre-flight)", async () => {
    const h = createHarness();
    const def = rosterAgentDefs().get("codebase-search") as AgentDef;
    const wiring: SubagentWiring = {
      loadDefs: () => new Map([["codebase-search", def]]),
      // Nothing authed → the chain, the Claude collapse, and the OpenRouter
      // backstop all miss, so resolveDef returns the error string. The spawn path
      // must turn that into a tool error, never launch a child on a dead model.
      resolveDef: (d) =>
        resolveSpawnDef(d, {
          auth: {},
          routing: "openrouter-last",
          sessionProvider: "anthropic",
          now: NOW,
        }),
      managerFor: testWiring().managerFor,
    };
    registerSubagents(h.pi, wiring);
    const res = await h.callTool("agent", { op: "spawn", name: "codebase-search", task: "find x" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain('no available provider for agent "codebase-search"');
    expect(res.content[0]?.text).toContain("not-authed");
  });
});

// ── op:wait — block for a result instead of polling op:status ─────────

/** A wiring whose child settles on an external `finish` trigger, driving the
 *  onFinish card the way realWiring does (for the blocking op:wait path). */
function waitWiring(): {
  wiring: SubagentWiring;
  finish: (outcome: { ok: boolean; result?: string }) => void;
} {
  let resolveWait: (outcome: { ok: boolean; result?: string }) => void = noopResolve;
  const wiring: SubagentWiring = {
    loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
    managerFor: (cwd, onPill, _report, hooks) =>
      new AgentManager({
        repoRoot: cwd,
        worktreeRoot: `${cwd}/.wt`,
        git: async () => {},
        launch: (record) => {
          const wait = new Promise<{ ok: boolean; result?: string }>((resolve) => {
            resolveWait = resolve;
          });
          const finished = hooks?.onFinish;
          if (finished !== undefined) {
            void wait.then((outcome) => finished(record, outcome));
          }
          return { wait, cancel: () => {} };
        },
        summarize: async () => "working",
        now: () => 0,
        idFor: (ordinal) => `agent-${ordinal + 1}`,
        onChange: (records) => onPill(renderPill(records)),
      }),
  };
  return { wiring, finish: (outcome) => resolveWait(outcome) };
}

describe("subagents op:wait manager", () => {
  it("waitFor resolves immediately for an already-settled agent, carrying its result", async () => {
    const deps: ManagerDeps = {
      repoRoot: "/repo",
      worktreeRoot: "/repo/.wt",
      git: async () => {},
      launch: () => ({
        wait: Promise.resolve({ ok: true, result: "final answer" }),
        cancel: () => {},
      }),
      summarize: async () => "working",
      now: () => 0,
      idFor: (ordinal) => `agent-${ordinal + 1}`,
      onChange: () => {},
    };
    const manager = new AgentManager(deps);
    await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "t");
    await tick(); // let the settle land
    const record = await manager.waitFor("agent-1");
    expect(record?.status).toBe("done");
    expect(record?.result).toBe("final answer");
  });

  it("waitFor resolves when a still-running agent later settles", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "t");
    const pending = manager.waitFor("agent-1"); // registered while running
    fake.finish(true);
    const record = await pending;
    expect(record?.id).toBe("agent-1");
    expect(record?.status).toBe("done");
  });

  it("waitFor resolves undefined for an unknown id", async () => {
    const fake = fakeManagerDeps();
    const manager = new AgentManager(fake.deps);
    expect(await manager.waitFor("ghost")).toBeUndefined();
  });
});

describe("subagents waitForSettle", () => {
  const runningRecord: AgentRecord = {
    id: "agent-1",
    name: "reviewer",
    task: "t",
    worktree: "w",
    status: "running",
    summary: "working",
    startedAt: 0,
  };

  it("returns the settled record when the settle wins the race", async () => {
    const settled: AgentRecord = { ...runningRecord, status: "done", result: "done result" };
    const manager = { waitFor: () => Promise.resolve(settled), status: () => settled };
    expect(await waitForSettle(manager, "agent-1", 10_000)).toBe(settled);
  });

  it("returns the still-running record when the timeout fires first (hung child)", async () => {
    // waitFor never resolves — a hung child — so the timeout returns live status.
    const manager = {
      waitFor: () => new Promise<AgentRecord | undefined>(() => {}),
      status: () => runningRecord,
    };
    const out = await waitForSettle(manager, "agent-1", 20);
    expect(out?.status).toBe("running");
  });

  it("returns undefined for an unknown id", async () => {
    const manager = { waitFor: () => Promise.resolve(undefined), status: () => undefined };
    expect(await waitForSettle(manager, "ghost", 20)).toBeUndefined();
  });

  it("rejects when its caller cancels", async () => {
    const controller = new AbortController();
    const manager = {
      waitFor: () => new Promise<AgentRecord | undefined>(() => {}),
      status: () => runningRecord,
    };
    const pending = waitForSettle(manager, "agent-1", 10_000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow("Operation aborted");
  });
});

describe("subagents op:wait tool", () => {
  it("errors on a missing or unknown id", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    expect((await h.callTool("agent", { op: "wait" })).isError).toBe(true);
    expect((await h.callTool("agent", { op: "wait", id: "ghost" })).isError).toBe(true);
  });

  it("returns the full result once the agent is already settled (same shape as op:status)", async () => {
    const h = createHarness();
    registerSubagents(
      h.pi,
      cardWiring({ ok: true, result: "Done: fixed the flag\ndetails follow" }),
    );
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    await tick();
    const res = await h.callTool("agent", { op: "wait", id: "agent-1" });
    expect(res.content[0]?.text).toContain("[done]");
    expect(res.content[0]?.text).toContain("--- result ---");
    expect(res.content[0]?.text).toContain("Done: fixed the flag\ndetails follow");
    expect(res.details).toMatchObject({ op: "wait", id: "agent-1" });
  });

  it("blocks on a running agent, then returns its result when it settles", async () => {
    const h = createHarness();
    const w = waitWiring();
    registerSubagents(h.pi, w.wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    // op:wait is pending — the agent has not settled yet.
    const pending = h.callTool("agent", { op: "wait", id: "agent-1" });
    w.finish({ ok: true, result: "settled answer" });
    const res = await pending;
    expect(res.content[0]?.text).toContain("[done]");
    expect(res.content[0]?.text).toContain("settled answer");
  });
});

// ── the child prompt states its REAL tools, overriding stray notes ────

describe("subagents child prompt tool declaration", () => {
  it("declares the child's real allowlist and tells it to ignore other-tool notes", () => {
    const prompt = buildChildPrompt({
      name: "quick",
      description: "",
      prompt: "edit one line",
      tools: ["read", "edit"],
    });
    expect(prompt).toContain("AVAILABLE TOOLS");
    expect(prompt).toContain("read, edit");
    // The authoritative override that neutralizes an injected scratch/bash note.
    expect(prompt).toContain("ignore any workspace or context");
  });

  it("names a tool in the guidance ONLY when the allowlist grants it (conditional injection)", () => {
    // No bash in the allowlist → the injected block never mentions bash.
    const noBash = buildChildPrompt({
      name: "q",
      description: "",
      prompt: "do work",
      tools: ["read", "edit"],
    });
    expect(noBash).not.toContain("bash");
    // bash granted → it appears in the authoritative list.
    const withBash = buildChildPrompt({
      name: "e",
      description: "",
      prompt: "do work",
      tools: ["read", "edit", "bash"],
    });
    expect(withBash).toContain("bash");
  });

  it("resolves the declared allowlist against the active profile, matching --tools", () => {
    createHarness();
    const general = rosterAgentDefs().get("general") as AgentDef;
    // Trusted (default) profile → base list (no work integrations); focused → + atlassian.
    expect(buildChildPrompt(general, "trusted")).not.toContain("atlassian");
    expect(buildChildPrompt(general, "focused")).toContain("atlassian");
  });
});

// ── batch collision preview + ticket↔worktree binding ─────────────────

/** A minimal ordna-format task file; `files` becomes a frontmatter list scope. */
function taskMd(id: string, files: readonly string[], body = ""): string {
  const filesLine = files.length > 0 ? `files: [${files.join(", ")}]\n` : "";
  return (
    `---\nid: ${id}\ntitle: "${id}"\nstatus: doing\nassignee: null\n` +
    `priority: null\ntags: []\ndepends_on: []\n${filesLine}` +
    `created_at: 2026-07-19\nupdated_at: 2026-07-19\n---\n${body}\n`
  );
}

/** A throwaway bare-`tasks/` board dir seeded with the given files. */
function tempBoard(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-board-"));
  mkdirSync(join(root, "tasks"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(root, "tasks", name), content);
  }
  return root;
}

describe("subagents batch collision preview", () => {
  it("resolves a bare tasks/ board as the source (source-agnostic, no ordna needed)", () => {
    const root = tempBoard({ "T-1.md": taskMd("T-1", ["src/a.ts"]) });
    const source = resolveTaskSource(root);
    expect(source.dir).toBe(join(root, "tasks"));
    expect(source.statuses.at(-1)).toBe("done"); // terminal status for auto-close
    rmSync(root, { recursive: true, force: true });
  });

  it("flags two tickets touching the same file, fires disjoint ones in parallel", () => {
    const root = tempBoard({
      "T-1.md": taskMd("T-1", ["src/a.ts"]),
      "T-2.md": taskMd("T-2", ["src/b.ts"]),
      "T-3.md": taskMd("T-3", ["src/a.ts"]),
    });
    const report = collisionReport(root);
    expect(report.pairs).toEqual([{ a: "T-1", b: "T-3", shared: ["src/a.ts"] }]);
    expect(report.serialize).toEqual([["T-1", "T-3"]]); // shared src/a.ts → serialize
    expect(report.parallel).toEqual(["T-2"]); // disjoint → parallel
    expect(report.unknown).toEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  it("treats a dir glob as overlapping files under it, and flags unknown scope", () => {
    const root = tempBoard({
      "T-10.md": taskMd("T-10", ["extensions/foo/**"]),
      "T-11.md": taskMd("T-11", ["extensions/foo/index.ts"]),
      "T-12.md": taskMd("T-12", []), // no declared scope, empty body → unknown
    });
    const report = collisionReport(root, ["T-10", "T-11", "T-12"]);
    expect(report.serialize).toEqual([["T-10", "T-11"]]);
    expect(report.parallel).toEqual([]);
    expect(report.unknown).toEqual(["T-12"]);
    rmSync(root, { recursive: true, force: true });
  });

  it("derives scope from a ## Files body section when no frontmatter files declared", () => {
    const scope = ticketScope(
      "T-1",
      "id: T-1\nstatus: doing",
      "## Files\n\n- `src/a.ts`\n- `src/b.ts`\n",
    );
    expect(scope.source).toBe("section");
    expect(scope.files).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("falls back to path-like backtick spans in the body (heuristic), else unknown", () => {
    const derived = ticketScope("T-1", "", "Touch `core/paths.ts` and call `foo()` here.");
    expect(derived.source).toBe("heuristic");
    expect(derived.files).toEqual(["core/paths.ts"]); // foo() is not path-like
    const none = ticketScope("T-2", "", "No files mentioned, just prose.");
    expect(none.source).toBe("none");
    expect(none.files).toEqual([]);
  });

  it("renders a readable preview covering all three buckets", () => {
    const report = analyzeCollisions([
      { id: "T-1", files: ["a.ts"], source: "declared" },
      { id: "T-2", files: ["a.ts"], source: "declared" },
      { id: "T-3", files: ["b.ts"], source: "declared" },
      { id: "T-9", files: [], source: "none" },
    ]);
    const text = renderCollisionReport(report);
    expect(text).toContain("parallel (disjoint, fire together): T-3");
    expect(text).toContain("T-1 → T-2");
    expect(text).toContain("unknown scope");
    expect(text).toContain("T-9");
  });

  it("flags a requested-but-missing id as unknown scope, never silently dropped", () => {
    const root = tempBoard({ "T-1.md": taskMd("T-1", ["src/a.ts"]) });
    const report = collisionReport(root, ["T-1", "K-404"]);
    expect(report.unknown).toEqual(["K-404"]);
    expect(report.parallel).toEqual(["T-1"]);
    rmSync(root, { recursive: true, force: true });
  });

  it("renders the empty-board sentinel when nothing is in scope", () => {
    expect(
      renderCollisionReport({
        scopes: [],
        pairs: [],
        parallel: [],
        serialize: [],
        unknown: [],
        errors: [],
      }),
    ).toBe("no tasks found to analyze");
  });

  it("renders board read errors instead of the empty-board sentinel", () => {
    expect(
      renderCollisionReport({
        scopes: [],
        pairs: [],
        parallel: [],
        serialize: [],
        unknown: [],
        errors: ["tasks: EACCES: permission denied"],
      }),
    ).toBe("tasks: EACCES: permission denied");
  });

  it("is reachable as the agent op:collisions tool op", async () => {
    const root = tempBoard({
      "T-1.md": taskMd("T-1", ["src/a.ts"]),
      "T-2.md": taskMd("T-2", ["src/a.ts"]),
    });
    const h = createHarness({ cwd: root });
    registerSubagents(h.pi, testWiring());
    const result = await h.callTool("agent", { op: "collisions", tickets: ["T-1", "T-2"] });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text).toContain("T-1 → T-2");
    expect((result.details as { count: number }).count).toBe(2);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("subagents ticket binding + auto-close", () => {
  it("closeTicket moves a bound ticket (any prefix, case-agnostic) to the terminal status in place", () => {
    const root = tempBoard({ "MEM-5.md": taskMd("MEM-5", ["x.ts"], "## Goal\nbody stays\n") });
    const result = closeTicket(root, "mem-5");
    expect(result.ok).toBe(true);
    expect(result.note).toContain("closed MEM-5");
    const after = readFileSync(join(root, "tasks", "MEM-5.md"), "utf8");
    expect(after).toContain("status: done");
    expect(after).not.toContain("status: doing");
    expect(after).toContain("id: MEM-5"); // other frontmatter preserved
    expect(after).toContain("## Goal\nbody stays"); // body round-trips
    rmSync(root, { recursive: true, force: true });
  });

  it("closeTicket reports a missing ticket instead of writing", () => {
    const root = tempBoard({ "T-1.md": taskMd("T-1", ["x.ts"]) });
    const result = closeTicket(root, "K-404");
    expect(result.ok).toBe(false);
    expect(result.note).toContain("not found");
    rmSync(root, { recursive: true, force: true });
  });

  it("closeTicket refuses a ticket without a status field instead of claiming success", () => {
    // T-1 anchors board discovery; the status-less ticket alone would not.
    const root = tempBoard({
      "T-1.md": taskMd("T-1", ["a.ts"]),
      "T-7.md": taskMd("T-7", ["x.ts"]).replace("status: doing\n", ""),
    });
    const before = readFileSync(join(root, "tasks", "T-7.md"), "utf8");
    const result = closeTicket(root, "T-7");
    expect(result.ok).toBe(false);
    expect(result.note).toContain("no status field");
    // Refusal leaves the file untouched (no lone updated_at stamp).
    expect(readFileSync(join(root, "tasks", "T-7.md"), "utf8")).toBe(before);
    rmSync(root, { recursive: true, force: true });
  });

  function bindingWiring(merge: () => Promise<MergeResult>): SubagentWiring {
    return {
      loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
      managerFor: (root, onPill) =>
        new AgentManager({
          repoRoot: root,
          worktreeRoot: `${root}/.wt`,
          git: async () => {},
          launch: () => ({ wait: Promise.resolve({ ok: true }), cancel: () => {} }),
          summarize: async () => "working",
          now: () => 0,
          idFor: (ordinal) => `agent-${ordinal + 1}`,
          mergeWorktree: merge,
          pruneWorktree: async () => {},
          onChange: (records) => onPill(renderPill(records)),
        }),
    };
  }

  async function spawnBoundAndMerge(
    ticketId: string,
    merge: () => Promise<MergeResult>,
  ): Promise<{ root: string; merged: Awaited<ReturnType<Harness["callTool"]>> }> {
    const root = tempBoard({ [`${ticketId}.md`]: taskMd(ticketId, ["x.ts"]) });
    const h = createHarness({ cwd: root });
    registerSubagents(h.pi, bindingWiring(merge));
    await h.callTool("agent", {
      op: "spawn",
      name: "reviewer",
      task: "t",
      worktree: true,
      ticket: ticketId,
    });
    await tick();
    const merged = await h.callTool("agent", { op: "merge", id: "agent-1" });
    return { root, merged };
  }

  it("a clean op:merge auto-closes the bound ticket", async () => {
    const { root, merged } = await spawnBoundAndMerge("K-900", async () => ({ ok: true }));
    expect(merged.isError).toBeFalsy();
    expect(merged.content[0]?.text).toContain("closed K-900");
    expect(readFileSync(join(root, "tasks", "K-900.md"), "utf8")).toContain("status: done");
    rmSync(root, { recursive: true, force: true });
  });

  it("a conflicted op:merge leaves the bound ticket open", async () => {
    const { root, merged } = await spawnBoundAndMerge("K-901", async () => ({
      ok: false,
      reason: "merge conflict",
    }));
    expect(merged.isError).toBe(true);
    expect(readFileSync(join(root, "tasks", "K-901.md"), "utf8")).toContain("status: doing");
    rmSync(root, { recursive: true, force: true });
  });

  it("a no-op merge (agent changed nothing) does not close the ticket", async () => {
    const { root, merged } = await spawnBoundAndMerge("K-902", async () => ({
      ok: true,
      noop: true,
    }));
    expect(merged.isError).toBeFalsy();
    expect(merged.content[0]?.text).not.toContain("closed");
    expect(readFileSync(join(root, "tasks", "K-902.md"), "utf8")).toContain("status: doing");
    rmSync(root, { recursive: true, force: true });
  });
});

// ── op:cancel · op:send · completion push · wait recheck · widget TTL ──

describe("subagents parent-note channel (op:send wire)", () => {
  it("parentNote builds the reply-dir envelope and parseParentNote round-trips it", () => {
    const note = parentNote(`${NOTE_FILE_PREFIX}1`, "scope changed");
    expect(note).toEqual({ type: PARENT_NOTE, id: "note-1", text: "scope changed" });
    expect(parseParentNote(JSON.stringify(note))).toEqual(note);
  });

  it("parseParentNote fails closed on blank / garbage / wrong-shaped bodies", () => {
    expect(parseParentNote("")).toBeUndefined();
    expect(parseParentNote("not json")).toBeUndefined();
    expect(parseParentNote(JSON.stringify({ type: "sypi.note", id: "n" }))).toBeUndefined();
    expect(
      parseParentNote(JSON.stringify({ type: CHILD_MESSAGE_REPLY, id: "a", answer: "x" })),
    ).toBeUndefined();
  });
});

describe("subagents question-channel drain (child-side pickup)", () => {
  it("consumes note-*.json oldest-first, drops garbage, and never touches ask replies", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-chan-"));
    const noteFile = (id: string, text: string): void => {
      writeFileSync(join(dir, `${id}.json`), JSON.stringify(parentNote(id, text)));
    };
    noteFile("note-2", "second");
    noteFile("note-10", "third"); // numeric order, not lexicographic
    noteFile("note-1", "first");
    writeFileSync(join(dir, "note-3.json"), "garbage"); // malformed → dropped
    // An in-flight ask reply shares the dir — the drain must leave it alone.
    writeFileSync(
      join(dir, "ask-1.json"),
      JSON.stringify({ type: CHILD_MESSAGE_REPLY, id: "ask-1", answer: "yes" }),
    );
    const channel = createQuestionChannel({ replyDir: dir, write: () => {}, timeoutMs: 1000 });
    expect(channel.drain?.()).toEqual(["first", "second", "third"]);
    expect(existsSync(join(dir, "note-1.json"))).toBe(false); // consumed
    expect(existsSync(join(dir, "note-3.json"))).toBe(false); // dropped, not delivered
    expect(existsSync(join(dir, "ask-1.json"))).toBe(true); // ask flow untouched
    expect(channel.drain?.()).toEqual([]); // drained once, never twice
    rmSync(dir, { recursive: true, force: true });
  });

  it("drain fails closed (empty) when the reply dir is gone", () => {
    const channel = createQuestionChannel({
      replyDir: join(tmpdir(), "sypi-chan-missing"),
      write: () => {},
      timeoutMs: 1000,
    });
    expect(channel.drain?.()).toEqual([]);
  });
});

describe("subagents manager.post (parent→child note)", () => {
  it("posts a namespaced note down a running agent's reply pipe", async () => {
    const { manager, replies } = controlManager();
    await manager.spawn(parseAgentDef(DEF_MD, "reviewer"), "task");
    expect(manager.post("agent-1", "new priority")).toBe(true);
    expect(replies[0]).toMatchObject({ type: PARENT_NOTE, text: "new priority" });
    expect((replies[0] as { id: string }).id.startsWith(NOTE_FILE_PREFIX)).toBe(true);
  });

  it("fails closed for unknown, pipeless, and settled agents", async () => {
    const { manager } = controlManager();
    expect(manager.post("ghost", "x")).toBe(false);
    const fake = fakeManagerDeps(); // launch handle has no reply pipe
    const pipeless = new AgentManager(fake.deps);
    await pipeless.spawn(parseAgentDef(DEF_MD, "reviewer"), "t");
    expect(pipeless.post("agent-1", "x")).toBe(false);
    fake.finish(true);
    await tick();
    expect(pipeless.post("agent-1", "x")).toBe(false); // settled
  });
});

function cancelWiring(): { wiring: SubagentWiring; cancelled: string[] } {
  const cancelled: string[] = [];
  const wiring: SubagentWiring = {
    loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
    managerFor: (cwd, onPill) =>
      new AgentManager({
        repoRoot: cwd,
        worktreeRoot: `${cwd}/.wt`,
        git: async () => {},
        launch: (record) => ({
          wait: new Promise(() => {}),
          cancel: () => {
            cancelled.push(record.id);
          },
        }),
        summarize: async () => "working",
        now: () => 0,
        idFor: (ordinal) => `agent-${ordinal + 1}`,
        onChange: (records) => onPill(renderPill(records)),
      }),
  };
  return { wiring, cancelled };
}

describe("subagents op:cancel tool", () => {
  it("cancels a running agent through the manager", async () => {
    const h = createHarness();
    const w = cancelWiring();
    registerSubagents(h.pi, w.wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    const res = await h.callTool("agent", { op: "cancel", id: "agent-1" });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]?.text).toContain("cancelling agent-1");
    expect(w.cancelled).toEqual(["agent-1"]);
  });

  it("refuses a missing or unknown id gracefully", async () => {
    const h = createHarness();
    registerSubagents(h.pi, testWiring());
    expect((await h.callTool("agent", { op: "cancel" })).isError).toBe(true);
    const unknown = await h.callTool("agent", { op: "cancel", id: "ghost" });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]?.text).toContain("nothing to cancel");
  });

  it("refuses an already-settled agent — cancel is for running children", async () => {
    const h = createHarness();
    registerSubagents(h.pi, cardWiring({ ok: true, result: "done" }));
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    await tick();
    const res = await h.callTool("agent", { op: "cancel", id: "agent-1" });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain("already settled");
  });
});

function sendWiring(withReply = true): { wiring: SubagentWiring; replies: unknown[] } {
  const replies: unknown[] = [];
  const wiring: SubagentWiring = {
    loadDefs: () => new Map([["reviewer", parseAgentDef(DEF_MD, "reviewer")]]),
    managerFor: (cwd, onPill) =>
      new AgentManager({
        repoRoot: cwd,
        worktreeRoot: `${cwd}/.wt`,
        git: async () => {},
        launch: () => ({
          wait: new Promise(() => {}),
          cancel: () => {},
          ...(withReply ? { reply: (message: unknown) => replies.push(message) } : {}),
        }),
        summarize: async () => "working",
        now: () => 0,
        idFor: (ordinal) => `agent-${ordinal + 1}`,
        onChange: (records) => onPill(renderPill(records)),
      }),
  };
  return { wiring, replies };
}

describe("subagents op:send tool", () => {
  it("delivers a note down the reply-dir channel of a running agent", async () => {
    const h = createHarness();
    const w = sendWiring();
    registerSubagents(h.pi, w.wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    const res = await h.callTool("agent", {
      op: "send",
      id: "agent-1",
      message: "widen the scope to auth.ts too",
    });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]?.text).toContain("sent to agent-1");
    expect(w.replies[0]).toMatchObject({
      type: PARENT_NOTE,
      text: "widen the scope to auth.ts too",
    });
  });

  it("refuses missing args and unknown ids gracefully", async () => {
    const h = createHarness();
    registerSubagents(h.pi, sendWiring().wiring);
    expect((await h.callTool("agent", { op: "send", id: "x" })).isError).toBe(true);
    expect((await h.callTool("agent", { op: "send", message: "hi" })).isError).toBe(true);
    const unknown = await h.callTool("agent", { op: "send", id: "ghost", message: "hi" });
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0]?.text).toContain("nothing to send");
  });

  it("fails closed on a settled agent and on a handle with no reply pipe", async () => {
    const h = createHarness();
    registerSubagents(h.pi, cardWiring({ ok: true, result: "done" }));
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    await tick();
    const settled = await h.callTool("agent", { op: "send", id: "agent-1", message: "hi" });
    expect(settled.isError).toBe(true);
    expect(settled.content[0]?.text).toContain("already settled");

    const h2 = createHarness();
    registerSubagents(h2.pi, sendWiring(false).wiring); // no reply pipe
    await h2.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    const pipeless = await h2.callTool("agent", { op: "send", id: "agent-1", message: "hi" });
    expect(pipeless.isError).toBe(true);
    expect(pipeless.content[0]?.text).toContain("no live channel");
  });
});

describe("subagents completion push (model-visible settle notice)", () => {
  it("announces a settled agent at the next turn boundary, exactly once", async () => {
    const h = createHarness();
    const w = waitWiring();
    registerSubagents(h.pi, w.wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    // Still running — nothing to push.
    expect((await h.emit("before_agent_start", AGENT_START))[0]).toBeUndefined();
    w.finish({ ok: true, result: "Renamed the token mint.\ndetails follow" });
    await tick();
    const injected = (await h.emit("before_agent_start", AGENT_START))[0] as
      | { systemPrompt: string }
      | undefined;
    expect(injected?.systemPrompt).toContain("BASE"); // appended, never replaced
    expect(injected?.systemPrompt).toContain("<sypi-subagents-settled>");
    expect(injected?.systemPrompt).toContain("agent-1 (reviewer) done — Renamed the token mint.");
    expect(injected?.systemPrompt).toContain("op:status");
    // Drained — the next turn boundary is quiet again.
    expect((await h.emit("before_agent_start", AGENT_START))[0]).toBeUndefined();
  });

  it("op:wait consuming the result also consumes the pending notice", async () => {
    const h = createHarness();
    const w = waitWiring();
    registerSubagents(h.pi, w.wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    w.finish({ ok: true, result: "answer" });
    await tick();
    await h.callTool("agent", { op: "wait", id: "agent-1" });
    expect((await h.emit("before_agent_start", AGENT_START))[0]).toBeUndefined();
  });

  it("op:status on the settled agent consumes the notice too", async () => {
    const h = createHarness();
    const w = waitWiring();
    registerSubagents(h.pi, w.wiring);
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    w.finish({ ok: false, result: "exit 1 — boom" });
    await tick();
    await h.callTool("agent", { op: "status", id: "agent-1" });
    expect((await h.emit("before_agent_start", AGENT_START))[0]).toBeUndefined();
  });

  it("settledNoticeText briefs the result's first line, capped", () => {
    const record: AgentRecord = {
      id: "agent-9",
      name: "coder",
      task: "t",
      worktree: "/w",
      status: "done",
      summary: "s",
      startedAt: 0,
    };
    expect(settledNoticeText(record, { ok: true, result: "fixed it\nlong details" })).toBe(
      "agent-9 (coder) done — fixed it",
    );
    expect(settledNoticeText(record, { ok: false })).toBe("agent-9 (coder) failed");
    const long = settledNoticeText(record, { ok: true, result: "x".repeat(400) });
    expect(long.length).toBeLessThan(200);
  });
});

describe("subagents op:wait bounded recheck (timeoutS)", () => {
  it("returns LIVE status after timeoutS instead of blocking the full default", async () => {
    const h = createHarness();
    registerSubagents(h.pi, waitWiring().wiring); // never settles
    await h.callTool("agent", { op: "spawn", name: "reviewer", task: "t" });
    const res = await h.callTool("agent", { op: "wait", id: "agent-1", timeoutS: 0.05 });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]?.text).toContain("[running]");
    expect(res.content[0]?.text).not.toContain("--- result ---");
  });
});

describe("subagents op:ask ride-along notes", () => {
  it("appends drained parent notes to the ask answer", async () => {
    const h = createHarness();
    const channel: QuestionChannel = {
      ask: async () => ({ resolved: true, answer: "pick A" }),
      drain: () => ["scope changed: skip the docs"],
    };
    registerSubagents(h.pi, askWiring(channel));
    const result = await h.callTool("agent", { op: "ask", question: "A or B?" });
    expect(result.content[0]?.text).toContain("pick A");
    expect(result.content[0]?.text).toContain("MESSAGE FROM YOUR PARENT");
    expect(result.content[0]?.text).toContain("scope changed: skip the docs");
  });
});

describe("subagents widget prefs (profile subagents.widget)", () => {
  it("defaults to the 60s TTL with hold off", () => {
    createHarness();
    expect(readWidgetPrefs("personal")).toEqual({ finishedTtlMs: 60_000, holdFinished: false });
  });

  it("reads finishedTtlS + holdFinished from the profile block", () => {
    createHarness();
    writeSubagents("personal", { widget: { finishedTtlS: 300, holdFinished: true } });
    expect(readWidgetPrefs("personal")).toEqual({ finishedTtlMs: 300_000, holdFinished: true });
  });

  it("warns once and falls back on bad values", () => {
    createHarness();
    resetExtConfigWarnings();
    writeSubagents("personal", { widget: { finishedTtlS: "forever", holdFinished: 1 } });
    const warnings: string[] = [];
    expect(readWidgetPrefs("personal", (message) => warnings.push(message))).toEqual({
      finishedTtlMs: 60_000,
      holdFinished: false,
    });
    expect(warnings.some((w) => w.includes("finishedTtlS"))).toBe(true);
    expect(warnings.some((w) => w.includes("holdFinished"))).toBe(true);
  });

  it("the widget key is reserved — never an unknown-role warning", () => {
    createHarness();
    resetExtConfigWarnings();
    writeSubagents("personal", { widget: { finishedTtlS: 10 } });
    const warnings: string[] = [];
    resolveRoleOverrides("personal", {
      auth: {},
      now: NOW,
      onBadKey: (message) => warnings.push(message),
    });
    expect(warnings).toEqual([]);
  });
});
