import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { SettingItem } from "@synthryn/sypi-tui";
import type { ThinkingBudgetsSettings, WarningSettings } from "../../../core/settings-manager.ts";
import { getAvailableThemes, parseAutoThemeSetting, themeIdentityName } from "../theme/theme.ts";
import { keyDisplayText } from "./keybinding-hints.ts";
import type {
  RetryConfig,
  ShellConfig,
  SettingsCallbacks,
  SettingsConfig,
} from "./settings-config.ts";
import {
  SelectSubmenu,
  SettingsGroupSubmenu,
  TextSettingSubmenu,
  ThemeSubmenu,
  WarningSettingsSubmenu,
} from "./settings-submenus.ts";
import { StatuslineOrderSubmenu, statuslineOrderSummary } from "./statusline-order.ts";

const THINKING_DESCRIPTIONS: Record<ThinkingLevel, string> = {
  off: "no reasoning",
  minimal: "very brief reasoning (~1k tokens)",
  low: "light reasoning (~2k tokens)",
  medium: "moderate reasoning (~8k tokens)",
  high: "deep reasoning (~16k tokens)",
  xhigh: "extra-high reasoning (~32k tokens)",
  max: "maximum reasoning",
};

/**
 * Mutable snapshots shared by submenu rows. Rows inside a submenu commit
 * through these so reopening the submenu shows the values chosen this session.
 */
export interface SettingsRowSnapshots {
  warnings: WarningSettings;
  retry: RetryConfig;
  shell: ShellConfig;
  budgets: ThinkingBudgetsSettings;
  branchSummary: { reserveTokens: number; skipPrompt: boolean };
  compactionTokens: { reserveTokens: number; keepRecentTokens: number };
}

export function autocompactSettingRow(
  config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem {
  return {
    id: "autocompact",
    label: "auto-compact",
    description: "automatically compact context when it grows too large",
    searchTerms: "compaction reserve keep tokens context",
    currentValue: config.autoCompact ? "true" : "false",
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      new SettingsGroupSubmenu(
        "auto-compact",
        "automatically compact context when it grows too large",
        [
          {
            id: "compaction-enabled",
            label: "enabled",
            description: "compact context automatically when it grows too large",
            currentValue: config.autoCompact ? "true" : "false",
            values: ["true", "false"],
          },
          {
            id: "compaction-reserve",
            label: "reserve tokens",
            description: "tokens kept free for the compacted summary and the next response",
            currentValue: String(snapshots.compactionTokens.reserveTokens),
            values: ["8192", "16384", "32768", "65536"],
          },
          {
            id: "compaction-keep-recent",
            label: "keep recent tokens",
            description: "tokens of recent messages kept verbatim when context is compacted",
            currentValue: String(snapshots.compactionTokens.keepRecentTokens),
            values: ["8192", "20000", "32768", "65536"],
          },
        ],
        (id, value) => {
          switch (id) {
            case "compaction-enabled":
              callbacks.onAutoCompactChange(value === "true");
              break;
            case "compaction-reserve":
              snapshots.compactionTokens = {
                ...snapshots.compactionTokens,
                reserveTokens: parseInt(value, 10),
              };
              callbacks.onCompactionTokensChange({ ...snapshots.compactionTokens });
              break;
            case "compaction-keep-recent":
              snapshots.compactionTokens = {
                ...snapshots.compactionTokens,
                keepRecentTokens: parseInt(value, 10),
              };
              callbacks.onCompactionTokensChange({ ...snapshots.compactionTokens });
              break;
          }
        },
        () => done(),
      ),
  };
}

export function warningsSettingRow(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem {
  return {
    id: "warnings",
    label: "warnings",
    description: "show or hide local diagnostic notices; warning state never leaves this machine",
    currentValue: "configure",
    submenu: (_currentValue, done) =>
      new WarningSettingsSubmenu(
        snapshots.warnings,
        (warnings) => {
          snapshots.warnings = warnings;
          callbacks.onWarningsChange(warnings);
        },
        () => done(),
      ),
  };
}

export function thinkingSettingRow(
  config: SettingsConfig,
  callbacks: SettingsCallbacks,
): SettingItem {
  return {
    id: "thinking",
    label: "thinking level",
    description: "reasoning depth for thinking-capable models",
    currentValue: config.thinkingLevel,
    submenu: (currentValue, done) =>
      new SelectSubmenu(
        "thinking level",
        "select reasoning depth for thinking-capable models",
        config.availableThinkingLevels.map((level) => ({
          value: level,
          label: level,
          description: THINKING_DESCRIPTIONS[level],
        })),
        currentValue,
        (value) => {
          callbacks.onThinkingLevelChange(value as ThinkingLevel);
          done(value);
        },
        () => done(),
      ),
  };
}

export function themeSettingRow(config: SettingsConfig, callbacks: SettingsCallbacks): SettingItem {
  const pairedTheme = parseAutoThemeSetting(config.currentTheme);
  const currentThemeIdentity = themeIdentityName(
    pairedTheme
      ? config.terminalTheme === "light"
        ? pairedTheme.lightTheme
        : pairedTheme.darkTheme
      : config.currentTheme,
  );
  return {
    id: "theme",
    label: "appearance",
    description: "theme identity and whole-interface system, dark, or light mode",
    currentValue: currentThemeIdentity,
    submenu: (currentValue, done) =>
      new ThemeSubmenu(
        currentValue,
        config.appearance,
        config.terminalTheme,
        getAvailableThemes(),
        callbacks,
        done,
      ),
  };
}

export function statuslineOrderSettingRow(
  statusline: NonNullable<SettingsConfig["statusline"]>,
  models: SettingsConfig["models"],
): SettingItem {
  return {
    id: "statusline-order",
    label: "statusline segments",
    description: "which HUD segments show and in what order, for the active profile",
    searchTerms: "hud footer statusline segments order model context cost git session",
    currentValue: statuslineOrderSummary(statusline.order()),
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) => {
      const pinnedBy = statusline.orderPinnedBy?.();
      return new StatuslineOrderSubmenu({
        profile: statusline.profile(),
        order: statusline.order(),
        setOrder: statusline.setOrder,
        settings: statusline.statuslineSettings,
        ...(pinnedBy === undefined ? {} : { pinnedBy }),
        modelName:
          models?.active === undefined
            ? undefined
            : `${models.active.provider}/${models.active.id}`,
        done: (value?: string) => done(value),
      });
    },
  };
}

export function presentationSettingRow(
  presentation: NonNullable<SettingsConfig["presentation"]>,
): SettingItem {
  return {
    id: "presentation",
    label: "terminal presentation",
    description: "glyphs, color depth, motion, contrast, and color-vision cues",
    currentValue: presentation.currentValue,
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      presentation.open(() => done()),
  };
}

export function externalEditorSettingRow(config: SettingsConfig): SettingItem {
  const externalEditorKey = keyDisplayText("app.editor.external");
  return {
    id: "external-editor",
    label: "external editor",
    description: `${externalEditorKey} opens the current message in an external editor; empty restores $VISUAL/$EDITOR or nano`,
    searchTerms: "editor ctrl+g external command",
    currentValue: config.externalEditorCommand,
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      new TextSettingSubmenu(
        "external editor",
        "command run when opening the current message externally; empty restores $VISUAL/$EDITOR or nano",
        config.externalEditorCommand,
        (value) => done(value === "" ? "default" : value),
        () => done(),
      ),
  };
}

export function branchSummarySettingRow(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem {
  return {
    id: "branch-summary",
    label: "branch summary",
    description: "summary generated when a session on a branch ends",
    searchTerms: "branch summary summarize git",
    currentValue: snapshots.branchSummary.skipPrompt ? "skip prompt" : "on",
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      new SettingsGroupSubmenu(
        "branch summary",
        "summary generated when a session on a branch ends",
        [
          {
            id: "branch-summary-skip-prompt",
            label: "skip prompt",
            description: "skip the summarize branch prompt and skip summarizing",
            currentValue: snapshots.branchSummary.skipPrompt ? "true" : "false",
            values: ["true", "false"],
          },
          {
            id: "branch-summary-reserve",
            label: "reserve tokens",
            description: "tokens reserved for the summary prompt and its response",
            currentValue: String(snapshots.branchSummary.reserveTokens),
            values: ["8192", "16384", "32768"],
          },
        ],
        (id, value) => {
          switch (id) {
            case "branch-summary-skip-prompt":
              snapshots.branchSummary = {
                ...snapshots.branchSummary,
                skipPrompt: value === "true",
              };
              break;
            case "branch-summary-reserve":
              snapshots.branchSummary = {
                ...snapshots.branchSummary,
                reserveTokens: parseInt(value, 10),
              };
              break;
          }
          callbacks.onBranchSummaryChange({ ...snapshots.branchSummary });
        },
        () => done(),
      ),
  };
}

export function retrySettingRow(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem {
  return {
    id: "retry",
    label: "retry",
    description: "automatic retry with backoff for transient provider errors",
    searchTerms: "retry backoff timeout retries rate limit",
    currentValue: snapshots.retry.enabled ? "on" : "off",
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      new SettingsGroupSubmenu(
        "retry",
        "automatic retry with backoff for transient provider errors",
        [
          {
            id: "retry-enabled",
            label: "enabled",
            description: "retry failed model requests automatically",
            currentValue: snapshots.retry.enabled ? "true" : "false",
            values: ["true", "false"],
          },
          {
            id: "retry-max-retries",
            label: "max retries",
            description: "attempts before giving up on a request",
            currentValue: String(snapshots.retry.maxRetries),
            values: ["0", "1", "3", "5", "10"],
          },
          {
            id: "retry-base-delay",
            label: "base delay",
            description: "initial wait before the first retry; each retry waits twice as long",
            currentValue: String(snapshots.retry.baseDelayMs),
            values: ["500", "1000", "2000", "5000", "10000"],
          },
          {
            id: "retry-provider-timeout",
            label: "provider timeout",
            description:
              "per-request timeout for provider api calls; default uses the provider's own",
            currentValue:
              snapshots.retry.providerTimeoutMs === undefined
                ? "default"
                : String(snapshots.retry.providerTimeoutMs),
            values: ["default", "30000", "60000", "120000", "300000"],
          },
          {
            id: "retry-provider-retries",
            label: "provider retries",
            description: "retry attempts handled inside the provider sdk",
            currentValue:
              snapshots.retry.providerMaxRetries === undefined
                ? "default"
                : String(snapshots.retry.providerMaxRetries),
            values: ["default", "0", "1", "3", "5"],
          },
          {
            id: "retry-provider-max-delay",
            label: "max delay",
            description:
              "cap on delays the provider asks for (quota retry-after); 0 waits as long as needed",
            currentValue: String(snapshots.retry.providerMaxRetryDelayMs),
            values: ["0", "30000", "60000", "300000", "3600000"],
          },
        ],
        (id, value) => {
          switch (id) {
            case "retry-enabled":
              snapshots.retry = { ...snapshots.retry, enabled: value === "true" };
              break;
            case "retry-max-retries":
              snapshots.retry = { ...snapshots.retry, maxRetries: parseInt(value, 10) };
              break;
            case "retry-base-delay":
              snapshots.retry = { ...snapshots.retry, baseDelayMs: parseInt(value, 10) };
              break;
            case "retry-provider-timeout":
              if (value === "default") {
                delete snapshots.retry.providerTimeoutMs;
              } else {
                snapshots.retry = {
                  ...snapshots.retry,
                  providerTimeoutMs: parseInt(value, 10),
                };
              }
              break;
            case "retry-provider-retries":
              if (value === "default") {
                delete snapshots.retry.providerMaxRetries;
              } else {
                snapshots.retry = { ...snapshots.retry, providerMaxRetries: parseInt(value, 10) };
              }
              break;
            case "retry-provider-max-delay":
              snapshots.retry = {
                ...snapshots.retry,
                providerMaxRetryDelayMs: parseInt(value, 10),
              };
              break;
          }
          callbacks.onRetryChange({ ...snapshots.retry });
        },
        () => done(),
      ),
  };
}

export function shellSettingRow(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem {
  return {
    id: "shell",
    label: "shell",
    description: "shell used to run commands and npm operations",
    searchTerms: "shell path cygwin alias prefix npm command",
    currentValue: "configure",
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      new SettingsGroupSubmenu(
        "shell",
        "shell used to run commands and npm operations",
        [
          {
            id: "shell-path",
            label: "shell path",
            description:
              "path to the shell binary (e.g. cygwin bash on windows); empty uses the system default",
            currentValue: snapshots.shell.shellPath ?? "unset",
            submenu: (currentValue, doneWithValue) =>
              new TextSettingSubmenu(
                "shell path",
                "path to the shell binary; empty uses the system default",
                currentValue === "unset" ? "" : currentValue,
                (value) => doneWithValue(value === "" ? "unset" : value),
                () => doneWithValue(),
              ),
          },
          {
            id: "shell-command-prefix",
            label: "command prefix",
            description:
              "text prepended to every command (e.g. 'shopt -s expand_aliases' for aliases)",
            currentValue: snapshots.shell.shellCommandPrefix ?? "unset",
            submenu: (currentValue, doneWithValue) =>
              new TextSettingSubmenu(
                "command prefix",
                "text prepended to every command; empty clears it",
                currentValue === "unset" ? "" : currentValue,
                (value) => doneWithValue(value === "" ? "unset" : value),
                () => doneWithValue(),
              ),
          },
          {
            id: "npm-command",
            label: "npm command",
            description:
              "argv used to run npm (e.g. 'mise exec node@20 -- npm'); spaces separate arguments",
            currentValue: snapshots.shell.npmCommand ?? "unset",
            submenu: (currentValue, doneWithValue) =>
              new TextSettingSubmenu(
                "npm command",
                "argv used to run npm; spaces separate arguments; empty clears it",
                currentValue === "unset" ? "" : currentValue,
                (value) => doneWithValue(value === "" ? "unset" : value),
                () => doneWithValue(),
              ),
          },
        ],
        (id, value) => {
          switch (id) {
            case "shell-path":
              if (value === "unset") {
                delete snapshots.shell.shellPath;
              } else {
                snapshots.shell = { ...snapshots.shell, shellPath: value };
              }
              break;
            case "shell-command-prefix":
              if (value === "unset") {
                delete snapshots.shell.shellCommandPrefix;
              } else {
                snapshots.shell = { ...snapshots.shell, shellCommandPrefix: value };
              }
              break;
            case "npm-command":
              if (value === "unset") {
                delete snapshots.shell.npmCommand;
              } else {
                snapshots.shell = {
                  ...snapshots.shell,
                  npmCommand: value.split(/\s+/u).filter(Boolean).join(" "),
                };
              }
              break;
          }
          callbacks.onShellChange({ ...snapshots.shell });
        },
        () => done(),
      ),
  };
}

export function thinkingBudgetsSettingRow(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem {
  return {
    id: "thinking-budgets",
    label: "thinking budgets",
    description: "custom token budgets per reasoning level; unset levels use provider defaults",
    searchTerms: "thinking reasoning budget tokens",
    currentValue: "configure",
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      new SettingsGroupSubmenu(
        "thinking budgets",
        "custom token budgets per reasoning level; unset levels use provider defaults",
        [
          {
            id: "budget-minimal",
            label: "minimal",
            description: "token budget for minimal reasoning",
            currentValue:
              snapshots.budgets.minimal === undefined ? "unset" : String(snapshots.budgets.minimal),
            values: ["unset", "512", "1024", "2048"],
          },
          {
            id: "budget-low",
            label: "low",
            description: "token budget for low reasoning",
            currentValue:
              snapshots.budgets.low === undefined ? "unset" : String(snapshots.budgets.low),
            values: ["unset", "1024", "2048", "4096"],
          },
          {
            id: "budget-medium",
            label: "medium",
            description: "token budget for medium reasoning",
            currentValue:
              snapshots.budgets.medium === undefined ? "unset" : String(snapshots.budgets.medium),
            values: ["unset", "4096", "8192", "16384"],
          },
          {
            id: "budget-high",
            label: "high",
            description: "token budget for high reasoning",
            currentValue:
              snapshots.budgets.high === undefined ? "unset" : String(snapshots.budgets.high),
            values: ["unset", "8192", "16384", "32768"],
          },
        ],
        (id, value) => {
          switch (id) {
            case "budget-minimal":
              if (value === "unset") {
                delete snapshots.budgets.minimal;
              } else {
                snapshots.budgets = { ...snapshots.budgets, minimal: parseInt(value, 10) };
              }
              break;
            case "budget-low":
              if (value === "unset") {
                delete snapshots.budgets.low;
              } else {
                snapshots.budgets = { ...snapshots.budgets, low: parseInt(value, 10) };
              }
              break;
            case "budget-medium":
              if (value === "unset") {
                delete snapshots.budgets.medium;
              } else {
                snapshots.budgets = { ...snapshots.budgets, medium: parseInt(value, 10) };
              }
              break;
            case "budget-high":
              if (value === "unset") {
                delete snapshots.budgets.high;
              } else {
                snapshots.budgets = { ...snapshots.budgets, high: parseInt(value, 10) };
              }
              break;
          }
          callbacks.onThinkingBudgetsChange({ ...snapshots.budgets });
        },
        () => done(),
      ),
  };
}
