/**
 * Remaining extension surface: checkpoint, review, report, doctor, usage,
 * session ledger, statusline, theme, roster inspection, manifests, context
 * capture, and the shared hashline tooling.
 */

import { createHashlineToolDefinition as createCoreHashlineToolDefinition } from "../core/tools/hashline.ts";
import type { FormTheme } from "../core/tui/form.ts";
import { createFormTheme as createBoundFormTheme } from "../core/tui/theme-factories.ts";
import { theme } from "../modes/interactive/theme/theme.ts";

// ── hashline tooling ──

/** Create hashline edit tooling whose writes use host-owned project trust. */
export function createHashlineToolDefinition(): ReturnType<
  typeof createCoreHashlineToolDefinition
> {
  return createCoreHashlineToolDefinition();
}

// ── native dependency probes ──

/** What a native-dependency probe observed; `ok` means the dependency did the work. */
export type { NativeProbe, ProbeStatus } from "../core/natives.ts";
/** Prove sqlite-vec's vec0 can index and rank vectors on this runtime. */
export { probeSqliteVec } from "../core/natives.ts";
/** Prove the ONNX session loader rejects a bad model in JS instead of aborting. */
export { probeOnnxRuntime } from "../core/natives.ts";

// ── roster inspection and package identity ──

/** Directory containing the host-owned bundled roster for read-only consumers. */
export { getBundledRosterDir } from "../core/roster-inspection.ts";
/** Inspect roster files without seeding, writing, or changing session routing. */
export { inspectAgentRoster } from "../core/roster-inspection.ts";
/** Roster inspection result and options types. */
export type { RosterInspection, RosterInspectionOptions } from "../core/roster-inspection.ts";
/** Get the product state directory (e.g. ~/.sypi/). */
export { getAgentDir } from "../config.ts";
/** The installed package version. */
export { VERSION } from "../config.ts";
/** Stable per-project directory key: `<basename>-<8hex sha256(abspath)>`. */
export { projectSlug } from "../core/paths.ts";
/** The product's global state file (active profile, caches); never creates it. */
export { statePath } from "../core/paths.ts";

// ── stale-context detection ──

/** Detect the stale-context guard error a captured API/ctx throws after replacement. */
export { isStaleContextError } from "../core/stale.ts";

// ── slash command surface ──

/** Built-in slash command names; an extension must never shadow one. */
export { getBuiltinSlashCommandNames } from "../core/command-manifest.ts";
/** Built-in slash aliases and their canonical routing (name + route + bare flag). */
export { getBuiltinSlashCommandAliases } from "../core/command-manifest.ts";

// ── statusline live hooks ──

/** Register the ordered live session event chain used by the terminal HUD. */
export { registerStatuslineLiveHooks } from "../core/statusline-live-hooks.ts";
/** Live statusline hook contracts. */
export type { StatuslineLiveHooks } from "../core/statusline-live-hooks.ts";

// ── checkpoint ──

/** Checkpoint timing/state shared by tool calls, turns, and forks in one session. */
export { CheckpointLifecycle } from "../core/checkpoint-lifecycle.ts";
/** Derive the intent label for a checkpoint snapshot. */
export { deriveIntentLabel } from "../core/checkpoint-store.ts";
/** Validate a checkpoint label; returns a reason string when invalid. */
export { validateLabel } from "../core/checkpoint-store.ts";
/** Checkpoint command runner and snapshot outcome types. */
export type { CheckpointCommandRunner, SnapshotOutcome } from "../core/checkpoint-store.ts";
/** Session-entry type marker for checkpoints. */
export { CHECKPOINT_SESSION_ENTRY_TYPE } from "../core/checkpoint-session.ts";
/** Narrow unknown persisted data before treating it as a checkpoint mapping. */
export { isCheckpointSessionEntry } from "../core/checkpoint-session.ts";
/** Latest session mapping whose stored commit is a prefix of the resolved commit. */
export { findCheckpointSessionEntry } from "../core/checkpoint-session.ts";
/** Last persisted session-entry id, when supplied by the host runtime. */
export { lastSessionEntryId } from "../core/checkpoint-session.ts";
/** Checkpoint session entry and data types. */
export type {
  CheckpointSessionEntry,
  CheckpointSessionEntryData,
} from "../core/checkpoint-session.ts";

// ── review ──

/** The keyword separating `<base> against <compare>` in review arguments. */
export { AGAINST } from "../core/checkpoint-review.ts";
/** Extract a ticket reference from raw review input. */
export { extractTicket } from "../core/checkpoint-review.ts";
/** Validate a ticket reference; returns a reason string when invalid. */
export { validateTicket } from "../core/checkpoint-review.ts";
/** Parse review arguments into base/compare refs. */
export { parseReviewArgs } from "../core/checkpoint-review.ts";
/** Prepare a review against the working tree. */
export { prepareReview } from "../core/checkpoint-review.ts";
/** Resolve review refs, possibly refusing when ambiguous. */
export { resolveReviewRefs } from "../core/checkpoint-review.ts";
/** Command runner and refusal types for review preparation. */
export type {
  CommandRunner as ReviewCommandRunner,
  ReviewRefusal,
} from "../core/checkpoint-review.ts";
/** Review workspace component and its options/theme types. */
export { ReviewWorkspaceComponent } from "../core/tui/review-workspace.ts";
export type {
  ReviewWorkspaceOptions,
  ReviewWorkspaceResult,
  ReviewWorkspaceTheme,
} from "../core/tui/review-workspace.ts";
/** Storage-neutral review diff and ticket capability types. */
export type {
  ReviewBranch,
  ReviewDiffOverview,
  ReviewFileStat,
  ReviewTicketCapability,
} from "../core/review-workspace.ts";

// ── context fill ──

/** Context usage shape accepted by context-fill policy. */
export type { ContextUsageLike } from "../core/context-fill.ts";
/** Warning and critical context-fill percentages. */
export { CONTEXT_WARN_PCT, CONTEXT_RED_PCT } from "../core/context-fill.ts";
/** Context fill level: "ok" | "warn" | "red". */
export type { ContextFillLevel } from "../core/context-fill.ts";
/** Context fill level for a percentage against the thresholds. */
export { contextFillLevel } from "../core/context-fill.ts";
/** Prefer host-reported fill, then derive it when token counts are available. */
export { contextFillPercent } from "../core/context-fill.ts";

// ── gate discovery ──

/** A single gate command to invoke, split for `spawn`-style execution. */
export type { GateCommand } from "../core/gate.ts";
/** Gate source: package.json, makefile, justfile, pre-commit, or none. */
export type { GateSource, GateDescriptor } from "../core/gate.ts";
/** Discover the project gate from the filesystem. */
export { discoverGate } from "../core/gate.ts";
/** Find the gate root walking up from a start directory. */
export { findGateRoot } from "../core/gate.ts";
/** Gate finding severity. */
export type { Severity, Finding, GateResult, ParseOptions } from "../core/gate.ts";
/** Stable fingerprint for one finding. */
export { findingFingerprint } from "../core/gate.ts";
/** Parse gate output into structured findings. */
export { parseGateOutput } from "../core/gate.ts";

// ── report model and boards ──

/** Report kinds, impacts, and safe-context keys. */
export { REPORT_KINDS, REPORT_IMPACTS, SAFE_CONTEXT_KEYS } from "../core/report-model.ts";
/** Report draft, context, and finding types. */
export type {
  ReportKind,
  ReportImpact,
  SafeContextKey,
  SafeContext,
  SafeContextSource,
  ReportDraft,
  StructuredReportRecord,
  DraftField,
  DraftProblem,
  SecretKind,
  SecretFinding,
} from "../core/report-model.ts";
/** Keeps only source values selected by a user; missing or blank values vanish. */
export { selectSafeContext } from "../core/report-model.ts";
/** Validate a report draft, returning the problems found. */
export { validateDraft } from "../core/report-model.ts";
/** Returns classifications only; secret values never enter a finding or log. */
export { screenDraftSecrets } from "../core/report-model.ts";
/** Classify one free-text value; the secret itself never enters a finding. */
export { screenTextSecrets } from "../core/report-model.ts";
/** Narrow unknown data to a structured report record. */
export { isStructuredReportRecord } from "../core/report-model.ts";
/** Exact user-authored report, with only explicit safe context included. */
export { buildReportMarkdown } from "../core/report-model.ts";
/** Report-list board shared by the open and archived views. */
export {
  createReportBoard,
  buildReportBoardRows,
  reportAge,
} from "../modes/interactive/components/report-board.ts";
/** Report board hints and record/action types. */
export {
  OPEN_REPORTS_HINT,
  ARCHIVED_REPORTS_HINT,
  DELETE_REPORT_HINT,
} from "../modes/interactive/components/report-board.ts";
export type {
  LegacyReportBoardRecord,
  ReportBoard,
  ReportBoardRecord,
  ReportBoardAction,
} from "../modes/interactive/components/report-board.ts";
/** Report editor; caller owns persistence and clipboard effects. */
export { ReportWorkspaceComponent } from "../modes/interactive/components/report-workspace.ts";
export type {
  ReportWorkspaceOptions,
  ReportWorkspaceTheme,
} from "../modes/interactive/components/report-workspace.ts";

// ── doctor diagnostics ──

/** Byte-free prompt-cache audit facts available to read-only diagnostics. */
export type {
  PromptCacheAuditIssue,
  PromptCacheAuditSeverity,
  PromptCacheAuditSummary,
} from "../core/prompt-cache-audit.ts";
/** Doctor diagnostic health, probe, and report types. */
export type {
  DoctorDiagnosticHealth,
  DoctorDiagnosticProbe,
  DoctorDiagnosticReport,
  DiagnosticRow,
  DiagnosticGroup,
  DiagnosticsWorkspace,
} from "../core/doctor-diagnostics.ts";
/** Convert deterministic doctor facts into Settings Diagnostics content. */
export { diagnosticsWorkspace } from "../core/doctor-diagnostics.ts";
/** Build the package-owned Settings Diagnostics board. */
export { createDiagnosticsBoard } from "../modes/interactive/components/doctor-diagnostics-workspace.ts";
/** Build Settings Diagnostics entries from the doctor extension's read-only facts. */
export { diagnosticsItems } from "../modes/interactive/components/doctor-diagnostics-workspace.ts";
/** Open the package-owned Settings Diagnostics route through the public board API. */
export { openDiagnosticsWorkspace } from "../modes/interactive/components/doctor-diagnostics-workspace.ts";
export type {
  DiagnosticsBoard,
  DiagnosticsItem,
  OpenDiagnosticsWorkspaceOptions,
} from "../modes/interactive/components/doctor-diagnostics-workspace.ts";

// ── usage ──

/** Refresh state owned by package-backed usage boards. */
export { createUsageBoardLifecycle } from "../core/usage-board-lifecycle.ts";
export type {
  UsageBoardLifecycle,
  UsageBoardLifecycleOptions,
} from "../core/usage-board-lifecycle.ts";
/** Storage-neutral usage surface types. */
export type { UsageSurface, UsageSurfaceRow, UsageThresholds } from "../core/usage-surface.ts";
/** Adapt a host snapshot once so boards and summaries share one model. */
export { usageSurfaceFromSnapshot } from "../core/usage-surface.ts";
/** Known subscription windows keep compact labels. */
export { usageWindowLabel } from "../core/usage-surface.ts";
/** Remaining live duration, absent once a reset or back-off has passed. */
export { remainingUsageMs } from "../core/usage-surface.ts";
/** Theme severity for a percentage against supplied warning thresholds. */
export { usageThresholdColor } from "../core/usage-surface.ts";
/** Compact visual meter for a usage percentage. */
export { fillUsageMeter } from "../core/usage-surface.ts";
/** Pad a rendered label to a visible-column width. */
export { padUsageLabel } from "../core/usage-surface.ts";
/** Clamp board lines at their rendered width, including ANSI and wide glyphs. */
export { clampUsageLines } from "../core/usage-surface.ts";
/** Visible row budget shared by usage boards in interactive and headless hosts. */
export { usageBoardRowBudget } from "../core/usage-surface.ts";
/** Storage-neutral usage snapshot types for footer and board consumers. */
export type {
  UsageSnapshot,
  UsageWindowSnapshot,
  UsageLimitSnapshot,
  UsageSnapshotItem,
  UsageProviderSnapshot,
  UsageSnapshotOptions,
  UsageSnapshotReader,
} from "../core/usage-snapshot.ts";
/** Ledger and provider inputs plus service options for a usage reader. */
export type {
  UsageSnapshotLedger,
  UsageSnapshotProvider,
  UsageSnapshotServiceOptions,
} from "../core/usage-snapshot.ts";
/** Build a host-owned reader without coupling extensions to provider storage. */
export { createUsageSnapshotReader } from "../core/usage-snapshot.ts";
/** Sum assistant-message token usage across session entries. */
export { sessionTotals } from "../core/session-usage.ts";
/** Session totals type. */
export type { SessionTotals } from "../core/session-usage.ts";
/** One-line assistant usage message for status surfaces. */
export { assistantUsageMessage } from "../core/session-usage.ts";
/** Session cost counting only API-billed turns. */
export { sessionCost } from "../core/session-usage.ts";

// ── theme ──

/** Theme and its color token type. */
export type { Theme } from "../modes/interactive/theme/theme-model.ts";
export type { ThemeColor } from "../modes/interactive/theme/theme-palette.ts";
/** Build picker, form, settings-list, and Markdown themes around a host theme. */
export {
  createFormTheme,
  createMarkdownTheme,
  createPickerTheme,
  createSettingsListTheme,
} from "../core/tui/theme-factories.ts";
/** Theme-host contracts accepted by the bound theme factories. */
export type {
  FormThemeHost,
  MarkdownThemeHost,
  MarkdownThemeOptions,
  PickerThemeHost,
  SettingsListThemeHost,
  ThemeFactoryHost,
} from "../core/tui/theme-factories.ts";
/** Resolve the package defaults for picker, form, settings-list, and Markdown themes. */
export {
  getMarkdownTheme,
  getSelectListTheme,
  getSettingsListTheme,
} from "../modes/interactive/theme/theme.ts";
/** Resolve the package-default form theme. */
export function getFormTheme(): FormTheme {
  return createBoundFormTheme(theme);
}

// ── session ledger and style ──

/** Read persisted session-ledger history (usage + retry entries). */
export { readSessionLedgerHistory } from "../core/session-manager.ts";
/** Session ledger entry and read-options types. */
export type { SessionLedgerEntry, SessionLedgerReadOptions } from "../core/session-manager.ts";
/** List sessions belonging to the supplied project session manager. */
export { listManagedSessions } from "../core/session-list.ts";
/** Standing session style rules. */
export type { SessionStyleRules } from "../core/session-style.ts";
/** Terse output and minimal-solution standing rules. */
export { TERSE_OUTPUT_RULE, MINIMAL_SOLUTION_RULE } from "../core/session-style.ts";
/** Render enabled style blocks in prompt order. */
export { sessionStyleBlocks } from "../core/session-style.ts";

// ── manifests ──

/** Manifest kinds, issues, and the parse result. */
export type {
  SypiProductManifest,
  SypiExtensionManifest,
  SypiResourceManifest,
  SypiPackageManifest,
  SypiManifestIssue,
  SypiManifestResult,
} from "../core/package-manifest.ts";
/** Parse a package.json into the owned SyPi manifest model. */
export { parseSypiPackageManifest } from "../core/package-manifest.ts";

// ── context capture ──

/** Candidate and kind for admission-controlled context appends. */
export type { ContextAppendCandidate, ContextAppendKind } from "../core/context-append.ts";
/** Provider cache state and receipt types. */
export type {
  ProviderCacheState,
  ProviderCacheStateReceipt,
  SideRequestPrefixIdentity,
} from "../core/side-request.ts";
/** Options for building the base system prompt. */
export type { BuildSystemPromptOptions } from "../core/system-prompt.ts";
