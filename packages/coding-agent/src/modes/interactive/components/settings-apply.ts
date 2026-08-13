import type { ToolExecutionMode } from "@synthryn/sypi-agent-core";
import type { Transport } from "@synthryn/sypi-ai";
import type { SettingsContribution } from "../../../core/tui/settings-contributions.ts";
import { HTTP_IDLE_TIMEOUT_CHOICES } from "../../../core/http-dispatcher.ts";
import type { SettingsCallbacks } from "./settings-config.ts";
import { DEFAULT_PROJECT_TRUST_BY_LABEL } from "./settings-rows.ts";

/**
 * Route a committed row value to the host callback that owns it. The ids and
 * value vocabularies come from `buildSettingsRowCatalog`; unmatched ids belong
 * to host-registered contributions, whose rows only open their own route.
 */
export function applySettingChange(
  id: string,
  newValue: string,
  callbacks: SettingsCallbacks,
  contributions: ReadonlyMap<string, SettingsContribution>,
): void {
  switch (id) {
    case "profiles":
      callbacks.onProfilesOpen();
      break;
    case "autocompact":
      callbacks.onAutoCompactChange(newValue === "true");
      break;
    case "show-images":
      callbacks.onShowImagesChange(newValue === "true");
      break;
    case "image-width-cells":
      callbacks.onImageWidthCellsChange(parseInt(newValue, 10));
      break;
    case "auto-resize-images":
      callbacks.onAutoResizeImagesChange(newValue === "true");
      break;
    case "block-images":
      callbacks.onBlockImagesChange(newValue === "true");
      break;
    case "skill-commands":
      callbacks.onEnableSkillCommandsChange(newValue === "true");
      break;
    case "steering-mode":
      callbacks.onSteeringModeChange(newValue as "all" | "one-at-a-time");
      break;
    case "working-indicator":
      callbacks.onWorkingIndicatorChange(newValue as "derived" | "model-intent");
      break;
    case "working-status":
      callbacks.onShowWorkingStatusChange(newValue === "shown");
      break;
    case "tool-execution-mode":
      callbacks.onToolExecutionModeChange(newValue as ToolExecutionMode);
      break;
    case "follow-up-mode":
      callbacks.onFollowUpModeChange(newValue as "all" | "one-at-a-time");
      break;
    case "transport":
      callbacks.onTransportChange(newValue as Transport);
      break;
    case "http-idle-timeout": {
      const choice = HTTP_IDLE_TIMEOUT_CHOICES.find((item) => item.label === newValue);
      if (choice) {
        callbacks.onHttpIdleTimeoutMsChange(choice.timeoutMs);
      }
      break;
    }
    case "hide-thinking":
      callbacks.onHideThinkingBlockChange(newValue === "true");
      break;
    case "tool-output-expanded":
      callbacks.onToolOutputExpandedChange(newValue === "expanded");
      break;
    case "cache-miss-notices":
      callbacks.onShowCacheMissNoticesChange(newValue === "true");
      break;
    case "collapse-changelog":
      callbacks.onCollapseChangelogChange(newValue === "true");
      break;
    case "quiet-startup":
      callbacks.onQuietStartupChange(newValue === "true");
      break;
    case "update-check":
      callbacks.onUpdateCheckChange(newValue === "true");
      break;
    case "star-invite":
      callbacks.onShowStarInviteChange(newValue === "true");
      break;
    case "install-telemetry":
      callbacks.onEnableInstallTelemetryChange(newValue === "true");
      break;
    case "telemetry":
      callbacks.onEnableTelemetryChange(newValue === "true");
      break;
    case "default-project-trust": {
      const defaultProjectTrust = DEFAULT_PROJECT_TRUST_BY_LABEL.get(newValue);
      if (defaultProjectTrust) {
        callbacks.onDefaultProjectTrustChange(defaultProjectTrust);
      }
      break;
    }
    case "tree-filter-mode":
      callbacks.onTreeFilterModeChange(
        newValue as "default" | "no-tools" | "user-only" | "labeled-only" | "all",
      );
      break;
    case "show-hardware-cursor":
      callbacks.onShowHardwareCursorChange(newValue === "true");
      break;
    case "editor-padding":
      callbacks.onEditorPaddingXChange(parseInt(newValue, 10));
      break;
    case "composer-placeholder":
      callbacks.onComposerPlaceholderChange(newValue === "default" ? undefined : newValue);
      break;
    case "output-padding":
      callbacks.onOutputPadChange(newValue === "0" ? 0 : 1);
      break;
    case "autocomplete-max-visible":
      callbacks.onAutocompleteMaxVisibleChange(parseInt(newValue, 10));
      break;
    case "composer-history-limit":
      callbacks.onComposerHistoryLimitChange(parseInt(newValue, 10));
      break;
    case "clear-on-shrink":
      callbacks.onClearOnShrinkChange(newValue === "true");
      break;
    case "terminal-progress":
      callbacks.onShowTerminalProgressChange(newValue === "true");
      break;
    case "double-escape-action":
      callbacks.onDoubleEscapeActionChange(newValue as "fork" | "tree" | "none");
      break;
    case "analytics":
      callbacks.onEnableAnalyticsChange(newValue === "true");
      break;
    case "websocket-timeout":
      callbacks.onWebSocketConnectTimeoutMsChange(parseInt(newValue, 10));
      break;
    case "http-proxy":
      callbacks.onHttpProxyChange(newValue === "unset" ? undefined : newValue);
      break;
    case "external-editor":
      callbacks.onExternalEditorChange(newValue === "default" ? undefined : newValue);
      break;
    case "session-dir":
      callbacks.onSessionDirChange(newValue === "unset" ? undefined : newValue);
      break;
    case "code-block-indent":
      callbacks.onCodeBlockIndentChange(newValue);
      break;
    case "theme":
      callbacks.onThemeChange(newValue);
      break;
    default:
      const contribution = contributions.get(id);
      if (contribution?.change !== undefined) {
        contribution.change(newValue);
      } else {
        contribution?.open?.();
      }
      break;
  }
}
