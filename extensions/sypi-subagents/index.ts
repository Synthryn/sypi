/**
 * sypi-subagents — the surface half of the core subagent subsystem.
 *
 * ONE `agent` tool (op: spawn|list|status|...) + a `/agents` picker: Enter
 * "becomes" the hovered agent, `b` spawns it as a worktree child, `e` edits it.
 *
 * `core/subagents` owns the roster, the child's authority and launch, the
 * lifecycle registry, the channel, and every string the model reads. This file
 * owns what only an extension can do: registering the tool, the commands and
 * the shortcut, mounting the boards and the live widget, and wiring the
 * session's hooks. Every side effect reaches it through `SubagentWiring`, so
 * the lifecycle tests without real processes.
 */
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import {
  activeProfile,
  boardWithSeparator,
  boundTheme,
  clampLines,
  DEFAULT_PROFILE,
  genericToolCard,
  type LineBuilder,
  listProfiles,
  mountBoard,
  projectDir,
  rule,
  strArg,
  toolCardRenderers,
} from "../../core/index.ts";
import { runForm } from "../../core/tui/form.ts";
import {
  type AgentDef,
  type AgentDefDiagnostic,
  AgentManager,
  type AgentRecord,
  agentSource,
  activeRouting,
  allowedToolsFor,
  ASK_NO_PARENT,
  ASK_TIMED_OUT,
  autoQuestionChannel,
  BUILTIN_TOOL_NAMES,
  catalogLine,
  type ChildMessage,
  type ChildOutcome,
  closeTicket,
  collisionReport,
  confirmModel,
  createCooldownRegistry,
  createQuirkRegistry,
  DEFAULT_CHILD_TOOLS,
  DEFAULT_WIDGET_PREFS,
  describeQuery,
  gitRunner,
  isModelConfirmed,
  isRoleId,
  launchChild,
  lintAgentDef,
  loadAgentDefsFromDirs,
  loadAllDefs,
  markRosterFileEdited,
  type MergeResult,
  mergeWorktreeReal,
  noteExhaustion,
  parentNotesText,
  type PermDecision,
  type PermQuery,
  personaBlock,
  projectAgentsDir,
  pruneWorktreeReal,
  type QuestionChannel,
  readAuthMap,
  readWidgetPrefs,
  renderCollisionReport,
  renderPill,
  renderRecord,
  requiresCostConfirmation,
  resolveRoleOverrides,
  resolveSpawnDef,
  rosterAgentDefs,
  rosterDir,
  seedRoster,
  settledNoticesBlock,
  settledNoticeText,
  statusText,
  UsageAccountant,
  type UsageReporter,
  waitForSettle,
  WAIT_TIMEOUT_MS,
  type WidgetPrefs,
  worktreeToken,
} from "../../core/subagents/index.ts";
import { CARD_ENTRY, type CardEmitter, renderCard, validateCard } from "./cards.ts";
import type { ToolsEditor, ToolsPickResult, ToolsPickScope } from "./ui.ts";
import { registerUltracode } from "./ultracode.ts";
import {
  type AgentSettingsInput,
  agentSettingsSummary,
  type Fg,
  hasActive,
  hasRecentFinished,
  renderAgentSettings,
  renderWidget,
} from "./widget.ts";

/** The live-UI seams a manager needs to service a child's channel. Absent
 *  in lifecycle tests that don't drive the channel. */
export interface SubagentControlHooks {
  /** Escalate a child's permission ask to the owner; resolves to the decision. */
  onPermissionRequest: (record: AgentRecord, query: PermQuery) => Promise<PermDecision>;
  /** Deliver a general child→parent message; blocking kinds return the answer. */
  onMessage: (record: AgentRecord, message: ChildMessage) => Promise<string | void>;
  /** A child finished — its `wait` resolved with the captured outcome. Drives the
   *  done/failed lifecycle card; absent in wirings without cards. */
  onFinish?: (record: AgentRecord, outcome: ChildOutcome) => void;
}

export interface SubagentWiring {
  loadDefs: (cwd: string) => Map<string, AgentDef>;
  /** Builds a manager for `cwd`; `onPill` writes the footer pill, `report` is
   *  the shared usage accountant, `hooks` are the live-UI channel seams. */
  managerFor: (
    cwd: string,
    onPill: (text: string | undefined) => void,
    report: UsageReporter,
    hooks?: SubagentControlHooks,
  ) => AgentManager;
  /** Spawn-time model resolution (auth walk + reviewer rule); string = error. */
  resolveDef?: (def: AgentDef, ctx: ExtensionContext) => AgentDef | string;
  /** Malformed user/project `.md` defs, reported as startup diagnostics. */
  diagnostics?: (cwd: string) => AgentDefDiagnostic[];
  /** "Become" an agent (the `/agents` Enter action): applies its model +
   *  effort to the live session. Returns a short note of what was applied. */
  applyPersona?: (pi: ExtensionAPI, def: AgentDef, ctx: ExtensionContext) => Promise<string>;
  /** Child-side ambiguity-escalation channel: present only inside a subagent
   *  whose parent set up a reply dir. Absent means no parent to ask, and
   *  `op:ask` fails closed. */
  askChannel?: QuestionChannel;
}

/**
 * The known-tool set for the roster doctor: the live registry unioned with
 * Pi's builtins. Undefined when the live list is unreadable — the caller
 * then skips the tool-existence check rather than false-positive.
 */
function knownToolSet(pi: ExtensionAPI): ReadonlySet<string> | undefined {
  let names: string[];
  try {
    const live = pi.getAllTools();
    if (!Array.isArray(live) || live.length === 0) return undefined;
    names = live.map((tool) => tool.name);
  } catch {
    return undefined;
  }
  return new Set<string>([...BUILTIN_TOOL_NAMES, ...names]);
}

/** Cheap rolling-summary heuristic from the task's first few words. */
async function heuristicSummary(record: AgentRecord): Promise<string> {
  const words = record.task.trim().split(/\s+/).slice(0, 4).join(" ");
  return words === "" ? "working" : `working: ${words}`;
}

// ── /agents picker + active-agent "become" ───────────────────────────

/**
 * Session-entry contract for the active agent — READ by sypi-statusline
 * (`latestCustomData(entries, "sypi.subagents.active").name`). Keep the type
 * string + `name` field byte-identical on both sides (grep both extensions).
 */
export const ACTIVE_ENTRY = "sypi.subagents.active";
/** Default/neutral persona: a plain main session (no prompt injection). */
export const DEFAULT_AGENT = "general";

/** One row action the `/agents` picker resolves to (undefined = esc/cancel). */
export type AgentAction =
  | { kind: "use"; name: string }
  | { kind: "task"; name: string }
  | { kind: "edit"; name: string };

const PICKER_MAX_VISIBLE = 12;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 24,
};
/** One-line key hint shown under the list. */
export const PICKER_HINT = "enter use · b task · e edit · q/esc close";

/** Dim separator width above the `/agents` board settings pane (matches the drill-in). */
const SETTINGS_SEP_WIDTH = 48;

/**
 * What a def will ACTUALLY run as, resolved through the same seam a real
 * spawn uses (alias + auth walk + cooldowns + backstop) — not a bare
 * registry lookup, which misses sypi's short alias refs.
 */
function effectiveModelFor(ctx: ExtensionContext, def: AgentDef): string {
  if (def.model === undefined || def.model === "") return "";
  let resolved: AgentDef | string;
  try {
    resolved = resolveSpawnDef(def, {
      auth: readAuthMap(),
      routing: activeRouting(ctx.cwd),
      sessionProvider: ctx.model?.provider ?? "",
      quirks,
      cooldowns,
    });
  } catch {
    return "no authed provider";
  }
  if (typeof resolved === "string") return "no authed provider";
  const ref = resolved.model ?? "";
  if (ref === "" || ref === def.model) return "";
  return resolved.effort !== undefined && resolved.effort !== def.effort
    ? `${ref} · effort ${resolved.effort}`
    : ref;
}

/**
 * Resolve one def's settings inputs from the live seams: effective tool
 * allowlist, any tools absent from the live registry, prompt source, and
 * what the model will really run as given auth/quota.
 */
function settingsInputFor(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  def: AgentDef,
): AgentSettingsInput {
  const tools = allowedToolsFor(def, activeProfile(ctx.cwd));
  const known = knownToolSet(pi);
  return {
    source: agentSource(ctx.cwd, def.name),
    tools,
    unknownTools: known === undefined ? [] : tools.filter((tool) => !known.has(tool)),
    modelRef: def.model ?? "",
    effective: effectiveModelFor(ctx, def),
  };
}

/**
 * Picker rows from the active roster: value = agent name, subtitle = the def's
 * description + its resolved model, the current `active` agent marked `*`.
 */
export function buildAgentRows(cwd: string, active: string = DEFAULT_AGENT): SelectItem[] {
  const rows: SelectItem[] = [];
  for (const [name, def] of rosterAgentDefs(cwd)) {
    const subtitle =
      def.model !== undefined && def.model !== ""
        ? `${def.description}  ${def.model}`
        : def.description;
    rows.push({ value: name, label: name === active ? `${name} *` : name, description: subtitle });
  }
  return rows;
}

/**
 * The picker component: a `SelectList` (Enter → `use`, Esc → cancel) wrapped
 * so `b`/`e` on the hovered row resolve `task`/`edit` instead. The hovered
 * row's settings block renders below the list at the picker's true width.
 */
export function createAgentPicker(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (result: AgentAction | undefined) => void,
  details?: ReadonlyMap<string, LineBuilder>,
  framed: boolean = false,
): Component {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  list.onSelect = (item): void => {
    done({ kind: "use", name: item.value });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    render(width: number): string[] {
      const lines = [...list.render(width)];
      const selected = list.getSelectedItem();
      const build = selected === null ? undefined : details?.get(selected.value);
      if (build !== undefined) {
        const block = build(width);
        if (block.length > 0) lines.push(...block);
      }
      if (!framed) lines.push(PICKER_HINT);
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (data === "b" || data === "e") {
        const item = list.getSelectedItem();
        if (item !== null) done({ kind: data === "b" ? "task" : "edit", name: item.value });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/** Rows visible at once in the tools toggle picker. */
const TOOLS_TOGGLE_MAX_VISIBLE = 14;

/**
 * The tools-toggle pane's title + hint lines, naming the scope it saves to:
 * a role editing its `work` list must not read as editing tools globally.
 */
export function toolsToggleChrome(scope: ToolsPickScope): { title: string; hint: string[] } {
  const title = scope.editingBase
    ? `tools — ${scope.roleId} (base list)`
    : `tools — ${scope.roleId} (${scope.profile} profile)`;
  const scopeNote = scope.editingBase
    ? "saves to the base list (all profiles)"
    : `saves to the "${scope.profile}" list · base list unchanged`;
  const keys = ["space toggle", "enter save"];
  if (scope.canEditBase && !scope.editingBase) keys.push("b edit base list");
  keys.push("q/esc cancel");
  return { title, hint: [scopeNote, keys.join(" · ")] };
}

/**
 * A checkbox toggle list over `options`: space toggles, enter resolves the
 * checked list, esc cancels. Built on `SelectList` (no native multi-select) —
 * a toggle rebuilds the list with fresh labels, preserving the cursor.
 */
export function createToolsToggle(
  options: readonly string[],
  checked: Set<string>,
  scope: ToolsPickScope,
  listTheme: SelectListTheme,
  done: (result: ToolsPickResult) => void,
): Component {
  const chrome = toolsToggleChrome(scope);
  let selectedIndex = 0;
  const build = (): SelectList => {
    const items: SelectItem[] = options.map((name) => ({
      value: name,
      label: `${checked.has(name) ? "[x]" : "[ ]"} ${name}`,
    }));
    const list = new SelectList(items, TOOLS_TOGGLE_MAX_VISIBLE, listTheme);
    list.setSelectedIndex(selectedIndex);
    list.onSelectionChange = (item): void => {
      selectedIndex = options.indexOf(item.value);
    };
    list.onCancel = (): void => done({ kind: "cancel" });
    list.onSelect = (): void =>
      done({ kind: "save", tools: options.filter((name) => checked.has(name)) });
    return list;
  };
  let list = build();
  return {
    render(width: number): string[] {
      return clampLines([chrome.title, ...list.render(width), ...chrome.hint], width);
    },
    handleInput(data: string): void {
      if (data === " ") {
        const item = list.getSelectedItem();
        if (item !== null) {
          if (checked.has(item.value)) checked.delete(item.value);
          else checked.add(item.value);
          list = build(); // relabel the toggled row, cursor preserved
        }
        return;
      }
      if ((data === "b" || data === "B") && scope.canEditBase && !scope.editingBase) {
        done({ kind: "editBase" });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/**
 * The tools-editing seam handed to `editRole`: the known tool set, the toggle
 * picker over it, and the seed-sidecar anchor so a rewritten file is never
 * reconciled away.
 */
export function buildToolsEditor(pi: ExtensionAPI, ctx: ExtensionContext): ToolsEditor {
  const known = knownToolSet(pi);
  return {
    knownTools: known === undefined ? [...BUILTIN_TOOL_NAMES] : [...known].toSorted(),
    markEdited: markRosterFileEdited,
    pickTools: (options, checked, scope) =>
      mountBoard<ToolsPickResult>(
        ctx,
        (done) => createToolsToggle(options, new Set(checked), scope, getSelectListTheme(), done),
        { height: "centered" },
      ),
  };
}

/**
 * A miss names every catalog consulted, so "unresolved" is a diagnosis rather
 * than a verdict. Reading the catalogs is deferred to this path because it
 * pulls in the shipped snapshot.
 */
async function describeUnresolvedModel(reference: string): Promise<string> {
  const { describeCatalogMiss, resolveModel } = await import("../../core/catalog.ts");
  const result = await resolveModel(reference);
  return result.found
    ? `model ${reference} known to ${result.source} but not registered`
    : describeCatalogMiss(result);
}

/**
 * Real "become" application: resolve the def's `provider/model` in the live
 * registry and apply it + its effort. Missing API keys make `setModel`
 * return false — reported, not thrown; the persona prompt still applies.
 */
export async function applyPersonaReal(
  pi: ExtensionAPI,
  def: AgentDef,
  ctx: ExtensionContext,
): Promise<string> {
  const notes: string[] = [];
  if (def.model !== undefined && def.model !== "") {
    const slash = def.model.indexOf("/");
    const model =
      slash > 0
        ? ctx.modelRegistry.find(def.model.slice(0, slash), def.model.slice(slash + 1))
        : undefined;
    if (model === undefined) notes.push(await describeUnresolvedModel(def.model));
    else
      notes.push(
        (await pi.setModel(model)) ? `model ${def.model}` : `model ${def.model} unavailable`,
      );
  }
  if (def.effort !== undefined) {
    pi.setThinkingLevel(def.effort);
    notes.push(`effort ${def.effort}`);
  }
  return notes.join(", ");
}

// Session-scoped "authed but engine unavailable" markers.
const quirks = createQuirkRegistry();

// Session-scoped runtime-exhaustion markers: a child failing on a
// quota/rate-limit signal cools its provider down until the TTL resets.
const cooldowns = createCooldownRegistry();

const realWiring: SubagentWiring = {
  loadDefs: loadAllDefs,
  diagnostics: (cwd) => loadAgentDefsFromDirs([rosterDir(), projectAgentsDir(cwd)]).diagnostics,
  resolveDef: (def, ctx) =>
    resolveSpawnDef(def, {
      auth: readAuthMap(),
      routing: activeRouting(ctx.cwd),
      sessionProvider: ctx.model?.provider ?? "",
      quirks,
      cooldowns,
    }),
  managerFor: (cwd, onPill, report, hooks) =>
    new AgentManager({
      repoRoot: cwd,
      worktreeRoot: join(projectDir("subagents", cwd), "worktrees"),
      git: gitRunner,
      launch: (record, def, onTail, onControl) => {
        const handle = launchChild(
          record,
          def,
          report,
          onTail,
          onControl,
          activeProfile(cwd),
          loadAllDefs(cwd),
        );
        void handle.wait.then((outcome) => {
          noteExhaustion(cooldowns, def, outcome);
        });
        const finished = hooks?.onFinish;
        if (finished !== undefined) {
          void handle.wait.then((outcome) => {
            finished(record, outcome);
          });
        }
        return handle;
      },
      summarize: heuristicSummary,
      now: () => Date.now(),
      idFor: (ordinal) => `agent-${ordinal + 1}`,
      token: worktreeToken,
      mergeWorktree: (record) => mergeWorktreeReal(record, cwd),
      pruneWorktree: (record) => pruneWorktreeReal(record, cwd),
      onChange: (records) => onPill(renderPill(records)),
      // Spread (not assign undefined) so exactOptionalPropertyTypes stays happy.
      ...(hooks === undefined
        ? {}
        : { onPermissionRequest: hooks.onPermissionRequest, onMessage: hooks.onMessage }),
    }),
  applyPersona: applyPersonaReal,
};

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("spawn"),
      Type.Literal("list"),
      Type.Literal("status"),
      Type.Literal("wait"),
      Type.Literal("cancel"),
      Type.Literal("send"),
      Type.Literal("merge"),
      Type.Literal("prune"),
      Type.Literal("collisions"),
      Type.Literal("ask"),
    ],
    {
      description:
        "spawn a subagent · list active agents · status of one · wait for one to finish and return its result (prefer over polling status) · cancel aborts a running agent (settles as failed; an isolated worktree is discarded) · send drops a message a running agent reads at its next turn · merge a finished isolated agent's worktree into the working tree then prune it · prune (discard) a finished agent's worktree · collisions previews which tickets touch overlapping files so you serialize instead of colliding · ask (subagents only) routes a clarifying question up to your parent on an ambiguous fork instead of guessing",
    },
  ),
  name: Type.Optional(Type.String({ description: "agent def name (op:spawn)" })),
  task: Type.Optional(Type.String({ description: "what the subagent should do (op:spawn)" })),
  id: Type.Optional(
    Type.String({ description: "agent id (op:status|wait|cancel|send|merge|prune)" }),
  ),
  message: Type.Optional(
    Type.String({
      description:
        "op:send — the message to deliver to the running subagent (new/changed instructions, " +
        "extra context); it reads the note at its next turn",
    }),
  ),
  timeoutS: Type.Optional(
    Type.Number({
      description:
        "op:wait — bounded recheck: return the agent's LIVE status after this many seconds " +
        "instead of blocking the full default (600s). Use short values to interleave other work",
    }),
  ),
  worktree: Type.Optional(
    Type.Boolean({
      description:
        "op:spawn — run the subagent in an isolated git worktree (for parallel/risky edits you'll merge back); default false runs it in place in the repo",
    }),
  ),
  ticket: Type.Optional(
    Type.String({
      description:
        "op:spawn — bind this worktree agent to a task-board ticket id (any prefix); a clean op:merge then auto-closes that ticket",
    }),
  ),
  tickets: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "op:collisions — task ids about to fire as a batch; omit to preview the whole board for file overlaps",
    }),
  ),
  question: Type.Optional(
    Type.String({
      description:
        "op:ask — the ONE clarifying question to route up to your parent when a fork is genuinely ambiguous; you get their answer back. Never guess in place of asking",
    }),
  ),
});

interface SubagentDetails {
  op: string;
  id?: string;
  count?: number;
}

function ok(
  text: string,
  details: SubagentDetails,
): {
  content: Array<{ type: "text"; text: string }>;
  details: SubagentDetails;
} {
  return { content: [{ type: "text", text }], details };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/** Wire the `agent` tool + `/agents` command using injected seams. */
export function registerSubagents(pi: ExtensionAPI, wiring: SubagentWiring): void {
  const managers = new Map<string, AgentManager>();
  // the child-side ask channel — injected in tests, else auto-detected
  // from the channel env markers. Present ⇒ this process is a subagent that
  // can escalate an ambiguous fork to its parent via op:ask; absent ⇒ op:ask
  // fails closed (no parent to ask).
  const askChannel = wiring.askChannel ?? autoQuestionChannel();
  // Shared across every cwd's manager, so token usage aggregates across
  // concurrent agents and flows back to the parent session via appendEntry.
  const accountant: UsageReporter = new UsageAccountant({
    appendEntry: (type, data) => pi.appendEntry(type, data),
    now: () => Date.now(),
  });
  // Display-only lifecycle cards in the chat transcript; never joins LLM context.
  const emitCard: CardEmitter = (card) => {
    pi.appendEntry(CARD_ENTRY, card);
  };
  pi.registerEntryRenderer(CARD_ENTRY, (entry, options, theme) => {
    const card = validateCard(entry.data);
    if (card === undefined) return undefined;
    // ctrl+o re-invokes this factory with options.expanded flipped, so a
    // done/failed card unfolds its full answer.
    const expanded = options.expanded;
    return {
      render: (width: number): string[] =>
        clampLines(renderCard(card, width, boundTheme(theme).fg, expanded), width),
      invalidate: (): void => {},
    };
  });
  // Writes through whatever ctx is current, never a captured one — a
  // `/reload` invalidates the old ctx, and a late-finishing agent must not
  // write to it.
  let liveCtx: ExtensionContext | undefined;
  // The belowEditor live-agent widget re-renders via `pokeWidget`, poked on
  // every record change and once a second while an agent is active.
  let pokeWidget: (() => void) | undefined;
  let widgetTimer: ReturnType<typeof setInterval> | undefined;
  // Finished-row display tuning (profile `subagents.widget`), refreshed each
  // session_start so a profile edit lands on the next session.
  let widgetPrefs: WidgetPrefs = DEFAULT_WIDGET_PREFS;
  const setPill = (text: string | undefined): void => {
    try {
      liveCtx?.ui.setStatus("subagents", text);
    } catch {
      // ctx invalidated by a reload — drop the stale write.
    }
    pokeWidget?.();
  };
  // When a child settles, the orchestrator MODEL learns at its next turn
  // boundary (before_agent_start below), so it never needs to poll op:status.
  // Distinct from the display-only done card, which stays out of LLM context.
  const settledNotices: Array<{ id: string; text: string }> = [];
  const dropSettledNotice = (id: string): void => {
    for (let i = settledNotices.length - 1; i >= 0; i -= 1) {
      if (settledNotices[i]?.id === id) settledNotices.splice(i, 1);
    }
  };
  // Reads the CURRENT liveCtx at call time (like setPill). Every failure
  // path (no live ctx, stale ctx) FAILS CLOSED: deny.
  const controlHooks: SubagentControlHooks = {
    onPermissionRequest: async (record, query): Promise<PermDecision> => {
      emitCard({ kind: "blocked", id: record.id, name: record.name, query: describeQuery(query) });
      const ctx = liveCtx;
      if (ctx === undefined) return "deny";
      try {
        // Reuse sypi-permissions' 4-choice prompt; "always" collapses to a
        // one-shot decision.
        const choice = await ctx.ui.select(
          `Subagent ${record.name} — allow ${describeQuery(query)}?`,
          ["allow once", "deny once", "always allow", "always deny"],
        );
        return choice === "allow once" || choice === "always allow" ? "allow" : "deny";
      } catch {
        return "deny";
      }
    },
    onMessage: async (record, message): Promise<string | void> => {
      const ctx = liveCtx;
      if (message.kind === "progress") {
        ctx?.ui.notify(`subagent ${record.name}: ${message.text}`, "info");
        return;
      }
      if (ctx === undefined) return "";
      try {
        if (message.kind === "confirm") {
          return (await ctx.ui.confirm(`Subagent ${record.name}`, message.text)) ? "yes" : "no";
        }
        return (await ctx.ui.input(`Subagent ${record.name}: ${message.text}`)) ?? "";
      } catch {
        return "";
      }
    },
    // Carries the full result so ctrl+o can expand it inline; collapsed
    // shows its first line.
    onFinish: (record, outcome): void => {
      emitCard({
        kind: "done",
        id: record.id,
        name: record.name,
        ok: outcome.ok,
        elapsedMs: Math.max(0, Date.now() - record.startedAt),
        ...(outcome.result === undefined ? {} : { result: outcome.result }),
        ...(outcome.tokens === undefined ? {} : { tokens: outcome.tokens }),
        ...(record.isolated === true ? { isolated: true } : {}),
      });
      settledNotices.push({ id: record.id, text: settledNoticeText(record, outcome) });
    },
  };
  const managerFor = (ctx: ExtensionContext): AgentManager => {
    liveCtx = ctx;
    const existing = managers.get(ctx.cwd);
    if (existing !== undefined) return existing;
    const created = wiring.managerFor(ctx.cwd, setPill, accountant, controlHooks);
    managers.set(ctx.cwd, created);
    return created;
  };

  // Mounts the live-agent widget below the editor for a TUI session; a
  // `pokeWidget()` call is all a refresh needs.
  const mountWidget = (ctx: ExtensionContext): void => {
    ctx.ui.setWidget(
      "sypi.subagents",
      (tui, theme) => {
        pokeWidget = (): void => {
          tui.requestRender();
        };
        return {
          render(width: number): string[] {
            const mgr = liveCtx === undefined ? undefined : managers.get(liveCtx.cwd);
            const records = mgr === undefined ? [] : mgr.list();
            return clampLines(
              renderWidget(records, Date.now(), boundTheme(theme).fg, widgetPrefs),
              width,
            );
          },
          invalidate(): void {},
        };
      },
      { placement: "belowEditor" },
    );
    // Advance elapsed once a second, but only while an agent is active so an
    // idle session never re-renders.
    widgetTimer ??= setInterval(() => {
      const mgr = liveCtx === undefined ? undefined : managers.get(liveCtx.cwd);
      if (mgr === undefined) return;
      const records = mgr.list();
      // Also tick while a finished row is lingering, so its TTL expires on
      // schedule. Hold mode needs no tick — it only refreshes via setPill.
      if (
        hasActive(records) ||
        (!widgetPrefs.holdFinished &&
          hasRecentFinished(records, Date.now(), widgetPrefs.finishedTtlMs))
      ) {
        pokeWidget?.();
      }
    }, 1_000);
    widgetTimer.unref?.();
  };

  // The agent the main session is currently ACTING AS, reset to `general`
  // each session_start. Drives the per-turn persona injection below.
  let activeAgent = DEFAULT_AGENT;
  // True only after an EXPLICIT become applied a def's tool allowlist.
  let explicitBecome = false;

  /**
   * Resolve + cost-gate a def and spawn it as a background worktree child. The
   * single spawn path shared by the `agent` tool and the picker's `b` action;
   * returns the record on success or an error string.
   */
  const spawnAgent = async (
    name: string,
    task: string,
    ctx: ExtensionContext,
    worktree = false,
    ticket?: string,
  ): Promise<AgentRecord | string> => {
    const defs = wiring.loadDefs(ctx.cwd);
    const def = defs.get(name);
    if (def === undefined) {
      const available = [...defs.keys()].join(", ") || "none";
      return `no agent def "${name}". Available: ${available}`;
    }
    let spawnDef = def;
    if (wiring.resolveDef !== undefined) {
      const resolved = wiring.resolveDef(def, ctx);
      if (typeof resolved === "string") return resolved;
      spawnDef = resolved;
    }
    // Fable 5 is API-only (~$10/$50 per 1M) — gate the first spawn behind
    // an explicit user confirmation, persisted per profile.
    if (spawnDef.model !== undefined && requiresCostConfirmation(spawnDef.model)) {
      const profile = activeProfile(ctx.cwd);
      if (!isModelConfirmed(profile, spawnDef.model)) {
        const confirmed = await ctx.ui.confirm(
          "Confirm paid model",
          `${spawnDef.model} is API-only (~$10 in / $50 out per 1M tokens). Spawn anyway?`,
        );
        if (!confirmed) return `spawn cancelled: ${spawnDef.model} not confirmed by user`;
        confirmModel(profile, spawnDef.model);
      }
    }
    const record = await managerFor(ctx).spawn(spawnDef, task, {
      worktree,
      ...(ticket !== undefined && ticket !== "" ? { ticket } : {}),
    });
    // No spawn card — the live widget already shows the new agent; a card
    // lands only once it settles.
    return record;
  };

  /**
   * "Become" an agent: record it as active and adopt its model + effort,
   * resolved through the same auth-aware path real spawns use, so "become"
   * adopts a model that actually runs. A resolution failure is surfaced.
   */
  const useAgent = async (name: string, ctx: ExtensionContext): Promise<void> => {
    activeAgent = name;
    pi.appendEntry(ACTIVE_ENTRY, { name });
    let note = "";
    const def = wiring.loadDefs(ctx.cwd).get(name);
    if (def !== undefined && wiring.applyPersona !== undefined) {
      let resolvedDef: AgentDef | undefined = def;
      if (wiring.resolveDef !== undefined) {
        const resolved = wiring.resolveDef(def, ctx);
        if (typeof resolved === "string") {
          resolvedDef = undefined;
          note = resolved;
        } else {
          resolvedDef = resolved;
        }
      }
      if (resolvedDef !== undefined) note = await wiring.applyPersona(pi, resolvedDef, ctx);
    }
    // An explicit become adopts the def's tool surface too — the same
    // allowlist a spawned child gets. Only this explicit path restricts.
    if (def !== undefined) {
      const tools = allowedToolsFor(def, activeProfile(ctx.cwd));
      pi.setActiveTools(tools);
      explicitBecome = true;
      ctx.ui.notify(`persona ${name}: tools restricted to ${tools.join(", ")}`, "info");
    }
    ctx.ui.notify(
      note === "" ? `agent: now acting as ${name}` : `agent: now acting as ${name} (${note})`,
      "info",
    );
  };

  // The one turn-boundary injection point, so the three blocks compose
  // instead of last-writer-wins on systemPrompt: 1. persona (while a
  // non-neutral agent is active), 2. parent notes drained from the reply dir
  // (child side), 3. settled-agent notices, drained once (parent side).
  pi.on("before_agent_start", async (event, ctx) => {
    const blocks: string[] = [];
    if (activeAgent !== DEFAULT_AGENT) {
      const def = wiring.loadDefs(ctx.cwd).get(activeAgent);
      if (def !== undefined && def.prompt.trim() !== "") blocks.push(personaBlock(def));
    }
    const notes = askChannel?.drain?.() ?? [];
    if (notes.length > 0) blocks.push(parentNotesText(notes));
    if (settledNotices.length > 0) {
      blocks.push(settledNoticesBlock(settledNotices.splice(0).map((notice) => notice.text)));
    }
    if (blocks.length === 0) return undefined;
    return { systemPrompt: `${event.systemPrompt}\n\n${blocks.join("\n\n")}` };
  });

  // Refresh live ctx + reset active agent, seed the roster dir, and surface
  // malformed defs as warnings — never fatal.
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    liveCtx = ctx;
    activeAgent = DEFAULT_AGENT;
    explicitBecome = false;
    const profile = activeProfile(ctx.cwd);
    widgetPrefs = readWidgetPrefs(profile, (message) => ctx.ui.notify(message, "warning"));
    if (ctx.mode === "tui") mountWidget(ctx);
    // Deferred a tick past first paint — none of this gates the turn.
    // seedRoster runs first so the later loadDefs sees the seeded files.
    setTimeout(() => {
      for (const notice of seedRoster()) ctx.ui.notify(notice, "warning");
      for (const diagnostic of wiring.diagnostics?.(ctx.cwd) ?? []) {
        ctx.ui.notify(
          `subagents: skipped malformed agent def ${diagnostic.file} — ${diagnostic.reason}`,
          "warning",
        );
      }
      const knownTools = knownToolSet(pi);
      const knownProfiles = new Set<string>([DEFAULT_PROFILE, profile, ...listProfiles()]);
      for (const [name, def] of wiring.loadDefs(ctx.cwd)) {
        for (const issue of lintAgentDef(`${name}.md`, def, knownTools, knownProfiles, profile)) {
          ctx.ui.notify(issue, "warning");
        }
      }
      // A dead role key or unavailable model warns and falls back to the
      // role's `.md` default (never crashes the roster).
      resolveRoleOverrides(profile, {
        auth: readAuthMap(),
        now: Date.now(),
        onBadKey: (message) => ctx.ui.notify(message, "warning"),
      });
    }, 0);
  });

  pi.on("session_shutdown", async (_event, _ctx): Promise<void> => {
    if (widgetTimer !== undefined) {
      clearInterval(widgetTimer);
      widgetTimer = undefined;
    }
    // stop every running child and prune every isolated worktree, so a
    // session exit never orphans a child process or leaks a worktree.
    await Promise.all([...managers.values()].map((manager) => manager.shutdown()));
  });

  // Model-facing routing catalog: every loaded def as a compact
  // `name — description` row appended to the tool description. Static at
  // registration, so a roster edit refreshes it only on session restart.
  let catalog = "";
  try {
    const rows = [...wiring.loadDefs(process.cwd()).values()].map((def) =>
      catalogLine(def.name, def),
    );
    if (rows.length > 0) catalog = ` Agents: ${rows.join("; ")}.`;
  } catch {
    // Unreadable defs — register the tool without a catalog rather than fail.
  }
  const agentCard = genericToolCard({
    target: (args): string => {
      const op = strArg(args, "op") ?? "";
      const ref = strArg(args, "id") ?? strArg(args, "name") ?? "";
      return ref === "" ? op : `${op} ${ref}`;
    },
  });
  pi.registerTool({
    name: "agent",
    label: "Subagent",
    description:
      "Background subagents. op:spawn name+task starts one (name is an agent def) — it " +
      "runs in place by default, or pass worktree:true to isolate it in a git worktree " +
      "for parallel/risky edits, and ticket:<id> to bind it to a task so a clean merge " +
      "auto-closes that ticket; op:list shows active agents; op:status id shows one " +
      "agent's state + recent activity while it runs, and returns its full final answer " +
      "once it is done; op:wait id blocks until the agent finishes and returns its result " +
      "(prefer this over polling op:status in a loop — pass timeoutS for a bounded recheck " +
      "that returns live status instead); op:cancel id aborts a running agent (it settles " +
      "as failed, an isolated worktree is discarded); op:send id message:… delivers a note " +
      "a running agent reads at its next turn; op:merge id folds a finished " +
      "isolated agent's worktree into the working tree and prunes it; op:prune id discards " +
      "a worktree; op:collisions tickets:[…] previews which of a batch's tickets touch " +
      "overlapping files and recommends a serialization order. When an agent settles you " +
      "are notified on your next turn — no need to poll. A footer pill tracks running agents." +
      catalog,
    parameters,
    ...toolCardRenderers("agent", agentCard),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (params.op === "ask") {
        // Routes a clarifying question up to the parent instead of guessing.
        // Fails closed — no channel or no answer yields UNRESOLVED, never an
        // invented answer.
        const question = params.question?.trim() ?? "";
        if (question === "") return fail("op:ask requires a question");
        if (askChannel === undefined) return ok(ASK_NO_PARENT, { op: "ask" });
        const result = await askChannel.ask(question);
        // Any unsolicited parent notes (op:send) ride along with the answer.
        const notes = askChannel.drain?.() ?? [];
        const answer = result.resolved ? result.answer : ASK_TIMED_OUT;
        return ok(notes.length === 0 ? answer : `${answer}\n\n${parentNotesText(notes)}`, {
          op: "ask",
        });
      }
      const manager = managerFor(ctx);
      if (params.op === "list") {
        const records = manager.list();
        // A finished agent's line hints at where its answer lives.
        const lines = records.map((record) =>
          record.result !== undefined && (record.status === "done" || record.status === "failed")
            ? `${renderRecord(record)}  (op:status ${record.id} for result)`
            : renderRecord(record),
        );
        return ok(records.length === 0 ? "no active agents" : lines.join("\n"), {
          op: "list",
          count: records.length,
        });
      }
      if (params.op === "collisions") {
        const report = collisionReport(ctx.cwd, params.tickets);
        return ok(renderCollisionReport(report), {
          op: "collisions",
          count: report.scopes.length,
        });
      }
      if (params.op === "status") {
        if (params.id === undefined || params.id === "") return fail("op:status requires an id");
        const record = manager.status(params.id);
        if (record === undefined) return fail(`no agent ${params.id}`);
        // A settled status just delivered the outcome — its push notice is moot.
        if (record.status === "done" || record.status === "failed") dropSettledNotice(record.id);
        return ok(statusText(record), { op: "status", id: record.id });
      }
      if (params.op === "wait") {
        if (params.id === undefined || params.id === "") return fail("op:wait requires an id");
        if (manager.status(params.id) === undefined) return fail(`no agent ${params.id}`);
        // A caller-supplied timeoutS bounds the block for a recheck (live
        // status on expiry, never an error); junk values fall back to the default.
        const timeoutMs =
          params.timeoutS !== undefined && Number.isFinite(params.timeoutS) && params.timeoutS > 0
            ? Math.min(params.timeoutS * 1_000, WAIT_TIMEOUT_MS)
            : WAIT_TIMEOUT_MS;
        const settled = await waitForSettle(manager, params.id, timeoutMs);
        if (settled === undefined) return fail(`no agent ${params.id}`);
        // The model just read this settle — drop its queued push notice.
        dropSettledNotice(settled.id);
        return ok(statusText(settled), { op: "wait", id: settled.id });
      }
      if (params.op === "cancel") {
        if (params.id === undefined || params.id === "") return fail("op:cancel requires an id");
        const record = manager.status(params.id);
        if (record === undefined) return fail(`no agent ${params.id} — nothing to cancel`);
        if (record.status === "done" || record.status === "failed") {
          return fail(`${params.id} already settled (${record.status}) — nothing to cancel`);
        }
        manager.cancel(params.id);
        const discard = record.isolated === true ? "; its worktree is discarded" : "";
        return ok(`cancelling ${params.id} (${record.name}) — it settles as failed${discard}`, {
          op: "cancel",
          id: params.id,
        });
      }
      if (params.op === "send") {
        if (params.id === undefined || params.id === "") return fail("op:send requires an id");
        const text = params.message?.trim() ?? "";
        if (text === "") return fail("op:send requires a message");
        const record = manager.status(params.id);
        if (record === undefined) return fail(`no agent ${params.id} — nothing to send to`);
        if (record.status === "done" || record.status === "failed") {
          return fail(
            `${params.id} already settled (${record.status}) — message not delivered; ` +
              `op:status ${params.id} for its result`,
          );
        }
        // Down the reply-dir channel (NOT stdin — the child's stdin closed at
        // launch). Fail closed: report non-delivery instead of pretending.
        if (!manager.post(params.id, text)) {
          return fail(`${params.id} has no live channel — message not delivered`);
        }
        return ok(
          `sent to ${params.id} (${record.name}) — it reads the note at its next turn ` +
            `(or its next op:ask)`,
          { op: "send", id: params.id },
        );
      }
      if (params.op === "merge" || params.op === "prune") {
        if (params.id === undefined || params.id === "") {
          return fail(`op:${params.op} requires an id`);
        }
        // Snapshot before the merge deletes the record (card name).
        const target = params.op === "merge" ? manager.status(params.id) : undefined;
        const result: MergeResult =
          params.op === "merge" ? await manager.merge(params.id) : await manager.prune(params.id);
        if (!result.ok) return fail(result.reason ?? `op:${params.op} failed`);
        let closeNote = "";
        if (params.op === "merge") {
          emitCard({
            kind: "merged",
            id: params.id,
            name: target?.name ?? params.id,
            noop: result.noop === true,
          });
          // A no-op merge (agent changed nothing) never auto-closes the ticket.
          if (result.noop !== true && target?.ticket !== undefined) {
            closeNote = ` · ${closeTicket(ctx.cwd, target.ticket).note}`;
          }
        }
        const message =
          params.op === "prune"
            ? `pruned ${params.id}'s worktree`
            : result.noop === true
              ? `${params.id} made no changes — nothing to merge (worktree pruned)`
              : `merged ${params.id} into the working tree and pruned its worktree${closeNote}`;
        return ok(message, { op: params.op, id: params.id });
      }
      // Defense-in-depth: an explicitly become'd persona without
      // delegate:true must not spawn even if the tool is still reachable.
      if (explicitBecome) {
        const activeDef = wiring.loadDefs(ctx.cwd).get(activeAgent);
        if (activeDef === undefined || activeDef.delegate !== true) {
          const tools =
            activeDef === undefined
              ? [...DEFAULT_CHILD_TOOLS]
              : allowedToolsFor(activeDef, activeProfile(ctx.cwd));
          return fail(
            `persona '${activeAgent}' cannot spawn subagents — its tools: ${tools.join(", ")}`,
          );
        }
      }
      if (params.name === undefined || params.name === "") return fail("op:spawn requires a name");
      if (params.task === undefined || params.task === "") return fail("op:spawn requires a task");
      const result = await spawnAgent(
        params.name,
        params.task,
        ctx,
        params.worktree === true,
        params.ticket,
      );
      if (typeof result === "string") return fail(result);
      const where = result.isolated ? `worktree ${result.worktree}` : "the working tree (in place)";
      return ok(`spawned ${result.id} (${result.name}) in ${where}`, {
        op: "spawn",
        id: result.id,
      });
    },
  });

  // Non-interactive contexts get a text roster + active-agent readout instead
  // of the picker.
  pi.registerCommand("agents", {
    description: "Agent roster picker: enter=use · b=bg task · e=edit · esc",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        // The roster editor and the drilldown below are reachable only from a
        // command, so both load on first use rather than on every session start.
        const { rosterTableText } = await import("./ui.ts");
        ctx.ui.notify(
          `active agent: ${activeAgent}\n${rosterTableText(activeProfile(ctx.cwd))}`,
          "info",
        );
        return;
      }
      const rows = buildAgentRows(ctx.cwd, activeAgent);
      // The hovered row drills into a settings pane (model · tools · effort ·
      // source). `framed` drops the inner hint — the frame draws the legend
      // on its bottom rule.
      const action = await mountBoard<AgentAction | undefined>(
        ctx,
        (done) => {
          const defs = loadAllDefs(ctx.cwd);
          const fg: Fg = boundTheme(ctx.ui.theme).fg;
          const details = new Map<string, LineBuilder>();
          for (const row of rows) {
            const def = defs.get(row.value);
            if (def === undefined) continue;
            const input = settingsInputFor(pi, ctx, def);
            // Width-aware so long values wrap in place rather than being
            // clipped by the outer clampLines.
            details.set(row.value, (w) => [
              fg("dim", rule()(Math.min(SETTINGS_SEP_WIDTH, w))[0] ?? ""),
              ...renderAgentSettings(def, input, fg, w),
            ]);
          }
          return createAgentPicker(rows, getSelectListTheme(), done, details, true);
        },
        { height: "centered", title: "agents", legend: () => [`↑↓ move · ${PICKER_HINT}`] },
      );
      if (action === undefined) return;
      if (action.kind === "use") {
        await useAgent(action.name, ctx);
        return;
      }
      if (action.kind === "edit") {
        // `e` opens the HOVERED agent's editor directly, not the full
        // roster list. Every picker row is a roster role, so the guard passes.
        // The editor also toggles the role's tools (buildToolsEditor).
        if (isRoleId(action.name)) {
          const { editRole } = await import("./ui.ts");
          await editRole(ctx, activeProfile(ctx.cwd), action.name, buildToolsEditor(pi, ctx));
        }
        return;
      }
      // Centered (runForm), matching the centered `/agents` board it drills in
      // from — escape aborts cleanly (no spawn), same as an empty submission.
      const form = await runForm(
        ctx,
        [{ kind: "input", key: "task", title: `Background task for ${action.name}` }],
        undefined,
        "centered",
      );
      if (form.aborted) return;
      const task = form.values["task"] ?? "";
      if (task.trim() === "") return;
      const result = await spawnAgent(action.name, task.trim(), ctx);
      if (typeof result === "string") ctx.ui.notify(result, "error");
      else ctx.ui.notify(`spawned ${result.id} (${result.name}) — background`, "info");
    },
  });

  // /subagents — live monitor overlay for RUNNING instances (distinct from
  // /agents, which picks roster defs). Reached via alt+a or the command
  // (mobile-reachable, non-chord path); both hit `openAgentMonitor`.
  const openAgentMonitor = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    const manager = managerFor(ctx);
    // Live records unioned with the history log (finished runs a merge/prune
    // already cleared). Live wins on id so a row shows its freshest state.
    const byId = new Map<string, AgentRecord>();
    for (const record of manager.history()) byId.set(record.id, record);
    for (const record of manager.list()) byId.set(record.id, record);
    const records = [...byId.values()].toSorted((a, b) => a.startedAt - b.startedAt);
    if (records.length === 0) {
      ctx.ui.notify("no subagents this session", "info");
      return;
    }
    // Resolve each def's settings once on open rather than on every poll tick.
    const defs = loadAllDefs(ctx.cwd);
    const summaries = new Map<string, string>();
    for (const [name, def] of defs) {
      summaries.set(name, agentSettingsSummary(def, settingsInputFor(pi, ctx, def)));
    }
    const { createDrilldown } = await import("./drilldown.ts");
    await ctx.ui.custom<undefined>(
      (tui, theme, _keybindings, done) =>
        boardWithSeparator(
          createDrilldown({
            records,
            // Live record first, else the history-log snapshot.
            status: (id) => manager.status(id) ?? manager.historyEntry(id),
            now: () => Date.now(),
            cancel: (id) => manager.cancel(id),
            merge: (id) => manager.merge(id),
            prune: (id) => manager.prune(id),
            settings: (name) => summaries.get(name),
            fg: boundTheme(theme).fg,
            listTheme: getSelectListTheme(),
            requestRender: () => {
              tui.requestRender();
            },
            done,
          }),
        ),
      { overlay: false },
    );
  };
  pi.registerShortcut("alt+a", {
    description:
      "Subagent monitor: read output · merge/prune finished (↑↓ select · enter open · x abort · m merge · p prune)",
    handler: openAgentMonitor,
  });
  pi.registerCommand("subagents", {
    description:
      "Subagent monitor: read output · merge/prune finished (↑↓ select · enter open · x abort · m merge · p prune)",
    handler: async (_args, ctx) => {
      await openAgentMonitor(ctx);
    },
  });

  // /ultracode session orchestration toggle (directive injection + reset).
  registerUltracode(pi);
}

export default function (pi: ExtensionAPI): void {
  registerSubagents(pi, realWiring);
}
