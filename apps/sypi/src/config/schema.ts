import { join } from "node:path";
import {
  compactHeaderColumns,
  composition,
  condenseRows,
  dockMaxRows,
  dockMinRows,
  minTranscriptRows,
  todoMaxRows,
  todoSummaryBelowColumns,
  todosInSidebar,
  composer,
  actionsCommands,
  actionsKeymap,
  continueText,
  labelContinue,
  labelStop,
  labelStopFailed,
  labelStopped,
  labelStopping,
  toolHeartbeatMs,
  density,
  leftSidebarMinColumns,
  leftSidebarWidth,
  rightSidebarMinColumns,
  rightSidebarWidth,
  gemEnabled,
  gemGlyph,
  gemRows,
  gemSeam,
  keyAgents,
  keyLazygit,
  keyNvim,
  keyPaneFullscreen,
  keyQuit,
  keyThemeNext,
  labelComposerPlaceholder,
  labelEmptyTranscript,
  labelStatusPlaceholder,
  labelTitle,
  themeDirectory,
  themeId,
  themeOverrides,
  transcriptAssistantLabel,
  transcriptBubbleWidth,
  transcriptCodeLineNumbers,
  transcriptJumpLabel,
  transcriptRoleLabels,
  transcriptSpacing,
  transcriptStyle,
  transcriptThinkingClosedGlyph,
  transcriptThinkingCollapsed,
  transcriptThinkingLabel,
  transcriptThinkingOpenGlyph,
  transcriptUserLabel,
  SETTINGS,
} from "./definitions.ts";
import { appearanceConfig, type AppearanceConfig } from "./domains/appearance.ts";
import { editorsConfig, type EditorsConfig } from "./domains/editors.ts";
import { approvalsConfig, type ApprovalsConfig } from "./domains/approvals.ts";
import { intentConfig, type IntentConfig } from "./domains/intent.ts";
import { sessionConfig, type SessionConfig } from "./domains/session.ts";
import { subagentsConfig, type SubagentsConfig } from "./domains/subagents.ts";
import { libraryConfig, type LibraryConfig } from "./domains/library.ts";
import { switchingConfig, type SwitchingConfig } from "./domains/switching.ts";
import { promptsConfig, type PromptsConfig } from "./domains/prompts.ts";
import { usageConfig, type UsageConfig } from "./domains/usage.ts";
import { changesConfig, type ChangesConfig } from "./domains/changes.ts";
import { copyConfig, type CopyConfig } from "./domains/copy.ts";
import { statuslineConfig, type StatuslineConfig } from "./domains/statusline.ts";
import { todosConfig, type TodosConfig } from "./domains/todos.ts";
import { goalConfig, type GoalConfig } from "./domains/goal.ts";
import {
  redactionConfig,
  subscriptionConfig,
  type RedactionConfig,
  type SubscriptionConfig,
} from "./domains/subscription.ts";
import { environmentConfig, type EnvironmentConfig } from "./domains/environment.ts";
import { notificationsConfig, type NotificationsConfig } from "./domains/notifications.ts";
import { paletteConfig, type PaletteConfig } from "./domains/palette.ts";
import { imagesConfig, type ImagesConfig } from "./domains/images.ts";
import { panesConfig, type PanesConfig } from "./domains/panes.ts";
import { memoryConfig, type MemoryConfig } from "./domains/memory.ts";
import { extensionsConfig, type ExtensionsConfig } from "./domains/extensions.ts";
import { mcpConfig, type McpConfig } from "./domains/mcp.ts";
import { skillsConfig, type SkillsConfig } from "./domains/skills.ts";
import { modelsConfig, type ModelsConfig } from "./domains/models.ts";
import { searchConfig, type SearchConfig } from "./domains/search.ts";
import { settingsUiConfig, type SettingsUiConfig } from "./domains/settings-ui.ts";
import { toolsConfig, type ToolsConfig } from "./domains/tools.ts";
import { diffConfig, type DiffConfig } from "./domains/diff.ts";
import { editsConfig, type EditsConfig } from "./domains/edits.ts";
import { harConfig, type HarConfig } from "./domains/har.ts";
import { onboardingConfig, type OnboardingConfig } from "./domains/onboarding.ts";
import { profilesConfig, type ProfilesConfig } from "./domains/profiles.ts";
import { actionOverrides } from "./domains/runtime.ts";
import type { ThemeOverrides } from "./domains/theme.ts";
import type { ActionOverrides } from "../actions/catalog.ts";
import type { SettingDefinition } from "./registry.ts";
import { Settings } from "./settings.ts";
import type { Density } from "../theme/tokens.ts";

/** What views read: the applied value of each setting, grouped by domain. */
export interface SypiConfig {
  readonly theme: {
    readonly id: string;
    /** User themes: one `*.json` per theme. */
    readonly directory: string;
    /** Token overrides laid over the active theme: fonts, spacing, radius, icons, colours... */
    readonly overrides: ThemeOverrides;
  };
  readonly density: Density;
  readonly layout: {
    readonly composition: "full" | "minimal";
    /** Terminal widths from which each sidebar shows. */
    readonly leftSidebarMinColumns: number;
    readonly rightSidebarMinColumns: number;
    readonly leftSidebarWidth: number;
    readonly rightSidebarWidth: number;
    /** Below this width the header is one tight row. */
    readonly compactHeaderColumns: number;
    /** Below this height the todo stack and intent line are not drawn. */
    readonly condenseRows: number;
    /** Rows the transcript keeps; the todo stack and approval panel shrink and scroll first. */
    readonly minTranscriptRows: number;
    readonly todoMaxRows: number;
    readonly dockMaxRows: number;
    /** Rows the approval panel always keeps, so its answers stay reachable. */
    readonly dockMinRows: number;
    /** The todo stack lives in the right sidebar when that shows. */
    readonly todosInSidebar: boolean;
    /** Below this width the todo stack is a one-line summary. */
    readonly todoSummaryBelowColumns: number;
  };
  readonly gem: {
    readonly enabled: boolean;
    /** Height of the drawn mark in terminal rows (Kitty route). */
    readonly rows: number;
    /** What the cell route shows instead; empty falls back to the theme's `gem` icon. */
    readonly glyph: string;
    /** Seam colour between facets, `#rrggbb`; empty keeps the brand paper colour. */
    readonly seam: string;
  };
  readonly labels: {
    readonly title: string;
    readonly emptyTranscript: string;
    readonly composerPlaceholder: string;
    readonly statusPlaceholder: string;
  };
  readonly keys: {
    readonly themeNext: string;
    readonly quit: string;
    readonly lazygit: string;
    readonly nvim: string;
    readonly paneFullscreen: string;
    readonly agents: string;
  };
  readonly statusline: StatuslineConfig;
  readonly appearance: AppearanceConfig;
  readonly editors: EditorsConfig;
  readonly intent: IntentConfig;
  readonly todos: TodosConfig;
  readonly goal: GoalConfig;
  readonly tools: ToolsConfig;
  readonly diff: DiffConfig;
  readonly edits: EditsConfig;
  readonly har: HarConfig;
  readonly palette: PaletteConfig;
  readonly panes: PanesConfig;
  readonly images: ImagesConfig;
  readonly memory: MemoryConfig;
  readonly extensions: ExtensionsConfig;
  readonly mcp: McpConfig;
  readonly skills: SkillsConfig;
  readonly models: ModelsConfig;
  readonly search: SearchConfig;
  readonly settingsUi: SettingsUiConfig;
  readonly profiles: ProfilesConfig;
  readonly onboarding: OnboardingConfig;
  readonly approvals: ApprovalsConfig;
  readonly subscription: SubscriptionConfig;
  readonly notifications: NotificationsConfig;
  readonly environment: EnvironmentConfig;
  readonly redaction: RedactionConfig;
  readonly session: SessionConfig;
  readonly subagents: SubagentsConfig;
  readonly library: LibraryConfig;
  readonly switching: SwitchingConfig;
  readonly prompts: PromptsConfig;
  readonly usage: UsageConfig;
  readonly changes: ChangesConfig;
  readonly copy: CopyConfig;
  readonly composer: {
    readonly autoFocus: boolean;
    readonly minRows: number;
    readonly maxRows: number;
    /** Extra newline chord besides Shift+Enter; empty for none. */
    readonly newlineKey: string;
    readonly pasteLines: number;
    readonly pasteChars: number;
    /** Chip text for a collapsed paste; `{lines}` and `{chars}` stand for its size. */
    readonly pasteLabel: string;
    readonly historySize: number;
    readonly completionRows: number;
    readonly completionMatch: "fuzzy" | "prefix";
    readonly slashPrefix: string;
    readonly slashEnabled: boolean;
    readonly slashMaxResults: number;
    readonly filePrefix: string;
    readonly fileEnabled: boolean;
    readonly fileMaxResults: number;
    readonly fileMatch: "fuzzy" | "prefix";
    readonly skillPrefix: string;
    readonly skillEnabled: boolean;
    readonly skillMaxResults: number;
    readonly skillMatch: "fuzzy" | "prefix";
    /** Comma-separated skill folders. */
    readonly skillRoots: string;
    readonly shellPrefix: string;
    readonly shellEnabled: boolean;
    /** Whether a shell command's output goes to the model with the next prompt. */
    readonly shellAddToContext: boolean;
    readonly sendLabel: string;
    readonly stopLabel: string;
  };
  readonly transcript: {
    readonly style: "chat" | "flat" | "compact";
    /** Widest chat bubble as a share of the transcript width. */
    readonly bubbleWidth: "1/2" | "2/3" | "3/4" | "4/5" | "full";
    /** Empty rows between messages. */
    readonly spacing: number;
    readonly roleLabels: boolean;
    readonly userLabel: string;
    readonly assistantLabel: string;
    readonly thinkingCollapsed: boolean;
    readonly thinkingLabel: string;
    readonly thinkingOpenGlyph: string;
    readonly thinkingClosedGlyph: string;
    readonly jumpLabel: string;
    readonly codeLineNumbers: boolean;
  };
  /** The user's `actions.keymap` and `actions.commands` edits, parsed. */
  readonly actions: ActionOverrides;
  readonly runtime: {
    readonly toolHeartbeatMs: number;
    readonly continueText: string;
  };
  readonly runControl: {
    readonly stop: string;
    readonly stopping: string;
    readonly stopped: string;
    readonly continue: string;
    readonly stopFailed: string;
  };
}

/** The views' configuration, read from the applied settings; `home` places the default theme folder. */
export function configFrom(settings: Settings, home: string): SypiConfig {
  const get = <T>(definition: SettingDefinition<T>): T => settings.get(definition);
  const directory = get(themeDirectory);
  return {
    theme: {
      id: get(themeId),
      directory: directory === "" ? join(home, "themes") : directory,
      overrides: get(themeOverrides),
    },
    density: get(density),
    layout: {
      composition: get(composition),
      leftSidebarMinColumns: get(leftSidebarMinColumns),
      rightSidebarMinColumns: get(rightSidebarMinColumns),
      leftSidebarWidth: get(leftSidebarWidth),
      rightSidebarWidth: get(rightSidebarWidth),
      compactHeaderColumns: get(compactHeaderColumns),
      condenseRows: get(condenseRows),
      minTranscriptRows: get(minTranscriptRows),
      todoMaxRows: get(todoMaxRows),
      dockMaxRows: get(dockMaxRows),
      dockMinRows: get(dockMinRows),
      todosInSidebar: get(todosInSidebar),
      todoSummaryBelowColumns: get(todoSummaryBelowColumns),
    },
    gem: {
      enabled: get(gemEnabled),
      rows: get(gemRows),
      glyph: get(gemGlyph),
      seam: get(gemSeam),
    },
    labels: {
      title: get(labelTitle),
      emptyTranscript: get(labelEmptyTranscript),
      composerPlaceholder: get(labelComposerPlaceholder),
      statusPlaceholder: get(labelStatusPlaceholder),
    },
    keys: {
      themeNext: get(keyThemeNext),
      quit: get(keyQuit),
      lazygit: get(keyLazygit),
      nvim: get(keyNvim),
      paneFullscreen: get(keyPaneFullscreen),
      agents: get(keyAgents),
    },
    statusline: statuslineConfig(get),
    appearance: appearanceConfig(get),
    editors: editorsConfig(get),
    intent: intentConfig(get),
    todos: todosConfig(get),
    goal: goalConfig(get),
    tools: toolsConfig(get),
    diff: diffConfig(get),
    edits: editsConfig(get),
    har: harConfig(get),
    palette: paletteConfig(get),
    panes: panesConfig(get),
    images: imagesConfig(get),
    memory: memoryConfig(get),
    extensions: extensionsConfig(get),
    mcp: mcpConfig(get),
    skills: skillsConfig(get),
    models: modelsConfig(get),
    search: searchConfig(get),
    settingsUi: settingsUiConfig(get),
    profiles: profilesConfig(get),
    onboarding: onboardingConfig(get),
    approvals: approvalsConfig(get),
    subscription: subscriptionConfig(get),
    notifications: notificationsConfig(get),
    environment: environmentConfig(get),
    redaction: redactionConfig(get),
    session: sessionConfig(get),
    subagents: subagentsConfig(get),
    library: libraryConfig(get),
    switching: switchingConfig(get),
    prompts: promptsConfig(get, home),
    usage: usageConfig(get),
    changes: changesConfig(get),
    copy: copyConfig(get),
    composer: {
      autoFocus: get(composer.composerAutoFocus),
      minRows: get(composer.composerMinRows),
      maxRows: get(composer.composerMaxRows),
      newlineKey: get(composer.composerNewlineKey),
      pasteLines: get(composer.composerPasteLines),
      pasteChars: get(composer.composerPasteChars),
      pasteLabel: get(composer.composerPasteLabel),
      historySize: get(composer.composerHistorySize),
      completionRows: get(composer.composerCompletionRows),
      completionMatch: get(composer.composerCompletionMatch),
      slashPrefix: get(composer.composerSlashPrefix),
      slashEnabled: get(composer.composerSlashEnabled),
      slashMaxResults: get(composer.composerSlashMaxResults),
      filePrefix: get(composer.composerFilePrefix),
      fileEnabled: get(composer.composerFileEnabled),
      fileMaxResults: get(composer.composerFileMaxResults),
      fileMatch: get(composer.composerFileMatch),
      skillPrefix: get(composer.composerSkillPrefix),
      skillEnabled: get(composer.composerSkillEnabled),
      skillMaxResults: get(composer.composerSkillMaxResults),
      skillMatch: get(composer.composerSkillMatch),
      skillRoots: get(composer.composerSkillRoots),
      shellPrefix: get(composer.composerShellPrefix),
      shellEnabled: get(composer.composerShellEnabled),
      shellAddToContext: get(composer.composerShellAddToContext),
      sendLabel: get(composer.composerSendLabel),
      stopLabel: get(composer.composerStopLabel),
    },
    transcript: {
      style: get(transcriptStyle),
      bubbleWidth: get(transcriptBubbleWidth),
      spacing: get(transcriptSpacing),
      roleLabels: get(transcriptRoleLabels),
      userLabel: get(transcriptUserLabel),
      assistantLabel: get(transcriptAssistantLabel),
      thinkingCollapsed: get(transcriptThinkingCollapsed),
      thinkingLabel: get(transcriptThinkingLabel),
      thinkingOpenGlyph: get(transcriptThinkingOpenGlyph),
      thinkingClosedGlyph: get(transcriptThinkingClosedGlyph),
      jumpLabel: get(transcriptJumpLabel),
      codeLineNumbers: get(transcriptCodeLineNumbers),
    },
    actions: actionOverrides(get(actionsKeymap), get(actionsCommands)),
    runtime: { toolHeartbeatMs: get(toolHeartbeatMs), continueText: get(continueText) },
    runControl: {
      stop: get(labelStop),
      stopping: get(labelStopping),
      stopped: get(labelStopped),
      continue: get(labelContinue),
      stopFailed: get(labelStopFailed),
    },
  };
}

/** The configuration with every setting at its built-in default. */
export function defaultConfig(home: string): SypiConfig {
  return configFrom(new Settings({ registry: SETTINGS, home }), home);
}
