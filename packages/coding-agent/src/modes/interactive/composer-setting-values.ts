import type { SettingsManager } from "../../core/settings-manager.ts";
import { formatTokens } from "../../core/tui/statusline/hud-render.ts";

export interface ComposerSettingValueState {
  readonly settings: SettingsManager;
  readonly activeProfile: string;
  readonly model: { readonly provider: string; readonly id: string } | undefined;
  readonly thinkingLevel: string;
}

function enabled(value: boolean): string {
  return value ? "on" : "off";
}

/** Current values shown beside direct Settings routes in the command palette. */
export function composerSettingValue(
  id: string,
  state: ComposerSettingValueState,
): string | undefined {
  const settings = state.settings;
  switch (id) {
    case "profiles":
      return state.activeProfile;
    case "models":
      return state.model === undefined
        ? "not selected"
        : `${state.model.provider}/${state.model.id}`;
    case "theme":
      return settings.getTheme() ?? "default";
    case "motion":
      return settings.getMotionLevel();
    case "presentation":
      return settings.getAppearanceMode();
    case "show-images":
      return enabled(settings.getShowImages());
    case "image-width-cells":
      return String(settings.getImageWidthCells());
    case "auto-resize-images":
      return enabled(settings.getImageAutoResize());
    case "block-images":
      return enabled(settings.getBlockImages());
    case "editor-padding":
      return String(settings.getEditorPaddingX());
    case "output-padding":
      return String(settings.getOutputPad());
    case "code-block-indent":
      return JSON.stringify(settings.getCodeBlockIndent());
    case "show-hardware-cursor":
      return enabled(settings.getShowHardwareCursor());
    case "autocomplete-max-visible":
      return String(settings.getAutocompleteMaxVisible());
    case "steering-mode":
      return settings.getSteeringMode();
    case "follow-up-mode":
      return settings.getFollowUpMode();
    case "working-indicator":
      return settings.getWorkingIndicator();
    case "hide-thinking":
      return enabled(settings.getHideThinkingBlock());
    case "cache-miss-notices":
      return enabled(settings.getShowCacheMissNotices());
    case "double-escape-action":
      return settings.getDoubleEscapeAction();
    case "external-editor":
      return settings.getExternalEditorCommand();
    case "update-check":
      return enabled(settings.getUpdateCheckEnabled());
    case "autocompact":
      return enabled(settings.getCompactionEnabled());
    case "compaction-reserve":
      return formatTokens(settings.getCompactionReserveTokens());
    case "compaction-keep-recent":
      return formatTokens(settings.getCompactionKeepRecentTokens());
    case "branch-summary-skip-prompt":
      return enabled(settings.getBranchSummarySkipPrompt());
    case "branch-summary-reserve":
      return formatTokens(settings.getBranchSummarySettings().reserveTokens);
    case "thinking":
      return state.thinkingLevel;
    case "transport":
      return settings.getTransport();
    case "http-idle-timeout":
      return `${settings.getHttpIdleTimeoutMs()} ms`;
    case "http-proxy":
      return settings.getHttpProxy() ?? "off";
    case "websocket-timeout": {
      const timeout = settings.getWebSocketConnectTimeoutMs();
      return timeout === undefined ? "default" : `${timeout} ms`;
    }
    case "skill-commands":
      return enabled(settings.getEnableSkillCommands());
    case "discovery-enabled":
      return enabled(settings.getDiscoverySettings().enabled !== false);
    case "discovery-untrusted":
      return enabled(settings.getDiscoverySettings().allowUntrusted === true);
    case "tree-filter-mode":
      return settings.getTreeFilterMode();
    case "skills-paths":
      return settings.getSkillPaths().join(", ") || "none";
    case "prompts-paths":
      return settings.getPromptTemplatePaths().join(", ") || "none";
    case "themes-paths":
      return settings.getThemePaths().join(", ") || "none";
    case "extension-packages":
      return String(settings.getPackages().length);
    case "default-project-trust":
      return settings.getDefaultProjectTrust();
    case "terminal-progress":
      return enabled(settings.getShowTerminalProgress());
    case "analytics":
      return enabled(settings.getEnableAnalytics());
    case "telemetry":
      return enabled(settings.getEnableTelemetry());
    case "install-telemetry":
      return enabled(settings.getEnableInstallTelemetry());
    case "retry-enabled":
      return enabled(settings.getRetryEnabled());
    case "retry-max-retries":
      return String(settings.getRetrySettings().maxRetries);
    case "retry-base-delay":
      return `${settings.getRetrySettings().baseDelayMs} ms`;
    case "retry-failover-models":
      return settings.getRetryFailoverModels().join(", ") || "none";
    case "debug-mode":
      return String(settings.getDebugEnabled());
    case "quiet-startup":
      return enabled(settings.getQuietStartup());
    case "collapse-changelog":
      return enabled(settings.getCollapseChangelog());
    case "clear-on-shrink":
      return enabled(settings.getClearOnShrink());
    case "shell-path":
      return settings.getShellPath() ?? "default";
    case "shell-command-prefix":
      return settings.getShellCommandPrefix() ?? "none";
    case "npm-command":
      return settings.getNpmCommand()?.join(" ") ?? "default";
    case "session-dir":
      return settings.getSessionDir() ?? "default";
    default:
      return undefined;
  }
}
