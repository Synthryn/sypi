import type { SettingDefinition } from "./registry.ts";
import { gitConfig, type GitConfig } from "./domains/git.ts";
import { schemeConfig, type SchemeConfig } from "./domains/scheme.ts";
import { appearanceConfig, type AppearanceConfig } from "./domains/appearance.ts";
import { editorsConfig, type EditorsConfig } from "./domains/editors.ts";
import { emptyStateConfig, type EmptyStateConfig } from "./domains/empty-state.ts";
import { approvalsConfig, type ApprovalsConfig } from "./domains/approvals.ts";
import { askConfig, type AskConfig } from "./domains/ask.ts";
import { intentConfig, type IntentConfig } from "./domains/intent.ts";
import { outlineConfig, type OutlineConfig } from "./domains/outline.ts";
import { explorerConfig, type ExplorerConfig } from "./domains/explorer.ts";
import { keyPresetsConfig, type KeyPresetsConfig } from "./domains/key-presets.ts";
import { findConfig, type FindConfig } from "./domains/find.ts";
import { heroConfig, type HeroConfig } from "./domains/hero.ts";
import { progressConfig, type ProgressConfig } from "./domains/progress.ts";
import { turnsConfig, type TurnsConfig } from "./domains/turns.ts";
import { jobsConfig, type JobsConfig } from "./domains/jobs.ts";
import { centerConfig, type CenterConfig } from "./domains/center.ts";
import { sessionConfig, type SessionConfig } from "./domains/session.ts";
import { subagentsConfig, type SubagentsConfig } from "./domains/subagents.ts";
import { libraryConfig, type LibraryConfig } from "./domains/library.ts";
import { switchingConfig, type SwitchingConfig } from "./domains/switching.ts";
import { promptsConfig, type PromptsConfig } from "./domains/prompts.ts";
import { usageConfig, type UsageConfig } from "./domains/usage.ts";
import { statsConfig, type StatsConfig } from "./domains/stats.ts";
import { failureConfig, type FailureConfig } from "./domains/failures.ts";
import { importSheetConfig, type ImportSheetConfig } from "./domains/import-sheet.ts";
import { profileEditorConfig, type ProfileEditorConfig } from "./domains/profile-editor.ts";
import { sheetsConfig, type SheetsConfig } from "./domains/sheets.ts";
import { grantsConfig, type GrantsConfig } from "./domains/grants.ts";
import { destinationsConfig, type DestinationsConfig } from "./domains/destinations.ts";
import { forgeSetupConfig, type ForgeSetupConfig } from "./domains/forge-setup.ts";
import { httpSetupConfig, type HttpSetupConfig } from "./domains/http-setup.ts";
import { trackerSetupConfig, type TrackerSetupConfig } from "./domains/tracker-setup.ts";
import {
  pluginCredentialsConfig,
  type PluginCredentialsConfig,
} from "./domains/plugin-credentials.ts";
import { pluginEditorConfig, type PluginEditorConfig } from "./domains/plugin-editor.ts";
import { pluginSettingsConfig, type PluginSettingsConfig } from "./domains/plugin-settings.ts";
import { pluginSecretsConfig, type PluginSecretsConfig } from "./domains/plugin-secrets.ts";
import { mcpContextConfig, type McpContextConfig } from "./domains/mcp-context.ts";
import { pluginViewsConfig, type PluginViewsConfig } from "./domains/plugin-views.ts";
import { extensionOpsConfig, type ExtensionOpsConfig } from "./domains/extension-ops.ts";
import {
  extensionSourcesConfig,
  type ExtensionSourcesConfig,
} from "./domains/extension-sources.ts";
import { pluginBundlesConfig, type PluginBundlesConfig } from "./domains/plugin-bundles.ts";
import { historyConfig, type HistoryConfig } from "./domains/history.ts";
import { receiptsConfig, type ReceiptsConfig } from "./domains/receipts.ts";
import { originalsConfig, type OriginalsConfig } from "./domains/originals.ts";
import { instructionsConfig, type InstructionsConfig } from "./domains/instructions.ts";
import { changesConfig, type ChangesConfig } from "./domains/changes.ts";
import { changesReviewConfig, type ChangesReviewConfig } from "./domains/changes-review.ts";
import { replayConfig, type ReplayConfig } from "./domains/replay.ts";
import { copyConfig, type CopyConfig } from "./domains/copy.ts";
import { slashCommandsConfig, type SlashCommandsConfig } from "./domains/slash-commands.ts";
import { contextViewConfig, type ContextViewConfig } from "./domains/context-view.ts";
import { forkConfig, type ForkConfig } from "./domains/fork.ts";
import { directoriesConfig, type DirectoriesConfig } from "./domains/directories.ts";
import { handoffConfig, type HandoffConfig } from "./domains/handoff.ts";
import { projectsConfig, type ProjectsConfig } from "./domains/projects.ts";
import { messageActionsConfig, type MessageActionsConfig } from "./domains/message-actions.ts";
import { promptHistoryConfig, type PromptHistoryConfig } from "./domains/prompt-history.ts";
import { contextMenuConfig, type ContextMenuConfig } from "./domains/context-menu.ts";
import { gemConfig, type GemConfig } from "./domains/gem.ts";
import { launchConfig, uiConfig, type LaunchConfig, type UiConfig } from "./domains/ui.ts";
import { chatConfig, type ChatConfig } from "./domains/chat.ts";
import { headerConfig, type HeaderConfig } from "./domains/header.ts";
import { responsiveConfig, type ResponsiveConfig } from "./domains/responsive.ts";
import { statuslineConfig, type StatuslineConfig } from "./domains/statusline.ts";
import { todoBoardConfig, type TodoBoardConfig } from "./domains/todo-board.ts";
import { todosConfig, type TodosConfig } from "./domains/todos.ts";
import { goalConfig, type GoalConfig } from "./domains/goal.ts";
import { headlessConfig, type HeadlessConfig } from "./domains/headless.ts";
import {
  redactionConfig,
  subscriptionConfig,
  type RedactionConfig,
  type SubscriptionConfig,
} from "./domains/subscription.ts";
import { leftoversConfig, type LeftoversConfig } from "./domains/leftovers.ts";
import { queueConfig, type QueueConfig } from "./domains/queue.ts";
import { quitConfig, type QuitConfig } from "./domains/quit.ts";
import { environmentConfig, type EnvironmentConfig } from "./domains/environment.ts";
import { notificationsConfig, type NotificationsConfig } from "./domains/notifications.ts";
import { cheatsheetConfig, type CheatsheetConfig } from "./domains/cheatsheet.ts";
import { paletteConfig, type PaletteConfig } from "./domains/palette.ts";
import { minimalOverlaysConfig, type MinimalOverlaysConfig } from "./domains/minimal-overlays.ts";
import { diagramsConfig, type DiagramsConfig } from "./domains/diagrams.ts";
import { imagesConfig, type ImagesConfig } from "./domains/images.ts";
import { panesConfig, type PanesConfig } from "./domains/panes.ts";
import { memoryConfig, type MemoryConfig } from "./domains/memory.ts";
import { extensionsConfig, type ExtensionsConfig } from "./domains/extensions.ts";
import { mcpConfig, type McpConfig } from "./domains/mcp.ts";
import { transportConfig, type TransportConfig } from "./domains/transport.ts";
import { skillsConfig, type SkillsConfig } from "./domains/skills.ts";
import { modelsConfig, type ModelsConfig } from "./domains/models.ts";
import { modelPresetsConfig, type ModelPresetsConfig } from "./domains/model-presets.ts";
import { modelRolesConfig, type ModelRolesConfig } from "./domains/model-roles.ts";
import { searchConfig, type SearchConfig } from "./domains/search.ts";
import { zenMessagesConfig, type ZenMessagesConfig } from "./domains/zen-messages.ts";
import { settingsUiConfig, type SettingsUiConfig } from "./domains/settings-ui.ts";
import { toolsConfig, type ToolsConfig } from "./domains/tools.ts";
import { diffConfig, type DiffConfig } from "./domains/diff.ts";
import { editsConfig, type EditsConfig } from "./domains/edits.ts";
import { addressesConfig, type AddressesConfig } from "./domains/addresses.ts";
import { harConfig, type HarConfig } from "./domains/har.ts";
import { annotateConfig, type AnnotateConfig } from "./domains/annotate.ts";
import { onboardingConfig, type OnboardingConfig } from "./domains/onboarding.ts";
import { profilesConfig, type ProfilesConfig } from "./domains/profiles.ts";
import { planModeConfig, type PlanModeConfig } from "./domains/plan-mode.ts";
import { toastsConfig, type ToastsConfig } from "./domains/toasts.ts";
import { updateConfig, type UpdateConfig } from "./domains/update.ts";
import { studioConfig, type StudioConfig } from "./domains/studio.ts";
import { tourConfig, type TourConfig } from "./domains/tour.ts";
import { UNICODE_ICONS } from "../theme/icons/table.ts";
import { focusConfig, type FocusConfig } from "./domains/focus.ts";
import { splitConfig, type SplitConfig } from "./domains/split.ts";
import { privacyConfig, type PrivacyConfig } from "./domains/privacy.ts";
import {
  packConfig,
  storageConfig,
  type PackConfig,
  type StorageConfig,
} from "./domains/storage.ts";
import { projectConfig, type ProjectConfig } from "./domains/project-config.ts";
import { dockPills } from "./domains/layout.ts";
import { savedResetsConfig, type SavedResetsConfig } from "./domains/saved-resets.ts";
import { tokenRateConfig, type TokenRateConfig } from "./domains/token-rate.ts";

/** Each feature domain's view of the applied settings (`config/domains/<area>.ts`). */
export interface DomainConfig {
  readonly statusline: StatuslineConfig;
  readonly header: HeaderConfig;
  readonly chat: ChatConfig;
  readonly gem: GemConfig;
  readonly ui: UiConfig;
  readonly launch: LaunchConfig;
  readonly responsive: ResponsiveConfig;
  readonly appearance: AppearanceConfig;
  readonly scheme: SchemeConfig;
  readonly git: GitConfig;
  /** Glyphs without a setting of their own (file types), as the icon pack draws them. */
  readonly icons: Readonly<Record<string, string>>;
  readonly editors: EditorsConfig;
  readonly intent: IntentConfig;
  readonly turns: TurnsConfig;
  readonly zenMessages: ZenMessagesConfig;
  readonly outline: OutlineConfig;
  readonly explorer: ExplorerConfig;
  readonly find: FindConfig;
  readonly keyPresets: KeyPresetsConfig;
  readonly progress: ProgressConfig;
  readonly hero: HeroConfig;
  readonly todos: TodosConfig;
  readonly todoBoard: TodoBoardConfig;
  readonly goal: GoalConfig;
  readonly headless: HeadlessConfig;
  readonly tools: ToolsConfig;
  readonly diff: DiffConfig;
  readonly edits: EditsConfig;
  readonly addresses: AddressesConfig;
  readonly har: HarConfig;
  readonly annotate: AnnotateConfig;
  readonly palette: PaletteConfig;
  readonly minimalOverlays: MinimalOverlaysConfig;
  readonly cheatsheet: CheatsheetConfig;
  readonly panes: PanesConfig;
  readonly images: ImagesConfig;
  readonly diagrams: DiagramsConfig;
  readonly memory: MemoryConfig;
  readonly extensions: ExtensionsConfig;
  readonly mcp: McpConfig;
  readonly skills: SkillsConfig;
  readonly models: ModelsConfig;
  readonly modelRoles: ModelRolesConfig;
  readonly modelPresets: ModelPresetsConfig;
  readonly search: SearchConfig;
  readonly settingsUi: SettingsUiConfig;
  readonly profiles: ProfilesConfig;
  readonly onboarding: OnboardingConfig;
  readonly emptyState: EmptyStateConfig;
  readonly approvals: ApprovalsConfig;
  readonly ask: AskConfig;
  readonly jobs: JobsConfig;
  readonly center: CenterConfig;
  readonly subscription: SubscriptionConfig;
  readonly transport: TransportConfig;
  readonly leftovers: LeftoversConfig;
  readonly queue: QueueConfig;
  readonly quit: QuitConfig;
  readonly notifications: NotificationsConfig;
  readonly environment: EnvironmentConfig;
  readonly redaction: RedactionConfig;
  readonly session: SessionConfig;
  readonly subagents: SubagentsConfig;
  readonly library: LibraryConfig;
  readonly switching: SwitchingConfig;
  readonly prompts: PromptsConfig;
  readonly usage: UsageConfig;
  readonly stats: StatsConfig;
  readonly failures: FailureConfig;
  readonly profileEditor: ProfileEditorConfig;
  readonly importSheet: ImportSheetConfig;
  readonly sheets: SheetsConfig;
  readonly grants: GrantsConfig;
  readonly destinations: DestinationsConfig;
  readonly pluginCredentials: PluginCredentialsConfig;
  readonly pluginEditor: PluginEditorConfig;
  readonly pluginSecrets: PluginSecretsConfig;
  readonly pluginSettings: PluginSettingsConfig;
  readonly forgeSetup: ForgeSetupConfig;
  readonly trackerSetup: TrackerSetupConfig;
  readonly httpSetup: HttpSetupConfig;
  readonly mcpContext: McpContextConfig;
  readonly pluginViews: PluginViewsConfig;
  readonly extensionOps: ExtensionOpsConfig;
  readonly extensionSources: ExtensionSourcesConfig;
  readonly pluginBundles: PluginBundlesConfig;
  readonly history: HistoryConfig;
  readonly receipts: ReceiptsConfig;
  readonly originals: OriginalsConfig;
  readonly instructions: InstructionsConfig;
  readonly changes: ChangesConfig;
  readonly changesReview: ChangesReviewConfig;
  readonly replay: ReplayConfig;
  readonly copy: CopyConfig;
  readonly slashCommands: SlashCommandsConfig;
  readonly fork: ForkConfig;
  readonly contextView: ContextViewConfig;
  readonly handoff: HandoffConfig;
  readonly directories: DirectoriesConfig;
  readonly projects: ProjectsConfig;
  readonly messageActions: MessageActionsConfig;
  readonly promptHistory: PromptHistoryConfig;
  readonly contextMenu: ContextMenuConfig;
  readonly planMode: PlanModeConfig;
  readonly toasts: ToastsConfig;
  readonly update: UpdateConfig;
  readonly studio: StudioConfig;
  readonly tour: TourConfig;
  readonly focus: FocusConfig;
  readonly split: SplitConfig;
  readonly privacy: PrivacyConfig;
  readonly storage: StorageConfig;
  readonly pack: PackConfig;
  readonly projectConfig: ProjectConfig;
  readonly tokenRate: TokenRateConfig;
  /** `layout.dockPills`: the status pills row above the composer. */
  readonly dockPills: boolean;
  /** `usage.savedResets` and the words around spending a saved rate-limit reset. */
  readonly savedResets: SavedResetsConfig;
}

/** Reads every feature domain from `get`, the applied value of a setting; `home` places default folders. */
export function domainConfigFrom(
  get: <T>(definition: SettingDefinition<T>) => T,
  home: string,
): DomainConfig {
  return {
    prompts: promptsConfig(get, home),
    statusline: statuslineConfig(get),
    header: headerConfig(get),
    chat: chatConfig(get),
    gem: gemConfig(get),
    ui: uiConfig(get),
    launch: launchConfig(get),
    responsive: responsiveConfig(get),
    appearance: appearanceConfig(get),
    scheme: schemeConfig(get),
    git: gitConfig(get),
    icons: UNICODE_ICONS,
    editors: editorsConfig(get),
    intent: intentConfig(get),
    turns: turnsConfig(get),
    zenMessages: zenMessagesConfig(get),
    outline: outlineConfig(get),
    explorer: explorerConfig(get),
    find: findConfig(get),
    keyPresets: keyPresetsConfig(get),
    progress: progressConfig(get),
    hero: heroConfig(get),
    todos: todosConfig(get),
    todoBoard: todoBoardConfig(get),
    goal: goalConfig(get),
    headless: headlessConfig(get),
    tools: toolsConfig(get),
    diff: diffConfig(get),
    edits: editsConfig(get),
    addresses: addressesConfig(get),
    har: harConfig(get),
    annotate: annotateConfig(get),
    palette: paletteConfig(get),
    minimalOverlays: minimalOverlaysConfig(get),
    cheatsheet: cheatsheetConfig(get),
    panes: panesConfig(get),
    images: imagesConfig(get),
    diagrams: diagramsConfig(get),
    memory: memoryConfig(get),
    extensions: extensionsConfig(get),
    mcp: mcpConfig(get),
    skills: skillsConfig(get),
    models: modelsConfig(get),
    modelRoles: modelRolesConfig(get),
    modelPresets: modelPresetsConfig(get),
    search: searchConfig(get),
    settingsUi: settingsUiConfig(get),
    profiles: profilesConfig(get),
    onboarding: onboardingConfig(get),
    emptyState: emptyStateConfig(get),
    approvals: approvalsConfig(get),
    ask: askConfig(get),
    jobs: jobsConfig(get),
    center: centerConfig(get),
    subscription: subscriptionConfig(get),
    transport: transportConfig(get, home),
    leftovers: leftoversConfig(get),
    queue: queueConfig(get),
    quit: quitConfig(get),
    notifications: notificationsConfig(get),
    environment: environmentConfig(get),
    redaction: redactionConfig(get),
    session: sessionConfig(get),
    subagents: subagentsConfig(get),
    library: libraryConfig(get),
    switching: switchingConfig(get),
    usage: usageConfig(get),
    stats: statsConfig(get),
    failures: failureConfig(get),
    profileEditor: profileEditorConfig(get),
    importSheet: importSheetConfig(get),
    sheets: sheetsConfig(get),
    grants: grantsConfig(get),
    destinations: destinationsConfig(get),
    pluginCredentials: pluginCredentialsConfig(get),
    pluginEditor: pluginEditorConfig(get),
    pluginSecrets: pluginSecretsConfig(get),
    pluginSettings: pluginSettingsConfig(get),
    forgeSetup: forgeSetupConfig(get),
    trackerSetup: trackerSetupConfig(get),
    httpSetup: httpSetupConfig(get),
    mcpContext: mcpContextConfig(get),
    pluginViews: pluginViewsConfig(get),
    extensionOps: extensionOpsConfig(get),
    extensionSources: extensionSourcesConfig(get),
    pluginBundles: pluginBundlesConfig(get),
    history: historyConfig(get),
    receipts: receiptsConfig(get),
    originals: originalsConfig(get),
    instructions: instructionsConfig(get),
    changes: changesConfig(get),
    changesReview: changesReviewConfig(get),
    replay: replayConfig(get),
    copy: copyConfig(get),
    slashCommands: slashCommandsConfig(get),
    fork: forkConfig(get),
    contextView: contextViewConfig(get),
    handoff: handoffConfig(get),
    directories: directoriesConfig(get),
    projects: projectsConfig(get),
    messageActions: messageActionsConfig(get),
    promptHistory: promptHistoryConfig(get),
    contextMenu: contextMenuConfig(get),
    planMode: planModeConfig(get),
    toasts: toastsConfig(get),
    update: updateConfig(get),
    studio: studioConfig(get, home),
    tour: tourConfig(get),
    focus: focusConfig(get),
    split: splitConfig(get),
    privacy: privacyConfig(get),
    storage: storageConfig(get),
    pack: packConfig(get),
    projectConfig: projectConfig(get),
    tokenRate: tokenRateConfig(get),
    dockPills: get(dockPills),
    savedResets: savedResetsConfig(get),
  };
}
