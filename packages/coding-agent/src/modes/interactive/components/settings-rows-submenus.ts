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
import { SelectSubmenu, TextSettingSubmenu, ThemeSubmenu } from "./settings-submenus.ts";
import { StatuslineOrderSubmenu, statuslineOrderSummary } from "./statusline-order.ts";
import {
  DEFAULT_COMPOSER_PLACEHOLDER,
  normalizeComposerPlaceholder,
} from "../../../core/composer-placeholder.ts";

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
 * Mutable snapshots shared by related rows. Text editors commit through these
 * so reopening a row shows the values chosen this session.
 */
export interface SettingsRowSnapshots {
  warnings: WarningSettings;
  retry: RetryConfig;
  shell: ShellConfig;
  budgets: ThinkingBudgetsSettings;
  branchSummary: { reserveTokens: number; skipPrompt: boolean };
  compactionTokens: { reserveTokens: number; keepRecentTokens: number };
}

export function composerHistorySettingRow(config: SettingsConfig): SettingItem {
  return {
    id: "composer-history-limit",
    label: "prompt history limit",
    description:
      "prompts kept in memory for up/down recall; 0 disables recall but does not change saved sessions (0-500)",
    searchTerms: "composer prompt history recall up down memory limit disable",
    currentValue: String(config.composerHistoryLimit),
    values: ["0", "25", "50", "100", "250", "500"],
  };
}

export function compactionSettingRows(
  config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem[] {
  return [
    {
      id: "autocompact",
      label: "auto-compact",
      description: "automatically compact context when it grows too large",
      searchTerms: "compaction reserve keep tokens context",
      currentValue: config.autoCompact ? "true" : "false",
      values: ["true", "false"],
      onChange: (value) => callbacks.onAutoCompactChange(value === "true"),
    },
    {
      id: "compaction-reserve",
      label: "compaction reserve",
      description: "tokens kept free for the compacted summary and the next response",
      currentValue: String(snapshots.compactionTokens.reserveTokens),
      values: ["8192", "16384", "32768", "65536"],
      onChange: (value) => {
        snapshots.compactionTokens = {
          ...snapshots.compactionTokens,
          reserveTokens: parseInt(value, 10),
        };
        callbacks.onCompactionTokensChange({ ...snapshots.compactionTokens });
      },
    },
    {
      id: "compaction-keep-recent",
      label: "keep recent tokens",
      description: "tokens of recent messages kept verbatim when context is compacted",
      currentValue: String(snapshots.compactionTokens.keepRecentTokens),
      values: ["8192", "20000", "32768", "65536"],
      onChange: (value) => {
        snapshots.compactionTokens = {
          ...snapshots.compactionTokens,
          keepRecentTokens: parseInt(value, 10),
        };
        callbacks.onCompactionTokensChange({ ...snapshots.compactionTokens });
      },
    },
  ];
}

export function warningsSettingRows(
  config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem[] {
  return [
    {
      id: "warning-anthropic-extra-usage",
      label: "subscription usage warning",
      description: "warn when Anthropic subscription auth may use paid extra usage",
      currentValue: (config.warnings.anthropicExtraUsage ?? true) ? "true" : "false",
      values: ["true", "false"],
      onChange: (value) => {
        snapshots.warnings = {
          ...snapshots.warnings,
          anthropicExtraUsage: value === "true",
        };
        callbacks.onWarningsChange({ ...snapshots.warnings });
      },
    },
  ];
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
    pairedTheme ? pairedTheme.darkTheme : config.currentTheme,
  );
  return {
    id: "theme",
    label: "appearance",
    description: "palette used across the shared canvas",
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
    label: "statusline",
    description: "choose a compact, balanced, or full HUD, then toggle details",
    searchTerms:
      "hud footer statusline segments layout compact balanced full model context cost git session",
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

export function composerPlaceholderSettingRow(config: SettingsConfig): SettingItem {
  const currentValue =
    config.composerPlaceholder === DEFAULT_COMPOSER_PLACEHOLDER
      ? "default"
      : config.composerPlaceholder;
  return {
    id: "composer-placeholder",
    label: "composer placeholder",
    description: "hint shown only while the message composer is empty; it is never sent",
    searchTerms: "editor input message prompt starter empty hint",
    currentValue,
    submenu: (value: string, done: (selectedValue?: string) => void) =>
      new TextSettingSubmenu(
        "composer placeholder",
        "single-line hint for an empty message; empty restores the built-in text",
        value === "default" ? "" : value,
        (next) => done(normalizeComposerPlaceholder(next) ?? "default"),
        () => done(),
      ),
  };
}

export function branchSummarySettingRows(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem[] {
  return [
    {
      id: "branch-summary-skip-prompt",
      label: "branch summary prompt",
      description: "skip the summarize branch prompt and skip summarizing",
      searchTerms: "branch summary summarize git",
      currentValue: snapshots.branchSummary.skipPrompt ? "true" : "false",
      values: ["true", "false"],
      onChange: (value) => {
        snapshots.branchSummary = {
          ...snapshots.branchSummary,
          skipPrompt: value === "true",
        };
        callbacks.onBranchSummaryChange({ ...snapshots.branchSummary });
      },
    },
    {
      id: "branch-summary-reserve",
      label: "branch summary reserve",
      description: "tokens reserved for the summary prompt and its response",
      currentValue: String(snapshots.branchSummary.reserveTokens),
      values: ["8192", "16384", "32768"],
      onChange: (value) => {
        snapshots.branchSummary = {
          ...snapshots.branchSummary,
          reserveTokens: parseInt(value, 10),
        };
        callbacks.onBranchSummaryChange({ ...snapshots.branchSummary });
      },
    },
  ];
}

export function retrySettingRows(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem[] {
  const commit = (update: (current: RetryConfig) => RetryConfig): void => {
    snapshots.retry = update(snapshots.retry);
    callbacks.onRetryChange({ ...snapshots.retry });
  };
  return [
    {
      id: "retry-enabled",
      label: "retry failed requests",
      description: "retry transient provider errors automatically",
      searchTerms: "retry backoff timeout retries rate limit",
      currentValue: snapshots.retry.enabled ? "true" : "false",
      values: ["true", "false"],
      onChange: (value) => commit((current) => ({ ...current, enabled: value === "true" })),
    },
    {
      id: "retry-max-retries",
      label: "max retries",
      description: "attempts before giving up on a request",
      currentValue: String(snapshots.retry.maxRetries),
      values: ["0", "1", "3", "5", "10"],
      onChange: (value) => commit((current) => ({ ...current, maxRetries: parseInt(value, 10) })),
    },
    {
      id: "retry-base-delay",
      label: "retry base delay",
      description: "initial wait before the first retry; each retry waits twice as long",
      currentValue: String(snapshots.retry.baseDelayMs),
      values: ["500", "1000", "2000", "5000", "10000"],
      onChange: (value) => commit((current) => ({ ...current, baseDelayMs: parseInt(value, 10) })),
    },
    {
      id: "retry-failover-models",
      label: "failover models",
      description: "ordered exact provider/model refs; empty disables user-configured failover",
      currentValue:
        snapshots.retry.failoverModels === undefined || snapshots.retry.failoverModels.length === 0
          ? "off"
          : snapshots.retry.failoverModels.join(", "),
      submenu: (currentValue, doneWithValue) =>
        new TextSettingSubmenu(
          "failover models",
          "comma-separated exact provider/model refs; empty disables failover",
          currentValue === "off" ? "" : currentValue,
          (value) => doneWithValue(value.trim() === "" ? "off" : value.trim()),
          () => doneWithValue(),
        ),
      onChange: (value) =>
        commit((current) => ({
          ...current,
          failoverModels:
            value === "off"
              ? []
              : [
                  ...new Set(
                    value
                      .split(",")
                      .map((reference) => reference.trim())
                      .filter((reference) => reference.length > 0),
                  ),
                ],
        })),
    },
    {
      id: "retry-provider-timeout",
      label: "provider timeout",
      description: "per-request timeout for provider APIs; default uses the provider's own",
      currentValue:
        snapshots.retry.providerTimeoutMs === undefined
          ? "default"
          : String(snapshots.retry.providerTimeoutMs),
      values: ["default", "30000", "60000", "120000", "300000"],
      onChange: (value) =>
        commit((current) => {
          if (value === "default") {
            const next = { ...current };
            delete next.providerTimeoutMs;
            return next;
          }
          return { ...current, providerTimeoutMs: parseInt(value, 10) };
        }),
    },
    {
      id: "retry-provider-retries",
      label: "provider retries",
      description: "retry attempts handled inside the provider SDK",
      currentValue:
        snapshots.retry.providerMaxRetries === undefined
          ? "default"
          : String(snapshots.retry.providerMaxRetries),
      values: ["default", "0", "1", "3", "5"],
      onChange: (value) =>
        commit((current) => {
          if (value === "default") {
            const next = { ...current };
            delete next.providerMaxRetries;
            return next;
          }
          return { ...current, providerMaxRetries: parseInt(value, 10) };
        }),
    },
    {
      id: "retry-provider-max-delay",
      label: "provider max delay",
      description: "cap quota retry-after delays; 0 waits as long as needed",
      currentValue: String(snapshots.retry.providerMaxRetryDelayMs),
      values: ["0", "30000", "60000", "300000", "3600000"],
      onChange: (value) =>
        commit((current) => ({
          ...current,
          providerMaxRetryDelayMs: parseInt(value, 10),
        })),
    },
  ];
}

export function shellSettingRows(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem[] {
  const commit = (update: (current: ShellConfig) => ShellConfig): void => {
    snapshots.shell = update(snapshots.shell);
    callbacks.onShellChange({ ...snapshots.shell });
  };
  return [
    {
      id: "shell-path",
      label: "shell path",
      description:
        "path to the shell binary (for example Cygwin bash on Windows); empty uses the system default",
      searchTerms: "shell path cygwin bash",
      currentValue: snapshots.shell.shellPath ?? "unset",
      submenu: (currentValue, doneWithValue) =>
        new TextSettingSubmenu(
          "shell path",
          "path to the shell binary; empty uses the system default",
          currentValue === "unset" ? "" : currentValue,
          (value) => doneWithValue(value === "" ? "unset" : value),
          () => doneWithValue(),
        ),
      onChange: (value) =>
        commit((current) => {
          const next = { ...current };
          if (value === "unset") delete next.shellPath;
          else next.shellPath = value;
          return next;
        }),
    },
    {
      id: "shell-command-prefix",
      label: "command prefix",
      description:
        "text prepended to every command (for example shopt -s expand_aliases for aliases)",
      searchTerms: "shell alias prefix command",
      currentValue: snapshots.shell.shellCommandPrefix ?? "unset",
      submenu: (currentValue, doneWithValue) =>
        new TextSettingSubmenu(
          "command prefix",
          "text prepended to every command; empty clears it",
          currentValue === "unset" ? "" : currentValue,
          (value) => doneWithValue(value === "" ? "unset" : value),
          () => doneWithValue(),
        ),
      onChange: (value) =>
        commit((current) => {
          const next = { ...current };
          if (value === "unset") delete next.shellCommandPrefix;
          else next.shellCommandPrefix = value;
          return next;
        }),
    },
    {
      id: "npm-command",
      label: "npm command",
      description:
        "argv used for npm operations (for example mise exec node@20 -- npm); spaces separate arguments",
      searchTerms: "npm package manager mise command",
      currentValue: snapshots.shell.npmCommand ?? "unset",
      submenu: (currentValue, doneWithValue) =>
        new TextSettingSubmenu(
          "npm command",
          "argv used to run npm; spaces separate arguments; empty clears it",
          currentValue === "unset" ? "" : currentValue,
          (value) => doneWithValue(value === "" ? "unset" : value),
          () => doneWithValue(),
        ),
      onChange: (value) =>
        commit((current) => {
          const next = { ...current };
          if (value === "unset") delete next.npmCommand;
          else next.npmCommand = value.split(/\s+/u).filter(Boolean).join(" ");
          return next;
        }),
    },
  ];
}

export function thinkingBudgetsSettingRows(
  _config: SettingsConfig,
  callbacks: SettingsCallbacks,
  snapshots: SettingsRowSnapshots,
): SettingItem[] {
  const row = (
    id: "budget-minimal" | "budget-low" | "budget-medium" | "budget-high",
    label: string,
    description: string,
    values: string[],
    read: () => number | undefined,
    write: (value: number | undefined) => void,
  ): SettingItem => ({
    id,
    label,
    description,
    searchTerms: "thinking reasoning budget tokens",
    currentValue: read() === undefined ? "unset" : String(read()),
    values,
    onChange: (value) => {
      write(value === "unset" ? undefined : parseInt(value, 10));
      callbacks.onThinkingBudgetsChange({ ...snapshots.budgets });
    },
  });
  return [
    row(
      "budget-minimal",
      "minimal budget",
      "token budget for minimal reasoning",
      ["unset", "512", "1024", "2048"],
      () => snapshots.budgets.minimal,
      (value) => {
        if (value === undefined) delete snapshots.budgets.minimal;
        else snapshots.budgets = { ...snapshots.budgets, minimal: value };
      },
    ),
    row(
      "budget-low",
      "low budget",
      "token budget for low reasoning",
      ["unset", "1024", "2048", "4096"],
      () => snapshots.budgets.low,
      (value) => {
        if (value === undefined) delete snapshots.budgets.low;
        else snapshots.budgets = { ...snapshots.budgets, low: value };
      },
    ),
    row(
      "budget-medium",
      "medium budget",
      "token budget for medium reasoning",
      ["unset", "4096", "8192", "16384"],
      () => snapshots.budgets.medium,
      (value) => {
        if (value === undefined) delete snapshots.budgets.medium;
        else snapshots.budgets = { ...snapshots.budgets, medium: value };
      },
    ),
    row(
      "budget-high",
      "high budget",
      "token budget for high reasoning",
      ["unset", "8192", "16384", "32768"],
      () => snapshots.budgets.high,
      (value) => {
        if (value === undefined) delete snapshots.budgets.high;
        else snapshots.budgets = { ...snapshots.budgets, high: value };
      },
    ),
  ];
}
