// UI Components for extensions
export { ArminComponent } from "./armin.ts";
export { AssistantMessageComponent } from "./assistant-message.ts";
export { BashExecutionComponent } from "./bash-execution.ts";
export { BorderedLoader } from "./bordered-loader.ts";
export { BranchSummaryMessageComponent } from "./branch-summary-message.ts";
export { CompactionSummaryMessageComponent } from "./compaction-summary-message.ts";
export { CustomEditor } from "./custom-editor.ts";
export { CustomMessageComponent } from "./custom-message.ts";
export { renderDiff } from "./diff.ts";
export { DynamicBorder } from "./dynamic-border.ts";
export {
  createDiagnosticsBoard,
  diagnosticsItems,
  openDiagnosticsWorkspace,
  type DiagnosticsBoard,
  type DiagnosticsItem,
  type OpenDiagnosticsWorkspaceOptions,
} from "./doctor-diagnostics-workspace.ts";
export { ExtensionEditorComponent } from "./extension-editor.ts";
export { ExtensionInputComponent } from "./extension-input.ts";
export { ExtensionSelectorComponent } from "./extension-selector.ts";
export {
  FirstTimeSetupComponent,
  type FirstTimeSetupOptions,
  type FirstTimeSetupResult,
} from "./first-time-setup.ts";
export { keyHint, keyText, rawKeyHint } from "./keybinding-hints.ts";
export { LoginDialogComponent } from "./login-dialog.ts";
export { ModelSelectorComponent } from "./model-selector.ts";
export { NoticesComponent } from "./notices.ts";
export { OAuthSelectorComponent } from "./oauth-selector.ts";
export { ProfileWorkspaceComponent, type ProfileWorkspaceOptions } from "./profile-workspace.ts";
export {
  ARCHIVED_REPORTS_HINT,
  buildReportBoardRows,
  createReportBoard,
  DELETE_REPORT_HINT,
  OPEN_REPORTS_HINT,
  reportAge,
  type LegacyReportBoardRecord,
  type ReportBoard,
  type ReportBoardAction,
  type ReportBoardRecord,
} from "./report-board.ts";
export {
  ReportWorkspaceComponent,
  type ReportWorkspaceOptions,
  type ReportWorkspaceTheme,
} from "./report-workspace.ts";
export { SessionSelectorComponent } from "./session-selector.ts";
export {
  type SettingsCallbacks,
  type SettingsConfig,
  SettingsSelectorComponent,
} from "./settings-selector.ts";
export { ShowImagesSelectorComponent } from "./show-images-selector.ts";
export { SkillInvocationMessageComponent } from "./skill-invocation-message.ts";
export { ThemeSelectorComponent } from "./theme-selector.ts";
export {
  buildThemeGalleryEntries,
  parseThemeGalleryCatalog,
  readThemeGalleryCatalog,
  searchThemeGallery,
  ThemeGalleryComponent,
  type ThemeGalleryCatalog,
  type ThemeGalleryEntry,
  type ThemeGalleryOptions,
} from "./theme-gallery.ts";
export { ToolExecutionComponent, type ToolExecutionOptions } from "./tool-execution.ts";
export { ThemePackagesSubmenu, themePackagesSettingRow } from "./settings-theme-package-rows.ts";
export { TranscriptSection, type TranscriptSectionOptions } from "./transcript-section.ts";
export { TreeSelectorComponent } from "./tree-selector.ts";
export { TrustSelectorComponent } from "./trust-selector.ts";
export { UserMessageComponent } from "./user-message.ts";
export { UserMessageSelectorComponent } from "./user-message-selector.ts";
export { truncateToVisualLines, type VisualTruncateResult } from "./visual-truncate.ts";
