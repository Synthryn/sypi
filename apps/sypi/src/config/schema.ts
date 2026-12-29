import { join } from "node:path";
import {
  keyCheatsheet,
  keySplit,
  keySplitNarrower,
  keySplitWider,
  keyFocus,
  keyActionChords,
  type KeyActionChords,
} from "./domains/keys.ts";
import { keyContextMenu, keyContextMenuAlt } from "./domains/context-menu.ts";
import { centerKey } from "./domains/center.ts";
import { findKey } from "./domains/find.ts";
import { keyPreset } from "./domains/key-presets.ts";
import { withMotionChoice } from "./domains/progress.ts";
import { withPreset } from "../actions/presets.ts";
import {
  compactHeaderColumns,
  condenseRows,
  dockMaxRows,
  hintsOneRow,
  dockMinRows,
  minTranscriptRows,
  todoMaxRows,
  todoSummaryBelowColumns,
  todosInSidebar,
  composer,
  actionsCommands,
  actionsKeymap,
  confirmInterrupt,
  continueText,
  continueWords,
  labelConfirmStop,
  labelContinue,
  labelStop,
  labelStopFailed,
  labelStopped,
  labelStopping,
  toolHeartbeatMs,
  allowFiles,
  allowFileWrites,
  allowCommands,
  commandApproval,
  density,
  leftSidebarMinColumns,
  leftSidebarWidth,
  rightSidebarMinColumns,
  rightSidebarWidth,
  keyAgents,
  keyAgentsStop,
  keyLazygit,
  keyNvim,
  keyPaneFullscreen,
  keyQuit,
  keyThemeNext,
  labelComposerPlaceholder,
  labelEmptyTranscript,
  labelTitle,
  themeDirectory,
  themeId,
  themeOverrides,
  SETTINGS,
} from "./definitions.ts";
import * as transcriptDomain from "./domains/transcript.ts";
import { actionOverrides } from "./domains/runtime.ts";
import { commandReviewer, runtimeTuning } from "./domains/runtime-limits.ts";
import { backgroundModelTuning } from "./domains/background-model.ts";
import type { ThemeOverrides } from "./domains/theme.ts";
import type { ActionOverrides } from "../actions/overrides.ts";
import type { ReadSetting } from "./registry.ts";
import { Settings } from "./settings.ts";
import { domainConfigFrom, type DomainConfig } from "./domain-config.ts";
import { composerInputConfig, type ComposerInputConfig } from "./domains/composer-input.ts";
import { allSkillRoots } from "./domains/skills.ts";
import type { ToolAccess } from "../runtime/launch-args.ts";
import type { Density } from "../theme/tokens.ts";
/** What views read: the applied value of each setting, grouped by domain. */
export interface SypiConfig extends DomainConfig {
  readonly theme: {
    readonly id: string;
    /** User themes: one `*.json` per theme. */
    readonly directory: string;
    /** Token overrides laid over the active theme: fonts, spacing, radius, icons, colours... */
    readonly overrides: ThemeOverrides;
  };
  readonly density: Density;
  readonly layout: {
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
    /** Key hints stay on one row; the least important are left out when they do not fit. */
    readonly hintsOneRow: boolean;
    /** The todo stack lives in the right sidebar when that shows. */
    readonly todosInSidebar: boolean;
    /** Below this width the todo stack is a one-line summary. */
    readonly todoSummaryBelowColumns: number;
  };
  readonly labels: {
    readonly title: string;
    readonly emptyTranscript: string;
    readonly composerPlaceholder: string;
  };
  readonly keys: {
    readonly themeNext: string;
    readonly quit: string;
    readonly lazygit: string;
    readonly nvim: string;
    readonly paneFullscreen: string;
    readonly agents: string;
    readonly agentsStop: string;
    readonly focus: string;
    readonly split: string;
    readonly splitWider: string;
    readonly splitNarrower: string;
    readonly center: string;
    readonly find: string;
    readonly cheatsheet: string;
    readonly contextMenu: string;
    readonly contextMenuAlt: string;
  } & KeyActionChords;
  readonly composer: {
    readonly autoFocus: boolean;
    readonly minRows: number;
    readonly maxRows: number;
    /** Extra newline chord besides Shift+Enter; empty for none. */
    readonly newlineKey: string;
    readonly pasteLines: number;
    readonly pasteChars: number;
    /** A paste of this many lines offers the paste menu; 0 turns the menu off. */
    readonly pasteMenuLines: number;
    readonly pasteMenuWidth: number;
    /** Most files one prompt attaches through mentions. */
    readonly maxMentions: number;
    /** Chord that makes the next paste insert as plain text, never collapsed; empty for none. */
    readonly rawPasteKey: string;
    /** Chip text for a collapsed paste; `{lines}` and `{chars}` stand for its size. */
    readonly pasteLabel: string;
    readonly historySize: number;
    readonly keepClearedDraft: boolean;
    readonly completionRows: number;
    readonly minimalCompletionRows: number;
    readonly completionMatch: "fuzzy" | "prefix";
    readonly slashPrefix: string;
    readonly slashEnabled: boolean;
    readonly slashMaxResults: number;
    readonly filePrefix: string;
    readonly noFilesLabel: string;
    readonly noSkillsLabel: string;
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
    readonly shellAddToContext: boolean;
    readonly sendLabel: string;
    readonly stopLabel: string;
    readonly border: "none" | "line" | "accent";
    readonly marker: "chevron" | "elbow" | "none";
    readonly doubleEscape: "none" | "rewind" | "tree";
    readonly doubleEscapeMs: number;
  } & ComposerInputConfig;
  readonly transcript: {
    readonly style: "chat" | "flat" | "compact";
    /** Widest chat bubble as a share of the transcript width. */
    readonly bubbleWidth: "auto" | "1/2" | "2/3" | "3/4" | "4/5" | "full";
    /** Empty rows between messages. */
    readonly spacing: number;
    readonly bubblePaddingY: number;
    /** Empty columns at each side of the transcript. */
    readonly gutter: string;
    /** Widest the conversation grows, in columns. */
    readonly columnWidth: string;
    readonly roleLabels: boolean;
    /** One bubble for an assistant turn's consecutive messages. */
    readonly groupReplies: boolean;
    /** Most messages in one drawn piece of a long turn. */
    readonly groupChunk: number;
    readonly userLabel: string;
    readonly assistantLabel: string;
    readonly thinkingCollapsed: boolean;
    readonly thinkingHidden: boolean;
    readonly thinkingLabel: string;
    readonly thinkingOpenGlyph: string;
    readonly thinkingClosedGlyph: string;
    readonly jumpLabel: string;
    readonly foldCompacted: boolean;
    readonly foldLabel: string;
    readonly failedTitle: string;
    readonly blockedTitle: string;
    readonly refusedTitle: string;
    readonly newSessionLabel: string;
    readonly limitTitle: string;
    readonly continueLabel: string;
    readonly retryLabel: string;
    readonly copyDetailsLabel: string;
    readonly codeLineNumbers: boolean;
    readonly commitChips: boolean;
    readonly packageRequestLabel: string;
    readonly packageRequestCollapsed: boolean;
  };
  /** The user's `actions.keymap` and `actions.commands` edits, parsed. */
  readonly actions: ActionOverrides;
  readonly runtime: {
    readonly toolHeartbeatMs: number;
    readonly continueText: string;
    readonly confirmInterrupt: boolean;
    readonly continueWords: string;
    /** What the agent may ask for; the runtime starts with these as its ceiling. */
    readonly access: ToolAccess;
  };
  readonly runControl: {
    readonly stop: string;
    readonly stopping: string;
    readonly stopped: string;
    readonly continue: string;
    readonly stopFailed: string;
    readonly confirmStop: string;
  };
}
export const configFrom = (settings: Settings, home: string): SypiConfig =>
  withMotionChoice(settings, (get) => configFromGetter(get, home));
/** The same configuration from any source of values, such as the Settings page's staged choices. */
export function configFromGetter(get: ReadSetting, home: string): SypiConfig {
  const directory = get(themeDirectory);
  const domains = domainConfigFrom(get, home);
  return {
    theme: {
      id: get(themeId),
      directory: directory === "" ? join(home, "themes") : directory,
      overrides: get(themeOverrides),
    },
    density: get(density),
    layout: {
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
      hintsOneRow: get(hintsOneRow),
      todosInSidebar: get(todosInSidebar),
      todoSummaryBelowColumns: get(todoSummaryBelowColumns),
    },
    labels: {
      title: get(labelTitle),
      emptyTranscript: get(labelEmptyTranscript),
      composerPlaceholder: get(labelComposerPlaceholder),
    },
    keys: {
      themeNext: get(keyThemeNext),
      quit: get(keyQuit),
      lazygit: get(keyLazygit),
      nvim: get(keyNvim),
      paneFullscreen: get(keyPaneFullscreen),
      agents: get(keyAgents),
      agentsStop: get(keyAgentsStop),
      focus: get(keyFocus),
      split: get(keySplit),
      splitWider: get(keySplitWider),
      splitNarrower: get(keySplitNarrower),
      center: get(centerKey),
      find: get(findKey),
      cheatsheet: get(keyCheatsheet),
      contextMenu: get(keyContextMenu),
      contextMenuAlt: get(keyContextMenuAlt),
      ...keyActionChords(get),
    },
    ...domains,
    composer: {
      autoFocus: get(composer.composerAutoFocus),
      minRows: get(composer.composerMinRows),
      maxRows: get(composer.composerMaxRows),
      newlineKey: get(composer.composerNewlineKey),
      pasteLines: get(composer.composerPasteLines),
      pasteChars: get(composer.composerPasteChars),
      pasteMenuLines: get(composer.composerPasteMenuLines),
      pasteMenuWidth: get(composer.composerPasteMenuWidth),
      maxMentions: get(composer.composerMaxMentions),
      rawPasteKey: get(composer.composerRawPasteKey),
      pasteLabel: get(composer.composerPasteLabel),
      historySize: get(composer.composerHistorySize),
      keepClearedDraft: get(composer.composerKeepClearedDraft),
      completionRows: get(composer.composerCompletionRows),
      minimalCompletionRows: get(composer.composerMinimalCompletionRows),
      completionMatch: get(composer.composerCompletionMatch),
      slashPrefix: get(composer.composerSlashPrefix),
      slashEnabled: get(composer.composerSlashEnabled),
      slashMaxResults: get(composer.composerSlashMaxResults),
      filePrefix: get(composer.composerFilePrefix),
      noFilesLabel: get(composer.composerNoFilesLabel),
      noSkillsLabel: get(composer.composerNoSkillsLabel),
      fileEnabled: get(composer.composerFileEnabled),
      fileMaxResults: get(composer.composerFileMaxResults),
      fileMatch: get(composer.composerFileMatch),
      skillPrefix: get(composer.composerSkillPrefix),
      skillEnabled: get(composer.composerSkillEnabled),
      skillMaxResults: get(composer.composerSkillMaxResults),
      skillMatch: get(composer.composerSkillMatch),
      skillRoots: allSkillRoots(get),
      shellPrefix: get(composer.composerShellPrefix),
      shellEnabled: get(composer.composerShellEnabled),
      shellAddToContext: get(composer.composerShellAddToContext),
      sendLabel: get(composer.composerSendLabel),
      stopLabel: get(composer.composerStopLabel),
      border: get(composer.composerBorder),
      marker: get(composer.composerMarker),
      doubleEscape: get(composer.composerDoubleEscape),
      doubleEscapeMs: get(composer.composerDoubleEscapeMs),
      ...composerInputConfig(get),
    },
    transcript: {
      style: get(transcriptDomain.transcriptStyle),
      bubbleWidth: get(transcriptDomain.transcriptBubbleWidth),
      spacing: get(transcriptDomain.transcriptSpacing),
      bubblePaddingY: get(transcriptDomain.transcriptBubblePaddingY),
      gutter: get(transcriptDomain.transcriptGutter),
      columnWidth: get(transcriptDomain.transcriptColumnWidth),
      roleLabels: get(transcriptDomain.transcriptRoleLabels),
      groupReplies: get(transcriptDomain.transcriptGroupReplies),
      groupChunk: get(transcriptDomain.transcriptGroupChunk),
      userLabel: get(transcriptDomain.transcriptUserLabel),
      assistantLabel: get(transcriptDomain.transcriptAssistantLabel),
      thinkingCollapsed: get(transcriptDomain.transcriptThinkingCollapsed),
      thinkingHidden: get(transcriptDomain.transcriptThinkingHidden),
      thinkingLabel: get(transcriptDomain.transcriptThinkingLabel),
      thinkingOpenGlyph: get(transcriptDomain.transcriptThinkingOpenGlyph),
      thinkingClosedGlyph: get(transcriptDomain.transcriptThinkingClosedGlyph),
      jumpLabel: get(transcriptDomain.transcriptJumpLabel),
      foldCompacted: get(transcriptDomain.transcriptFoldCompacted),
      foldLabel: get(transcriptDomain.transcriptFoldLabel),
      failedTitle: get(transcriptDomain.transcriptFailedTitle),
      blockedTitle: get(transcriptDomain.transcriptBlockedTitle),
      refusedTitle: get(transcriptDomain.transcriptRefusedTitle),
      newSessionLabel: get(transcriptDomain.transcriptNewSessionLabel),
      limitTitle: get(transcriptDomain.transcriptLimitTitle),
      continueLabel: get(transcriptDomain.transcriptContinueLabel),
      packageRequestLabel: get(transcriptDomain.transcriptPackageRequestLabel),
      packageRequestCollapsed: get(transcriptDomain.transcriptPackageRequestCollapsed),
      retryLabel: get(transcriptDomain.transcriptRetryLabel),
      copyDetailsLabel: get(transcriptDomain.transcriptCopyDetailsLabel),
      codeLineNumbers: get(transcriptDomain.transcriptCodeLineNumbers),
      commitChips: get(transcriptDomain.transcriptCommitChips),
    },
    actions: withPreset(get(keyPreset), actionOverrides(get(actionsKeymap), get(actionsCommands))),
    runtime: {
      toolHeartbeatMs: get(toolHeartbeatMs),
      continueText: get(continueText),
      confirmInterrupt: get(confirmInterrupt),
      continueWords: get(continueWords),
      access: {
        files: get(allowFiles),
        fileWrites: get(allowFileWrites),
        commands: get(allowCommands)
          .split(",")
          .filter((entry) => entry !== ""),
        commandApproval: get(commandApproval),
        tuning: {
          ...runtimeTuning(get),
          ...backgroundModelTuning(get),
          ...(domains.transport.customProviders.enabled && {
            providersFile: domains.transport.customProviders.path,
          }),
        },
        reviewer: commandReviewer(get),
      },
    },
    runControl: {
      stop: get(labelStop),
      stopping: get(labelStopping),
      stopped: get(labelStopped),
      continue: get(labelContinue),
      stopFailed: get(labelStopFailed),
      confirmStop: get(labelConfirmStop),
    },
  };
}
export const defaultConfig = (home: string): SypiConfig =>
  configFrom(new Settings({ registry: SETTINGS, home }), home);
