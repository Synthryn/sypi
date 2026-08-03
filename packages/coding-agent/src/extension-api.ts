import { createHashlineToolDefinition as createCoreHashlineToolDefinition } from "./core/tools/hashline.ts";
export {
  getBundledRosterDir,
  inspectAgentRoster,
  type RosterInspection,
  type RosterInspectionOptions,
} from "./core/roster-inspection.ts";
export { getAgentDir, VERSION } from "./config.ts";
export {
  readExtConfig,
  resetExtConfigWarnings,
  type ConfigCoercer,
  type ConfigCoercers,
  type ReadExtConfigOptions,
} from "./core/profile-config.ts";
export { SafeHttpError, type SafeHttpRequest, type SafeHttpResponse } from "./core/safe-http.ts";
export {
  registerStatuslineLiveHooks,
  type StatuslineLiveHooks,
} from "./core/statusline-live-hooks.ts";
export { CheckpointLifecycle } from "./core/checkpoint-lifecycle.ts";
export {
  deriveIntentLabel,
  validateLabel,
  type CheckpointCommandRunner,
  type SnapshotOutcome,
} from "./core/checkpoint-store.ts";
export {
  CHECKPOINT_SESSION_ENTRY_TYPE,
  findCheckpointSessionEntry,
  isCheckpointSessionEntry,
  lastSessionEntryId,
  type CheckpointSessionEntry,
  type CheckpointSessionEntryData,
} from "./core/checkpoint-session.ts";
export {
  AGAINST,
  extractTicket,
  parseReviewArgs,
  prepareReview,
  resolveReviewRefs,
  validateTicket,
  type CommandRunner as ReviewCommandRunner,
  type ReviewRefusal,
} from "./core/checkpoint-review.ts";
export {
  ReviewWorkspaceComponent,
  type ReviewWorkspaceOptions,
  type ReviewWorkspaceResult,
  type ReviewWorkspaceTheme,
} from "./core/tui/review-workspace.ts";
export {
  type ReviewBranch,
  type ReviewDiffOverview,
  type ReviewFileStat,
  type ReviewTicketCapability,
} from "./core/review-workspace.ts";
export { genericToolCard, strArg, toolCardRenderers } from "./core/tui/tool-card.ts";
export { maskContent } from "./core/secrets.ts";
export { hstack, type Column, type HstackOptions } from "./core/tui/layout.ts";
export {
  mountBoard,
  pickValue,
  runForm,
  type BoardBuild,
  type BoardHeight,
  type BoardHost,
  type BoardOptions,
  type ConfirmStep,
  type FormResult,
  type FormStep,
  type InputStep,
  type PickStep,
} from "./core/tui/selection.ts";
export {
  readAtomicStateObject,
  updateAtomicStateObject,
  type JsonObject,
} from "./core/atomic-state.ts";
export { activityMessage, type ActivityPhrase, toolActivity } from "./core/tui/activity.ts";
export {
  CONTEXT_RED_PCT,
  CONTEXT_WARN_PCT,
  contextFillLevel,
  contextFillPercent,
  type ContextFillLevel,
  type ContextUsageLike,
} from "./core/context-fill.ts";
export {
  discoverGate,
  findGateRoot,
  findingFingerprint,
  parseGateOutput,
  type Finding,
  type GateCommand,
  type GateDescriptor,
  type GateResult,
  type GateSource,
  type ParseOptions,
  type Severity,
} from "./core/gate.ts";
export {
  buildReportMarkdown,
  isStructuredReportRecord,
  REPORT_IMPACTS,
  REPORT_KINDS,
  SAFE_CONTEXT_KEYS,
  screenDraftSecrets,
  selectSafeContext,
  validateDraft,
  type DraftField,
  type DraftProblem,
  type ReportDraft,
  type ReportImpact,
  type ReportKind,
  type SafeContext,
  type SafeContextKey,
  type SafeContextSource,
  type SecretFinding,
  type SecretKind,
  type StructuredReportRecord,
} from "./core/report-model.ts";
export {
  diagnosticsWorkspace,
  type DiagnosticGroup,
  type DiagnosticRow,
  type DiagnosticsWorkspace,
  type DoctorDiagnosticHealth,
  type DoctorDiagnosticProbe,
  type DoctorDiagnosticReport,
} from "./core/doctor-diagnostics.ts";
export {
  ARCHIVED_REPORTS_HINT,
  buildReportBoardRows,
  createReportBoard,
  OPEN_REPORTS_HINT,
  reportAge,
  type LegacyReportBoardRecord,
  type ReportBoardAction,
  type ReportBoardRecord,
} from "./modes/interactive/components/report-board.ts";
export {
  ReportWorkspaceComponent,
  type ReportWorkspaceOptions,
  type ReportWorkspaceTheme,
} from "./modes/interactive/components/report-workspace.ts";
export {
  createDiagnosticsBoard,
  diagnosticsItems,
  openDiagnosticsWorkspace,
  type DiagnosticsBoard,
  type DiagnosticsItem,
  type OpenDiagnosticsWorkspaceOptions,
} from "./modes/interactive/components/doctor-diagnostics-workspace.ts";
export { FRAME_HORIZONTAL, rule } from "./core/tui/frame.ts";
export { fillMeter, type FillMeterOptions } from "./core/tui/meter.ts";
export {
  openBoardCount,
  rowBudget,
  runBoard,
  type BoardRun,
  type FramedOverlayOptions,
  type OverlayFactory,
  type OverlayHost,
} from "./core/tui/overlay.ts";
export {
  createSegmentBar,
  type SegmentBar,
  type SegmentBarOptions,
  type SegmentProvider,
  type SegmentSpec,
} from "./core/tui/segment.ts";
export { bindTheme, type BoundTheme } from "./core/tui/span.ts";
export { clampLines, visibleWidth } from "./core/tui/width.ts";
export {
  createUsageBoardLifecycle,
  type UsageBoardLifecycle,
  type UsageBoardLifecycleOptions,
} from "./core/usage-board-lifecycle.ts";
export {
  clampUsageLines,
  fillUsageMeter,
  padUsageLabel,
  remainingUsageMs,
  usageBoardRowBudget,
  usageSurfaceFromSnapshot,
  usageThresholdColor,
  usageWindowLabel,
  type UsageSurface,
  type UsageSurfaceRow,
  type UsageThresholds,
} from "./core/usage-surface.ts";
export {
  getSelectListTheme,
  type Theme,
  type ThemeColor,
} from "./modes/interactive/theme/theme.ts";
export {
  assistantUsageMessage,
  sessionCost,
  sessionTotals,
  type SessionTotals,
} from "./core/session-usage.ts";
export {
  readSessionLedgerHistory,
  type SessionLedgerEntry,
  type SessionLedgerReadOptions,
} from "./core/session-manager.ts";
export {
  MINIMAL_SOLUTION_RULE,
  sessionStyleBlocks,
  TERSE_OUTPUT_RULE,
  type SessionStyleRules,
} from "./core/session-style.ts";

/** Runtime version and stable types for independently installed extensions. */
export const EXTENSION_API_VERSION = "0.2";

const TWO_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const COMPARATOR = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

type TwoPart = readonly [major: bigint, minor: bigint];

function parseTwoPart(value: string): TwoPart | undefined {
  const match = TWO_PART.exec(value);
  const major = match?.[1];
  const minor = match?.[2];
  return major === undefined || minor === undefined ? undefined : [BigInt(major), BigInt(minor)];
}

function compareTwoPart(left: TwoPart, right: TwoPart): number {
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
  return 0;
}

/** Whether `range` uses the extension API's supported comparator grammar. */
export function isValidExtensionApiRange(range: string): boolean {
  const terms = range
    .trim()
    .split(/\s+/u)
    .filter((term) => term !== "");
  return terms.length > 0 && terms.every((term) => COMPARATOR.test(term));
}

/** Whether every comparator in `range` accepts `version`. */
export function satisfiesExtensionApi(version: string, range: string): boolean {
  const target = parseTwoPart(version);
  if (target === undefined || !isValidExtensionApiRange(range)) return false;
  const terms = range
    .trim()
    .split(/\s+/u)
    .filter((term) => term !== "");
  for (const term of terms) {
    const match = COMPARATOR.exec(term);
    const major = match?.[2];
    const minor = match?.[3];
    if (major === undefined || minor === undefined) return false;
    const order = compareTwoPart(target, [BigInt(major), BigInt(minor)]);
    switch (match?.[1] ?? "=") {
      case ">=":
        if (order < 0) return false;
        break;
      case "<=":
        if (order > 0) return false;
        break;
      case ">":
        if (order <= 0) return false;
        break;
      case "<":
        if (order >= 0) return false;
        break;
      default:
        if (order !== 0) return false;
        break;
    }
  }
  return true;
}

export {
  extensionStateDir,
  productStateDir,
  projectStateDir,
  projectStateKey,
} from "./core/state-paths.ts";
export {
  analyzeWriteIntent,
  isInsideRoots,
  tokenizeCommand,
  type WriteIntent,
  withSymlinkAliases,
} from "./core/write-intent.ts";
export { parseSypiPackageManifest } from "./core/package-manifest.ts";
export {
  ProjectWriteAuthorizationError,
  withAuthorizedProjectWrites,
  type AuthorizeProjectWriteOptions,
  type ProjectWriteAuthority,
  type ProjectWriteAuthorityRequest,
  type ProjectWriteAuthorityVerdict,
  type ProjectWriteTrust,
} from "./core/project-write-authority.ts";
export type { ContextAppendCandidate, ContextAppendKind } from "./core/context-append.ts";
export type {
  ProviderCacheState,
  ProviderCacheStateReceipt,
  SideRequestPrefixIdentity,
} from "./core/side-request.ts";
export type { ContextRuntimeSnapshot } from "./core/context-runtime-snapshot.ts";
export type { BuildSystemPromptOptions } from "./core/system-prompt.ts";

export type {
  CheapQueryHost,
  CheapQueryRequest,
  CheapQueryResult,
  CheapQueryUnavailableReason,
  ContextUsage,
  ExtensionAPI,
  ExtensionBoardOptions,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionFactory,
  ExtensionHandler,
  ExtensionCredentialHost,
  ExtensionOAuthDeviceCode,
  ExtensionOAuthHost,
  ExtensionOAuthTokens,
  ExtensionUIContext,
  SettingsRouteRegistration,
  ProviderAuthCatalogEntry,
  ProviderAuthHost,
  ProviderAuthMethod,
  ProviderAuthRequest,
  ProviderAuthResult,
  ProviderAuthStatus,
  ToolInfo,
} from "./core/extensions/types.ts";
export type {
  SypiExtensionManifest,
  SypiManifestIssue,
  SypiManifestResult,
  SypiPackageManifest,
  SypiProductManifest,
  SypiResourceManifest,
} from "./core/package-manifest.ts";

/** Create hashline edit tooling whose writes use host-owned project trust. */
export function createHashlineToolDefinition(): ReturnType<
  typeof createCoreHashlineToolDefinition
> {
  return createCoreHashlineToolDefinition();
}

export interface UsageWindowSnapshot {
  readonly kind: "window";
  readonly name: string;
  readonly utilization: number;
  readonly peakUtilization: number;
  readonly rollovers: number;
  readonly resetsAt?: number;
  readonly stale: boolean;
  readonly expired: boolean;
}

export interface UsageLimitSnapshot {
  readonly kind: "limit";
  readonly name: string;
  readonly limit?: number;
  readonly remaining?: number;
  readonly remainingFraction?: number;
  readonly status?: string;
  readonly resetsAt?: number;
  readonly stale: boolean;
  readonly expired: boolean;
}

export type UsageSnapshotItem = UsageWindowSnapshot | UsageLimitSnapshot;

export interface UsageProviderSnapshot {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly observedAt: number;
  readonly blockedUntil?: number;
  readonly items: readonly UsageSnapshotItem[];
}

/** Storage-neutral usage data for footer and board consumers. */
export interface UsageSnapshot {
  readonly providers: readonly UsageProviderSnapshot[];
  readonly warnAt: number;
  readonly criticalAt: number;
  readonly freshnessMs: number;
}

export interface UsageSnapshotOptions {
  readonly refresh?: boolean;
}

export type UsageSnapshotReader = (options?: UsageSnapshotOptions) => Promise<UsageSnapshot>;
