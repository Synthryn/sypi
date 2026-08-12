/**
 * Core modules shared between all run modes.
 */

export {
  type PermissionApprovalHost,
  type PermissionApprovalOperation,
  type PermissionApprovalResult,
} from "./permission-approval-host.ts";
export {
  PermissionGuardStore,
  type PermissionGuardStoreOptions,
} from "./permission-guard-store.ts";
export {
  PermissionRulesetError,
  PermissionRulesetStore,
  type PermissionRulesetStoreOptions,
} from "./permission-ruleset-store.ts";
export {
  isPermissionSecretFile,
  PermissionState,
  type PermissionStateOptions,
} from "./permission-state.ts";
export {
  AgentSession,
  type AgentSessionConfig,
  type AgentSessionEvent,
  type AgentSessionEventListener,
  type DebugTraceEntry,
  type ModelCycleResult,
  type PromptOptions,
  type SessionStats,
} from "./agent-session.ts";
export type { ContextRuntimeSnapshot } from "./context-runtime-snapshot.ts";
export {
  cloneProfile,
  type ProfileCloneMetadata,
  type ProfileCloneResult,
} from "./profile-clone.ts";
export {
  applyProfileStateMigration,
  planProfileStateMigration,
  type ProfileStateMigrationInput,
  type ProfileStateMigrationPlan,
  type ProfileMigrationResult,
  type ProfileStateMigrationStatus,
} from "./profile-migration.ts";
export {
  createProfileContext,
  profileStateRoot,
  type CreateProfileContextOptions,
  type ProfileContext,
  type ProfileIdentity,
  type ProfileNamespacePaths,
} from "./profile-context.ts";
export {
  AgentSessionRuntime,
  type CreateAgentSessionRuntimeFactory,
  type CreateAgentSessionRuntimeResult,
  createAgentSessionRuntime,
} from "./agent-session-runtime.ts";
export {
  type AgentSessionRuntimeDiagnostic,
  type AgentSessionServices,
  type CreateAgentSessionFromServicesOptions,
  type CreateAgentSessionServicesOptions,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "./agent-session-services.ts";
export {
  type BashExecutorOptions,
  type BashResult,
  executeBashWithOperations,
} from "./bash-executor.ts";
export type { CompactionResult } from "./compaction/index.ts";
export { createEventBus, type EventBus, type EventBusController } from "./event-bus.ts";
export { areExperimentalFeaturesEnabled } from "./experimental.ts";
export { BYPASS_PREFIX, isBypass, logBypass, stripBypass, wrapBash } from "./rtk.ts";
export {
  mapModelsDevIndex,
  MODELS_DEV_ENDPOINT,
  MODELS_DEV_LABEL,
  ModelsDevIndexError,
  modelsDevIndexPath,
  readModelsDevIndex,
  refreshModelsDevIndex,
  type IndexFetch,
  type ModelsDevCatalogEntry,
  type RefreshModelsDevOptions,
} from "./models-dev.ts";
export {
  discoverProviderModels,
  type ProviderCatalogEntry,
  ProviderDiscoveryError,
  type ProviderDiscoveryOptions,
} from "./provider-discovery.ts";
export {
  ACTIVITY_MOTION,
  DEFAULT_DENSITY,
  DEFAULT_MOTION_LEVEL,
  densityLevel,
  densityMetrics,
  effectiveDensity,
  FRAME_MIN_COLUMNS,
  Intro,
  MOTION_SPECS,
  motionAllowed,
  motionFrame,
  motionLevel,
  motionPeriod,
  motionPeriodMs,
  motionSpec,
  ONBOARDING_MOTION,
  parseDensity,
  parseMotionLevel,
  signatureMotion,
  type IntroOptions,
  type Density,
  type DensityMetrics,
  type MotionIntensity,
  type MotionLevel,
  type MotionSpec,
  type MotionSurface,
} from "./tui/index.ts";
export {
  ProfileScopedState,
  type ProfileScopedStateOptions,
  type ProfileStateMigrationResult,
} from "./profile-state.ts";
export { abortReachSetting, densitySetting, motionSetting } from "./profile-preferences.ts";
export {
  coercersFromSchema,
  readExtConfig,
  resetExtConfigWarnings,
  type ConfigCoercer,
  type ConfigCoercers,
  type ReadExtConfigOptions,
  type ReadExtConfigSchemaOptions,
} from "./profile-config.ts";
export { PROFILE_TAIL_FIELDS } from "./profile-registry-tail.ts";
export { PROFILE_FIELDS, STRICT_FIELDS } from "./profile-registry.ts";
export type { ToggleGate } from "./profile.ts";
export {
  asNode,
  blockProperties,
  describeProfileDiagnostic,
  isPlainObject,
  PROFILE_DOC_SCHEMA,
  PROFILE_SCHEMA_URL,
  profileDiagnostics,
  type Profile,
  type ProfileDiagnostic,
  type ProfileIssue,
  type ProfileLayer,
  type ProfileReport,
  type SchemaNode,
} from "./profile-schema.ts";
export {
  blockDescription,
  getProfileField,
  profileFieldCatalog,
  setProfileField,
  type ProfileField,
  type ProfileFieldKind,
} from "./profile-catalog.ts";
export {
  EffortPreferences,
  isThinkingLevel,
  migrateEffortFromModels,
  THINKING_LEVELS,
  type EffortTarget,
} from "./effort.ts";
export {
  buildEffortMenu,
  createEffortPicker,
  effortArgumentCompletions,
  LEVEL_DESCRIPTIONS,
  runBuiltinEffort,
  supportedLevels,
  type BuiltinEffortHost,
  type EffortMenu,
  type EffortModelCapabilities,
} from "./effort-command.ts";
export {
  canonicalCommandText,
  type Connector,
  type GuardConfig,
  type GuardHit,
  type GuardSeverity,
  inspectCommand,
  isGuardConfig,
  isHomeSubtreePath,
  isRiskyPath,
  isSensitiveWriteTarget,
  normalize,
  runGuard,
  type SimpleCommand,
} from "./permission-command-guard.ts";
export {
  commandGlobMatches,
  evaluate,
  globToRegExp,
  type PermissionDecision,
  type PermissionQuery,
  type PermissionRule,
  ruleMatches,
} from "./permission-rules.ts";
export {
  clearLearned,
  DENIAL_LEARN_THRESHOLD,
  LearnedStoreError,
  learnedRuleFor,
  learnedStorePath,
  loadLearnedDenies,
  loadLearnedStore,
  recordDenial,
  type LearnedStore,
  type LearnedStoreFailure,
} from "./permission-learned.ts";
export {
  highRiskEgress,
  isFileReadTool,
  isUntrustedSource,
  quarantineReason,
  SessionQuarantine,
  type QuarantineState,
  type UntrustedSourceContext,
} from "./permission-quarantine.ts";
export {
  CheckpointLifecycle,
  type CheckpointLifecycleOptions,
  type CheckpointSnapshotFailureDiagnostic,
  type CheckpointSnapshotRequest,
  type CheckpointStorePort,
} from "./checkpoint-lifecycle.ts";
export {
  CHECKPOINT_LIST_LIMIT,
  NESTED_REPO_MESSAGE,
  CheckpointStore,
  canSnapshot,
  deriveIntentLabel,
  hasEmbeddedRepoWarning,
  hasGitlinkEntries,
  parseCheckpointRow,
  shadowGitError,
  validateLabel,
  type CheckpointCommandResult,
  type CheckpointCommandRunner,
  type CheckpointRow,
  type CheckpointStatePath,
  type CheckpointStoreConfig,
  type RestoreFileOutcome,
  type SnapshotOutcome,
} from "./checkpoint-store.ts";
export {
  AGAINST,
  budgetDiff,
  buildReviewRequest,
  extractTicket,
  parseReviewArgs,
  prepareReview,
  resolveReviewRefs,
  validateTicket,
  type CommandResult as ReviewCommandResult,
  type CommandRunner as ReviewCommandRunner,
  type ReviewPreparation,
  type ReviewRefusal,
  type ReviewRefs,
  type ReviewResolution,
  type ReviewRequestInput,
  type TicketExtraction,
} from "./checkpoint-review.ts";
export {
  createReviewWorkspaceState,
  filterReviewBranches,
  orderReviewBranches,
  projectReviewWorkspace,
  reviewTicketField,
  updateReviewSelector,
  validateReviewTicket,
  type ReviewBranch,
  type ReviewDiffOverview,
  type ReviewFileStat,
  type ReviewFocus,
  type ReviewSelectorState,
  type ReviewTicketCapability,
  type ReviewTicketField,
  type ReviewWorkspaceProjection,
  type ReviewWorkspaceState,
  type ReviewWorkspaceValidation,
} from "./review-workspace.ts";
export {
  ReviewWorkspaceComponent,
  type ReviewWorkspaceOptions,
  type ReviewWorkspaceResult,
  type ReviewWorkspaceTheme,
} from "./tui/review-workspace.ts";
export {
  CHECKPOINT_SESSION_ENTRY_TYPE,
  findCheckpointSessionEntry,
  isCheckpointSessionEntry,
  lastSessionEntryId,
  type CheckpointSessionEntry,
  type CheckpointSessionEntryData,
} from "./checkpoint-session.ts";
export {
  CONTEXT_RED_PCT,
  CONTEXT_WARN_PCT,
  contextFillLevel,
  contextFillPercent,
  type ContextFillLevel,
  type ContextUsageLike,
} from "./context-fill.ts";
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
} from "./gate.ts";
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
} from "./report-model.ts";
export {
  diagnosticsWorkspace,
  type DiagnosticGroup,
  type DiagnosticRow,
  type DiagnosticsWorkspace,
  type DoctorDiagnosticHealth,
  type DoctorDiagnosticProbe,
  type DoctorDiagnosticReport,
} from "./doctor-diagnostics.ts";
export {
  COMPACTION_NUDGE_PERCENT,
  COMPACTION_NUDGE_TEXT,
  COMPACTION_NUDGE_TYPE,
  ContextTurnPolicy,
} from "./context-turn-policy.ts";
export {
  CONTEXT_PRUNE_AGGREGATE_CHARS,
  CONTEXT_PRUNE_MIN_CHARS,
  CONTEXT_PRUNE_PROTECT_TURNS,
  pruneStaleToolOutput,
} from "./context-prune.ts";
export {
  digestStatePath,
  formatDigest,
  readDigestConfig,
  runSessionDigest,
  type DigestCommit,
  type DigestConfig,
  type DigestState,
  type SessionDigestOptions,
} from "./digest.ts";
// Extensions system
export {
  type AgentEndEvent,
  type AgentSettledEvent,
  type AgentStartEvent,
  type AgentToolResult,
  type AgentToolUpdateCallback,
  type BeforeAgentStartEvent,
  type BeforeAgentStartEventResult,
  type BuildSystemPromptOptions,
  type ContextEvent,
  defineTool,
  discoverAndLoadExtensions,
  type ExecOptions,
  type ExecResult,
  type Extension,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type ExtensionError,
  type ExtensionEvent,
  type ExtensionFactory,
  type ExtensionFlag,
  type ExtensionHandler,
  ExtensionRunner,
  type ExtensionShortcut,
  type ExtensionUIContext,
  type InlineExtension,
  type LoadExtensionsResult,
  type MessageRenderer,
  type RegisteredCommand,
  type SessionBeforeCompactEvent,
  type SessionBeforeForkEvent,
  type SessionBeforeSwitchEvent,
  type SessionBeforeTreeEvent,
  type SessionCompactEvent,
  type SessionShutdownEvent,
  type SessionStartEvent,
  type SessionTreeEvent,
  type ToolCallEvent,
  type ToolCallEventResult,
  type ToolDefinition,
  type ToolRenderResultOptions,
  type ToolResultEvent,
  type TurnEndEvent,
  type TurnStartEvent,
  type WorkingIndicatorOptions,
} from "./extensions/index.ts";
export { createSyntheticSourceInfo } from "./source-info.ts";
export { sanitizeToolPairs } from "./tool-pairs.ts";
export type {
  ProjectWriteAuthorityRequest,
  ProjectWriteAuthorityVerdict,
  ProjectWriteConsentProvider,
  ProjectWriteTrust,
} from "./project-write-authority.ts";
