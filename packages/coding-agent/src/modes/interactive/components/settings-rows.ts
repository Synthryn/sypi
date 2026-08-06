import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import { getCapabilities, type SettingItem } from "@synthryn/sypi-tui";
import {
  type SettingsContribution,
  validateSettingsContributions,
} from "../../../core/tui/settings-contributions.ts";
import {
  formatHttpIdleTimeoutMs,
  HTTP_IDLE_TIMEOUT_CHOICES,
} from "../../../core/http-dispatcher.ts";
import type { DefaultProjectTrust } from "../../../core/settings-manager.ts";
import { parseAutoThemeSetting, themeIdentityName } from "../theme/theme.ts";
import { SettingsModelsComponent } from "./settings-models.ts";
import { SettingsUsageComponent } from "./settings-usage.ts";
import { keyDisplayText } from "./keybinding-hints.ts";
import { StatuslineOrderSubmenu, statuslineOrderSummary } from "./statusline-order.ts";
import { orderSettingsWithCategories } from "./settings-catalog.ts";
import type { SettingsCategory } from "./settings-catalog.ts";
import type { SettingsCallbacks, SettingsConfig } from "./settings-config.ts";
import { SelectSubmenu, ThemeSubmenu, WarningSettingsSubmenu } from "./settings-submenus.ts";
import { permissionSettingRows } from "./settings-permission-rows.ts";
import { extensionSettingRows } from "./settings-extension-rows.ts";

const THINKING_DESCRIPTIONS: Record<ThinkingLevel, string> = {
  off: "no reasoning",
  minimal: "very brief reasoning (~1k tokens)",
  low: "light reasoning (~2k tokens)",
  medium: "moderate reasoning (~8k tokens)",
  high: "deep reasoning (~16k tokens)",
  xhigh: "extra-high reasoning (~32k tokens)",
  max: "maximum reasoning",
};

export const DEFAULT_PROJECT_TRUST_LABELS: Record<DefaultProjectTrust, string> = {
  ask: "ask",
  always: "always trust",
  never: "never trust",
};

export const DEFAULT_PROJECT_TRUST_BY_LABEL = new Map(
  Object.entries(DEFAULT_PROJECT_TRUST_LABELS).map(([value, label]) => [
    label,
    value as DefaultProjectTrust,
  ]),
);

export interface SettingsRowCatalog {
  /** Host-registered rows, keyed by id, so a row open reaches its owner. */
  readonly contributions: ReadonlyMap<string, SettingsContribution>;
  /**
   * Every row for the pane, in category order. Permission and extension rows
   * are re-derived on each call so new rulesets, rule counts, and package
   * counts refresh while the pane is open; `onChanged` asks for that rebuild.
   */
  build(onChanged: () => void): SettingItem[];
}

/**
 * The whole /settings row vocabulary. Row ids are matched by
 * `applySettingChange`, so the two stay in step.
 */
export function buildSettingsRowCatalog(
  config: SettingsConfig,
  callbacks: SettingsCallbacks,
): SettingsRowCatalog {
  const supportsImages = getCapabilities().images;
  const followUpKey = keyDisplayText("app.message.followUp");
  let currentWarnings = { ...config.warnings };
  const pairedTheme = parseAutoThemeSetting(config.currentTheme);
  const models = config.models;
  const usage = config.usage;
  const statusline = config.statusline;
  const presentation = config.presentation;
  const currentThemeIdentity = themeIdentityName(
    pairedTheme
      ? config.terminalTheme === "light"
        ? pairedTheme.lightTheme
        : pairedTheme.darkTheme
      : config.currentTheme,
  );

  const items: SettingItem[] = [
    ...(usage === undefined
      ? []
      : [
          {
            id: "usage",
            label: "usage",
            description:
              "subscription windows and provider limits from the package-owned usage ledger",
            currentValue: "open",
            submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
              new SettingsUsageComponent({ source: usage, close: () => done() }),
          },
        ]),
    ...(models === undefined
      ? []
      : [
          {
            id: "models",
            label: "models",
            description: "current model, provider readiness, and runtime-managed fallbacks",
            currentValue:
              models.active === undefined
                ? "unset"
                : `${models.active.provider}/${models.active.id}`,
            submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
              new SettingsModelsComponent({ ...models, close: () => done() }),
          },
        ]),
    ...(config.profiles === undefined
      ? [
          {
            id: "profiles",
            label: "profiles",
            description:
              "switchable context policy; global appearance and interaction stay in settings",
            currentValue: "open",
            values: ["open"],
          },
        ]
      : []),
    {
      id: "autocompact",
      label: "auto-compact",
      description: "automatically compact context when it gets too large",
      currentValue: config.autoCompact ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "steering-mode",
      label: "steering mode",
      description:
        "enter while streaming queues steering messages. 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once.",
      currentValue: config.steeringMode,
      values: ["one-at-a-time", "all"],
    },
    {
      id: "follow-up-mode",
      label: "follow-up mode",
      description: `${followUpKey} queues follow-up messages until agent stops. 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once.`,
      currentValue: config.followUpMode,
      values: ["one-at-a-time", "all"],
    },
    {
      id: "transport",
      label: "transport",
      description: "preferred transport for providers that support multiple transports",
      currentValue: config.transport,
      values: ["sse", "websocket", "websocket-cached", "auto"],
    },
    {
      id: "http-idle-timeout",
      label: "HTTP idle timeout",
      description:
        "maximum idle gap while waiting for HTTP headers or body chunks. Disable for local models that pause longer than five minutes.",
      currentValue: formatHttpIdleTimeoutMs(config.httpIdleTimeoutMs),
      values: HTTP_IDLE_TIMEOUT_CHOICES.map((choice) => choice.label),
    },
    {
      id: "hide-thinking",
      label: "hide thinking",
      description: "hide thinking blocks in assistant responses",
      currentValue: config.hideThinkingBlock ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "cache-miss-notices",
      label: "cache miss notices",
      description: "show transcript notices for significant prompt-cache misses",
      currentValue: config.showCacheMissNotices ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "collapse-changelog",
      label: "collapse changelog",
      description: "show condensed changelog after updates",
      currentValue: config.collapseChangelog ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "quiet-startup",
      label: "quiet startup",
      description: "disable verbose printing at startup",
      currentValue: config.quietStartup ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "reset-onboarding",
      label: "reset onboarding",
      description: "clear first-run state so setup runs again on the next launch",
      currentValue: "open",
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new SelectSubmenu(
          "reset onboarding",
          "first-run setup will run again on the next launch",
          [
            { value: "reset", label: "reset", description: "clear the first-run state" },
            { value: "keep", label: "keep", description: "leave the current state alone" },
          ],
          "keep",
          (value) => {
            if (value === "reset") callbacks.onResetOnboarding();
            done();
          },
          () => done(),
        ),
    },
    {
      id: "install-telemetry",
      label: "provider attribution",
      description:
        "add attribution headers identifying this agent to OpenRouter, Cloudflare, and NVIDIA NIM",
      currentValue: config.enableInstallTelemetry ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "default-project-trust",
      label: "default project trust",
      description:
        "fallback behavior when no extension or saved trust decision decides project trust",
      currentValue: DEFAULT_PROJECT_TRUST_LABELS[config.defaultProjectTrust],
      values: Object.values(DEFAULT_PROJECT_TRUST_LABELS),
    },
    {
      id: "tree-filter-mode",
      label: "tree filter mode",
      description: "default filter when opening /tree",
      currentValue: config.treeFilterMode,
      values: ["default", "no-tools", "user-only", "labeled-only", "all"],
    },
    {
      id: "warnings",
      label: "warnings",
      description: "enable or disable individual warnings",
      currentValue: "configure",
      submenu: (_currentValue, done) =>
        new WarningSettingsSubmenu(
          currentWarnings,
          (warnings) => {
            currentWarnings = warnings;
            callbacks.onWarningsChange(warnings);
          },
          () => done(),
        ),
    },
    {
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
    },
    {
      id: "theme",
      label: "appearance",
      description: "theme identity and whole-interface system, dark, or light mode",
      currentValue: currentThemeIdentity,
      submenu: (currentValue, done) =>
        new ThemeSubmenu(
          currentValue,
          config.appearance,
          config.terminalTheme,
          config.availableThemes,
          callbacks,
          done,
        ),
    },
    ...(statusline === undefined
      ? []
      : [
          {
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
          },
        ]),
    ...(presentation === undefined
      ? []
      : [
          {
            id: "presentation",
            label: "terminal presentation",
            description: "glyphs, color depth, motion, contrast, and color-vision cues",
            currentValue: presentation.currentValue,
            submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
              presentation.open(() => done()),
          },
        ]),
  ];

  // Only show image toggle if terminal supports it
  if (supportsImages) {
    // Insert after autocompact
    items.splice(1, 0, {
      id: "show-images",
      label: "show images",
      description: "render images inline in terminal",
      currentValue: config.showImages ? "true" : "false",
      values: ["true", "false"],
    });
    items.splice(2, 0, {
      id: "image-width-cells",
      label: "image width",
      description: "preferred inline image width in terminal cells",
      currentValue: String(config.imageWidthCells),
      values: ["60", "80", "120"],
    });
  }

  // Image auto-resize toggle (always available, affects both attached and read images)
  items.splice(supportsImages ? 3 : 1, 0, {
    id: "auto-resize-images",
    label: "auto-resize images",
    description: "resize large images to 2000x2000 max for better model compatibility",
    currentValue: config.autoResizeImages ? "true" : "false",
    values: ["true", "false"],
  });

  // Block images toggle (always available, insert after auto-resize-images)
  const autoResizeIndex = items.findIndex((item) => item.id === "auto-resize-images");
  items.splice(autoResizeIndex + 1, 0, {
    id: "block-images",
    label: "block images",
    description: "prevent images from being sent to LLM providers",
    currentValue: config.blockImages ? "true" : "false",
    values: ["true", "false"],
  });

  // Skill commands toggle (insert after block-images)
  const blockImagesIndex = items.findIndex((item) => item.id === "block-images");
  items.splice(blockImagesIndex + 1, 0, {
    id: "skill-commands",
    label: "skill commands",
    description: "register skills as /skill:name commands",
    currentValue: config.enableSkillCommands ? "true" : "false",
    values: ["true", "false"],
  });

  // Hardware cursor toggle (insert after skill-commands)
  const skillCommandsIndex = items.findIndex((item) => item.id === "skill-commands");
  items.splice(skillCommandsIndex + 1, 0, {
    id: "show-hardware-cursor",
    label: "show hardware cursor",
    description: "show the terminal cursor while still positioning it for IME support",
    currentValue: config.showHardwareCursor ? "true" : "false",
    values: ["true", "false"],
  });

  // Editor padding toggle (insert after show-hardware-cursor)
  const hardwareCursorIndex = items.findIndex((item) => item.id === "show-hardware-cursor");
  items.splice(hardwareCursorIndex + 1, 0, {
    id: "editor-padding",
    label: "editor padding",
    description: "horizontal padding for input editor (0-3)",
    currentValue: String(config.editorPaddingX),
    values: ["0", "1", "2", "3"],
  });

  // Output padding toggle (insert after editor-padding)
  const editorPaddingIndex = items.findIndex((item) => item.id === "editor-padding");
  items.splice(editorPaddingIndex + 1, 0, {
    id: "output-padding",
    label: "output padding",
    description: "horizontal padding for user messages, assistant messages, and thinking",
    currentValue: String(config.outputPad),
    values: ["0", "1"],
  });

  // Autocomplete max visible toggle (insert after output-padding)
  const outputPaddingIndex = items.findIndex((item) => item.id === "output-padding");
  items.splice(outputPaddingIndex + 1, 0, {
    id: "autocomplete-max-visible",
    label: "autocomplete max items",
    description: "max visible items in autocomplete dropdown (3-20)",
    currentValue: String(config.autocompleteMaxVisible),
    values: ["3", "5", "7", "10", "15", "20"],
  });

  // Clear on shrink toggle (insert after autocomplete-max-visible)
  const autocompleteIndex = items.findIndex((item) => item.id === "autocomplete-max-visible");
  items.splice(autocompleteIndex + 1, 0, {
    id: "clear-on-shrink",
    label: "clear on shrink",
    description: "clear empty rows when content shrinks (may cause flicker)",
    currentValue: config.clearOnShrink ? "true" : "false",
    values: ["true", "false"],
  });

  // Terminal progress toggle (insert after clear-on-shrink)
  const clearOnShrinkIndex = items.findIndex((item) => item.id === "clear-on-shrink");
  items.splice(clearOnShrinkIndex + 1, 0, {
    id: "terminal-progress",
    label: "terminal progress",
    description: "show OSC 9;4 progress indicators in the terminal tab bar",
    currentValue: config.showTerminalProgress ? "true" : "false",
    values: ["true", "false"],
  });

  const contributions = validateSettingsContributions(
    config.contributions ?? [],
    new Set(items.map((item) => item.id)),
  );
  const contributionCategories = new Map<string, SettingsCategory>(
    [...contributions.values()].map((contribution) => [contribution.id, contribution.category]),
  );
  for (const contribution of contributions.values()) {
    items.push({
      id: contribution.id,
      label: contribution.label,
      description: contribution.description,
      currentValue: contribution.currentValue,
      values: [contribution.currentValue],
    });
  }

  return {
    contributions,
    build: (onChanged) => {
      const rows = [...items];
      const permissions = config.permissions;
      if (permissions !== undefined) {
        const permissionRows = permissionSettingRows(permissions, onChanged);
        for (const row of permissionRows) contributionCategories.set(row.id, "permissions");
        rows.push(...permissionRows);
      }
      const extensions = config.extensions;
      if (extensions !== undefined) rows.push(...extensionSettingRows(extensions));
      return orderSettingsWithCategories(rows, contributionCategories);
    },
  };
}
