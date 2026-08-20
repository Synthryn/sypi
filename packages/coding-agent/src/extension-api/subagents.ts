/**
 * Subagents surface: the roster seed lifecycle (hash-sidecar edit protection),
 * the reviewer cross-vendor rule and spawn resolution, and def loading and
 * validation for the subagent roster.
 */

// ── seed lifecycle ──

/** Sidecar sentinel marking a roster file as hand-edited. */
export { SEED_EDITED } from "../core/subagent-roster-seed.ts";
/** Options for seedSubagentRoster: target dir plus deterministic test seams. */
export type { SeedRosterOptions } from "../core/subagent-roster-seed.ts";
/** Seed bundled roster defs without following linked roster state. */
export { seedSubagentRoster } from "../core/subagent-roster-seed.ts";
/** Mark a roster file hand-edited under the same lock used by seeding. */
export { markRosterFileEdited } from "../core/subagent-roster-seed.ts";
/** Rewrite one roster file and anchor its edit while holding the seed lock. */
export { rewriteRosterFileEdited } from "../core/subagent-roster-seed.ts";

// ── reviewer rule and spawn resolution ──

/** Vendor family of a SyPi provider (openai-codex is still openai). */
export { vendorOf } from "../core/subagent-host-policy.ts";
/** Clamp + assert the reviewer invariants; throws on a same-vendor pick. */
export { enforceReviewerRule } from "../core/subagent-host-policy.ts";
/** The reviewer rule: cross-vendor always, never `max` effort. */
export { pickReviewer } from "../core/subagent-host-policy.ts";
/** Return an explicitly configured OpenRouter fallback, if one exists. */
export { openrouterBackstop } from "../core/subagent-host-policy.ts";
/** Options for resolveSpawnDef. */
export type { SubagentResolveSpawnOptions } from "../core/subagent-host-policy.ts";
/**
 * Resolve a def's model at spawn time, applying the reviewer cross-vendor rule
 * and walking primary → fallback. Use this to launch a roster def; the plain
 * `resolveSubagentDefinition` below is the same walk without the reviewer rule,
 * for a def the caller has already routed.
 */
export { resolveSpawnDef } from "../core/subagent-host-policy.ts";
// ── def loading and validation ──

/** Parse one fallback reference: `provider/model[@effort]`, or a bare alias. */
export { parseSubagentFallbackRef } from "../core/subagent-roster-files.ts";
/** Typebox gate for one fallback step from outside. */
export { SubagentFallbackStepSchema } from "../core/subagent-roster-files.ts";
/** Validate one fallback step against its schema. */
export { validateSubagentFallbackStep } from "../core/subagent-roster-files.ts";
/** Typebox gate for anything def-shaped from outside. */
export { SubagentAgentDefSchema } from "../core/subagent-roster-files.ts";
/** Validate one agent def against its schema. */
export { validateSubagentAgentDef } from "../core/subagent-roster-files.ts";
/** Semantic lint of one agent def against the live tool + profile sets. */
export { lintSubagentDefinition } from "../core/subagent-roster-files.ts";
/** Read one user roster file. */
export { readSubagentRosterFile } from "../core/subagent-roster-files.ts";
/** Rewrite one user roster file only when its current contents can be read. */
export { rewriteSubagentRosterFile } from "../core/subagent-roster-files.ts";
/** Retired user-agent location, kept only so callers can assert it is unused. */
export { subagentUserAgentsDir } from "../core/subagent-roster-files.ts";

// ── core def types ──

/** Core subagent def, fallback, role, and effort types. */
export type {
  SubagentAgentDef,
  SubagentAgentDefDiagnostic,
  SubagentFallbackStep,
  SubagentEffortLevel,
  SubagentRoleId,
} from "../core/subagent-facade.ts";

// ── facade ──

/** Defaults and validation for user-configurable subagent orchestration. */
export { DEFAULT_SUBAGENT_SETTINGS, normalizeSubagentSettings } from "../core/subagent-settings.ts";
export type { SubagentSettings } from "../core/subagent-settings.ts";

/** Keep a settled agent visible long enough for its result to be noticed. */
export { SUBAGENT_FINISHED_TTL_MS } from "../core/subagent-facade.ts";
/** A human-readable miss naming every catalog consulted. */
export { describeSubagentCatalogMiss } from "../core/subagent-facade.ts";
/** Resolve the effective product profile for a child launch. */
export { resolveSubagentProfile } from "../core/subagent-facade.ts";
/** Project an effective profile onto the child-runtime contract. */
export { toSubagentProfile } from "../core/subagent-facade.ts";
/** Core agent record, source, channel, usage, and profile types. */
export type {
  SubagentAgentRecord,
  SubagentAuthMap,
  SubagentAgentSource,
  SubagentMergeResult,
  SubagentUsageAccount,
  SubagentUsageReporter,
  SubagentChildUsage,
  SubagentStatus,
  SubagentProfile,
  SubagentStyle,
  SubagentRoleConfig,
} from "../core/subagent-facade.ts";

// ── runtime ──

/** Stable runtime boundary for subagent adapters: host-provided policy + presentation. */
export {
  createSubagentAdapterBinding,
  createSubagentAdapterHost,
  createSubagentAdapterRegistration,
  SubagentAdapterBinding,
  SubagentAdapterHost,
  SubagentAdapterRegistration,
} from "../core/subagent-runtime.ts";
/** Adapter runtime contracts. */
export type {
  SubagentAdapterBindingOptions,
  SubagentAdapterHostOptions,
  SubagentAdapterRegistrationOptions,
  SubagentRuntimeChild,
  SubagentRuntimeOptions,
  SubagentRuntimeProfile,
  SubagentRuntimeSession,
  SubagentRuntimeSurface,
} from "../core/subagent-runtime.ts";
/** Host an interactive tool whose registration flushes per session. */
export {
  createInteractiveToolRegistration,
  InteractiveToolHost,
  InteractiveToolRegistration,
} from "../core/interactive-tool-host.ts";
export type { InteractiveToolSession } from "../core/interactive-tool-host.ts";

// ── roster policy ──

/** Tool spec shape: a flat list or a per-profile map with a `base` list. */
export type { ToolsSpec } from "../core/subagent-roster-policy.ts";
/** Resolve a def's tool spec for a profile. */
export { resolveTools } from "../core/subagent-roster-policy.ts";
/** Built-in tool names any subagent may call. */
export { BUILTIN_TOOL_NAMES } from "../core/subagent-roster-policy.ts";
/** Optional tools a roster may offer, cataloged by name. */
export { ROSTER_OPTIONAL_TOOL_CATALOG } from "../core/subagent-roster-policy.ts";
/** Union a live registry with the builtin names. */
export { rosterKnownTools } from "../core/subagent-roster-policy.ts";
/** Lint a def's tool allowlist against the live known tools and profiles. */
export { lintRosterTools } from "../core/subagent-roster-policy.ts";

// ── roster preferences ──

/** Built-in roster role ids. */
export { SUBAGENT_ROLE_IDS } from "../core/subagent-roster-preferences.ts";
/** Strongest recommendation tier: deep work, end-to-end work, and coordination. */
export { SUBAGENT_HARD_ROLES } from "../core/subagent-roster-preferences.ts";
/** Default per-profile roster prefs (seeded once, independently of the store). */
export { seedSubagentRosterPrefs } from "../core/subagent-roster-preferences.ts";
/** Narrow unknown JSON into valid roster prefs (seeds fill the gaps). */
export { parseSubagentRosterPrefs } from "../core/subagent-roster-preferences.ts";
/** Read one profile's roster prefs (seeded defaults when unset). */
export { readSubagentRosterPrefs } from "../core/subagent-roster-preferences.ts";
/** Update one profile's prefs read-modify-write under a lock. */
export { updateSubagentRosterPrefs } from "../core/subagent-roster-preferences.ts";
/** Persist a per-role override into `profile.subagents`. */
export { setSubagentRoleOverride } from "../core/subagent-roster-preferences.ts";
/** Resolve per-role overrides from the profile's `subagents` block. */
export { resolveSubagentRoleOverrides } from "../core/subagent-roster-preferences.ts";
/** Options for resolveSubagentRoleOverrides. */
export type { SubagentOverrideResolveOptions } from "../core/subagent-roster-preferences.ts";
/** Read roster prefs with the profile overrides already folded in. */
export { readResolvedSubagentRosterPrefs } from "../core/subagent-roster-preferences.ts";
/** Persist the user's cost confirmation for a model (per profile). */
export { confirmSubagentModel } from "../core/subagent-roster-preferences.ts";
/** Has the user already cost-confirmed this model for the profile? */
export { isSubagentModelConfirmed } from "../core/subagent-roster-preferences.ts";
/** Persist the one-time orchestrator model-level selection. */
export { confirmSubagentModelSelection } from "../core/subagent-roster-preferences.ts";
/** Has the profile completed the one-time orchestrator model-level selection? */
export { isSubagentModelSelectionConfirmed } from "../core/subagent-roster-preferences.ts";
/** Roster prefs and override types. */
export type {
  SubagentRosterPrefs,
  SubagentRosterPreset,
  SubagentRoleOverride,
  SubagentRoleOverrideRaw,
  SubagentRoutingPolicy,
} from "../core/subagent-roster-preferences.ts";

// ── auth policy ──

/** Read the session auth map used for availability checks. */
export { readSubagentAuthMap } from "../core/subagent-auth-policy.ts";
/** Auth key namespaces a provider stores its keys under. */
export { subagentAuthKeysFor } from "../core/subagent-auth-policy.ts";
/** Is the provider authed (present and credential-valid)? */
export { subagentProviderAuthed } from "../core/subagent-auth-policy.ts";
/** Is one credential value plausibly valid at `now`? */
export { subagentCredentialValid } from "../core/subagent-auth-policy.ts";
/** Keep only `provider/model` keys whose provider is authed. */
export { gateSubagentOfferedModels } from "../core/subagent-auth-policy.ts";
/** Session-scoped "authed but engine unavailable" markers. */
export { createSubagentQuirkRegistry } from "../core/subagent-auth-policy.ts";
/** Session-scoped runtime-exhaustion markers (provider cooldowns). */
export { createSubagentCooldownRegistry } from "../core/subagent-auth-policy.ts";
/** Quota/rate-limit signal text recognized as provider exhaustion. */
export { isSubagentExhaustionSignal } from "../core/subagent-auth-policy.ts";
/** Stable availability key for one fallback step. */
export { subagentStepKey } from "../core/subagent-auth-policy.ts";
/** Availability of one step: authed / not-authed / engine-unavailable / cooling-down. */
export { subagentStepAvailability } from "../core/subagent-auth-policy.ts";
/** Decay an effort level one step when its model is hard-tier. */
export { decaySubagentEffort } from "../core/subagent-auth-policy.ts";
/** Walk a def's fallback chain to the first available step. */
export { walkSubagentFallback } from "../core/subagent-auth-policy.ts";
/** Auth-state and walk types. */
export type {
  SubagentAuthState,
  SubagentCooldownRegistry,
  SubagentQuirkRegistry,
  SubagentWalkResult,
  SubagentWalkSkip,
} from "../core/subagent-auth-policy.ts";

// ── host policy ──

/** Ordered effort levels, cheapest first. */
export { SUBAGENT_EFFORTS } from "../core/subagent-facade.ts";
/** Is a value a built-in roster role id? */
export { isSubagentRole } from "../core/subagent-host-policy.ts";
/** Is a value a valid subagent effort level? */
export { isSubagentEffortLevel } from "../core/subagent-facade.ts";
/** Parse one `.md` agent definition into a def. */
export { parseSubagentDefinition } from "../core/subagent-host-policy.ts";
/** Global roster directory under product state. */
export { subagentRosterDir } from "../core/subagent-host-policy.ts";
/** Project agents dir, undefined when the project is untrusted. */
export { projectSubagentAgentsDir } from "../core/subagent-host-policy.ts";
/** Load defs from explicit directories, reporting malformed files. */
export { loadSubagentDefinitions } from "../core/subagent-host-policy.ts";
/** Load the global + project roster defs for one cwd. */
export { loadAllSubagentDefinitions } from "../core/subagent-host-policy.ts";
/** Load the seeded roster defs for one cwd without following linked state. */
export { subagentRosterDefs } from "../core/subagent-host-policy.ts";
/**
 * Resolve aliases and the authenticated fallback chain for a def whose routing
 * is already settled. `resolveSpawnDef` is the launch-time entry point; this
 * one skips the reviewer cross-vendor rule.
 */
export { resolveSubagentDefinition } from "../core/subagent-host-policy.ts";
/** Routing policy of the active preset for this cwd's profile. */
export { activeSubagentRouting } from "../core/subagent-host-policy.ts";
/** Is this `provider/model` ref API-only, needing an explicit user ack? */
export { requiresSubagentCostConfirmation } from "../core/subagent-host-policy.ts";
/** Has the profile already cost-confirmed this model ref? */
export { isSubagentModelCostConfirmed } from "../core/subagent-host-policy.ts";
/** Persist the profile's cost confirmation for a model ref. */
export { confirmSubagentModelCost } from "../core/subagent-host-policy.ts";
/** Validate `profile.subagents` role overrides; bad keys warn via `onBadKey`. */
export { validateSubagentRoleOverrides } from "../core/subagent-host-policy.ts";
/** Prompt-source scope of a def: built-in, user, or project. */
export { subagentDefinitionSource } from "../core/subagent-host-policy.ts";
/** The persona block appended to the system prompt while a def is active. */
export { subagentPersonaBlock } from "../core/subagent-host-policy.ts";
/** The text an op:ask with no channel fails closed to. */
export { SUBAGENT_ASK_NO_PARENT } from "../core/subagent-host-policy.ts";
/** The text an unanswered op:ask fails closed to. */
export { SUBAGENT_ASK_TIMED_OUT } from "../core/subagent-host-policy.ts";
/** Render unsolicited parent notes for the child's prompt. */
export { subagentParentNotesText } from "../core/subagent-host-policy.ts";
/** One record rendered as the model-facing `op:list` line. */
export { renderSubagentRecord } from "../core/subagent-host-policy.ts";
/** The settled notice a finished child pushes to the parent. */
export { subagentSettledNotice } from "../core/subagent-host-policy.ts";
/** The pushed-notice block appended at the parent's next turn boundary. */
export { subagentSettledNoticesBlock } from "../core/subagent-host-policy.ts";
/** The model-facing status text for one record. */
export { subagentStatusText } from "../core/subagent-host-policy.ts";
/** Bounded wait for one child settle before failing closed. */
export { SUBAGENT_WAIT_TIMEOUT_MS } from "../core/subagent-host-policy.ts";
/** Resolve when a child settles, bounded by `timeoutMs` or the caller's signal. */
export { waitForSubagentSettle } from "../core/subagent-host-policy.ts";
/** Record an exhaustion signal against a def's provider. */
export { noteSubagentExhaustion } from "../core/subagent-host-policy.ts";
/** Options for resolveSubagentDefinition. */
export type { ResolveSubagentDefinitionOptions } from "../core/subagent-host-policy.ts";

// ── roster files ──

/** Parse a def's tools frontmatter into a tool spec. */
export { parseSubagentRosterTools } from "../core/subagent-roster-files.ts";
/** Rewrite a def file's tools frontmatter, preserving the seed-sidecar edit anchor. */
export { rewriteSubagentRosterTools } from "../core/subagent-roster-files.ts";

// ── roster UI ──

/** The `/agents` picker list over the live roster. */
export { createAgentPicker } from "../core/subagent-roster-ui.ts";
/** The tools toggle board over a known tool set. */
export { createToolsToggle } from "../core/subagent-roster-ui.ts";
/** One fallback step as readable text. */
export { describeSubagentStep } from "../core/subagent-roster-ui.ts";
/** Offered model keys for a role given the live auth. */
export { offeredSubagentModelKeys } from "../core/subagent-roster-ui.ts";
/** Parse a `provider/model` key into its provider and model parts. */
export { parseSubagentModelKey } from "../core/subagent-facade.ts";
/** The shared picker hint legend. */
export { PICKER_HINT } from "../core/subagent-roster-ui.ts";
/** The package-owned roster editor (picker, tools toggle, prefs store). */
export { SubagentRosterEditor } from "../core/subagent-roster-ui.ts";
/** Chrome strings for the tools toggle scope. */
export { toolsToggleChrome } from "../core/subagent-roster-ui.ts";
/** Roster UI host and editor types. */
export type {
  AgentAction,
  SubagentRosterPreferences,
  SubagentRosterUiHost,
  ToolsEditor,
  ToolsPickResult,
  ToolsPickScope,
} from "../core/subagent-roster-ui.ts";

// ── manager and child ──

/** The lifecycle registry: spawn, list, status, merge, prune, cancel, rename. */
export { AgentManager } from "../core/subagent-manager.ts";
/** Is a record still running or blocked on an approval? */
export { isActiveAgent } from "../core/subagent-manager.ts";
/** The footer pill rolling the live agent count up. */
export { renderPill } from "../core/subagent-manager.ts";
/** Manager types. */
export type {
  AgentActivitySnapshot,
  AgentHandle,
  ManagerDeps,
  SubagentAgentSnapshot,
} from "../core/subagent-manager.ts";
/** Sequenced lifecycle events for one bounded subagent run. */
export {
  createSubagentEventBuffer,
  type SubagentEvent,
  type SubagentEventArtifact,
  type SubagentEventBuffer,
  type SubagentEventBufferOptions,
  type SubagentEventDeliveryError,
  type SubagentEventCursor,
  type SubagentEventEnvelope,
  type SubagentEventReplay,
  type SubagentEventStream,
  type SubagentEventSubscribeOptions,
  type SubagentEventSubscription,
  type SubagentInputRequest,
  type SubagentRunStatus,
} from "../core/subagent-events.ts";
/** Shared multi-agent activity and decision seam for optional operator surfaces. */
export { RemoteAgentRegistry, remoteAgentRegistry } from "../core/remote-agent-registry.ts";
/** Remote multi-agent provider, command, snapshot, event, and decision contracts. */
export type {
  RemoteAgentCommand,
  RemoteAgentProvider,
  RemoteAgentRegistryEvent,
  RemoteAgentSnapshot,
  RemoteDecisionKind,
  RemoteDecisionRequest,
  RemoteDecisionResponder,
  RemoteDecisionResponse,
} from "../core/remote-agent-registry.ts";
/** Default child tool allowlist. */
export { DEFAULT_CHILD_TOOLS } from "../core/subagent-child.ts";
/** Effective tool allowlist for a def under a profile. */
export { allowedToolsFor } from "../core/subagent-child.ts";
/** Args for a headless `sypi --mode json` child launch. */
export { childArgs } from "../core/subagent-child.ts";
/** Env for a child launch (channel markers, state root, tool restrictions). */
export { childEnv } from "../core/subagent-child.ts";
/** One compact `name — description` catalog row. */
export { catalogLine } from "../core/subagent-child.ts";
/** The child's system prompt from its def + profile style. */
export { buildChildPrompt } from "../core/subagent-child.ts";
/** Human-readable failure reason from a child exit. */
export { childFailureReason } from "../core/subagent-child.ts";
/** Launch a background child and return its handle. */
export { launchChild } from "../core/subagent-child.ts";
/** Child types. */
export type { ChildHandle, ChildOutcome } from "../core/subagent-child.ts";

// ── channel ──

/** Wire `type` discriminants (child→parent up, parent→child down) and helpers. */
export {
  CHILD_MESSAGE,
  CHILD_MESSAGE_REPLY,
  NOTE_FILE_PREFIX,
  PARENT_CANCEL,
  PARENT_NOTE,
  PERM_REPLY,
  PERM_REQUEST,
  describeQuery,
  messageReply,
  parentCancelMetadata,
  parentCancel,
  parentNote,
  parseChildControl,
  parseMessageReply,
  parseParentCancelMetadata,
  parseParentCancel,
  parseParentNote,
  permReply,
} from "../core/subagent-channel.ts";
/** Channel types. */
export type {
  ChildControl,
  ChildMessage,
  ChildMessageKind,
  MessageReply,
  ParentCancelMetadata,
  ParentCancelRequest,
  ParentNote,
  PermDecision,
  PermQuery,
  PermReply,
  PermRequest,
} from "../core/subagent-channel.ts";

// ── question ──

/** How long a child waits on an escalated question before failing closed. */
export { ASK_TIMEOUT_MS } from "../core/subagent-question.ts";
/** Build a per-child question channel over an injected reply dir. */
export { createQuestionChannel } from "../core/subagent-question.ts";
/** The live ask channel, present only inside a subagent child. */
export { autoQuestionChannel } from "../core/subagent-question.ts";
/** Question channel types. */
export type { AskResult, QuestionChannel, QuestionChannelDeps } from "../core/subagent-question.ts";

// ── stream and usage ──

/** The tail-bullet used in collapsed stream lines. */
export { TAIL_BULLET } from "../core/subagent-stream.ts";
/** Extract the assistant text from one json-mode line. */
export { extractAssistantText } from "../core/subagent-stream.ts";
/** Extract the trailing bullet lines from a json-mode output. */
export { extractTailLines } from "../core/subagent-stream.ts";
/** Parse one json-mode line into that assistant message's usage. */
export { parseUsageLine } from "../core/subagent-usage.ts";
/** Session-entry type for the live rolling usage heartbeat. */
export { SUBAGENT_USAGE_ENTRY } from "../core/subagent-usage.ts";
/** Session-entry type for one child completion with full totals. */
export { SUBAGENT_COMPLETION_ENTRY } from "../core/subagent-usage.ts";
/** Per-child usage accountant with a deterministic window + heartbeat. */
export { SubagentUsageAccountant } from "../core/subagent-usage.ts";
/** Usage accounting types. */
export type {
  SubagentCompletionEntry,
  SubagentUsageAccountantOptions,
  SubagentUsageHeartbeat,
} from "../core/subagent-usage.ts";

// ── activity strip ──

/** Build the belowEditor live-agent strip snapshot from a manager timeline. */
export { createSubagentActivitySnapshot } from "../core/subagent-activity-strip.ts";
/** Mount the belowEditor live-agent strip component. */
export { createSubagentActivityStrip } from "../core/subagent-activity-strip.ts";
/** Render the strip to lines (headless/tests). */
export { renderSubagentActivityStrip } from "../core/subagent-activity-strip.ts";
export { isSubagentActivityShortcut } from "../core/subagent-activity-strip.ts";
/** Can the snapshot be drilled into (any record present)? */
export { canOpenSubagentActivity } from "../core/subagent-activity-strip.ts";
/** Activity strip types. */
export type {
  SubagentActivityForeground,
  SubagentActivityRecord,
  SubagentActivitySnapshot,
  SubagentActivitySnapshotOptions,
  SubagentActivitySourceRecord,
  SubagentActivityStatus,
  SubagentActivityStripOptions,
} from "../core/subagent-activity-strip.ts";

// ── monitor ──

/** Build the live subagent monitor board component. */
export { createSubagentMonitor } from "../core/subagent-monitor.ts";
/** The monitor's key legend hint. */
export { SUBAGENT_MONITOR_HINT } from "../core/subagent-monitor.ts";
/** The monitor's read-pane hint. */
export { SUBAGENT_MONITOR_READ_HINT } from "../core/subagent-monitor.ts";
/** One record's accumulated output text. */
export { subagentMonitorOutput } from "../core/subagent-monitor-view.ts";
/** Render one monitor record's detail pane. */
export { renderSubagentMonitorDetail } from "../core/subagent-monitor-view.ts";
/** Monitor types. */
export type {
  SubagentMonitorComponent,
  SubagentMonitorDeps,
  SubagentMonitorForeground,
  SubagentMonitorRecord,
  SubagentMonitorStatus,
} from "../core/subagent-monitor.ts";

// ── worktree ──

/** Run one git command in the worktree root with safe defaults. */
export { runSubagentGit } from "../core/subagent-worktree.ts";
/** A fresh worktree token for a child launch. */
export { subagentWorktreeToken } from "../core/subagent-worktree.ts";
/** Merge a finished agent's worktree into the working tree and prune it. */
export { mergeSubagentWorktree } from "../core/subagent-worktree.ts";
/** Prune a finished agent's worktree. */
export { pruneSubagentWorktree } from "../core/subagent-worktree.ts";

// ── tasks and collisions ──

/** Analyze ticket scopes for overlapping-file collisions. */
export { analyzeCollisions } from "../core/subagent-tasks.ts";
/** Build a collision report for the cwd's tickets. */
export { collisionReport } from "../core/subagent-tasks.ts";
/** Render a collision report for the model. */
export { renderCollisionReport } from "../core/subagent-tasks.ts";
/** Resolve the cwd's ticket source. */
export { resolveTaskSource } from "../core/subagent-tasks.ts";
/** Scope of one ticket from its frontmatter and body. */
export { ticketScope } from "../core/subagent-tasks.ts";
/** Close a ticket, returning the note surfaced to the caller. */
export { closeTicket } from "../core/subagent-tasks.ts";
/** Tasks and collision types. */
export type {
  CloseResult,
  CollisionPair,
  CollisionReport,
  RawTask,
  ScopeSource,
  TaskSource,
  TicketScope,
} from "../core/subagent-tasks.ts";

// ── tool adapter ──

/** The model-facing `agent` tool definition built from an adapter. */
export {
  createSubagentToolAdapter,
  createSubagentToolDefinition,
  subagentToolParameters,
} from "../core/tools/subagent.ts";
/** Tool adapter types. */
export type {
  SubagentToolAdapter,
  SubagentToolAdapterOptions,
  SubagentToolDetails,
  SubagentToolParams,
  SubagentToolResult,
} from "../core/tools/subagent.ts";
