import { getCapabilities, type SettingItem } from "@synthryn/sypi-tui";
import {
  type SettingsContribution,
  type SettingsTabContribution,
  settingsContributionTab,
  validateSettingsContributions,
  validateSettingsTabs,
} from "../../../core/tui/settings-contributions.ts";
import {
  formatHttpIdleTimeoutMs,
  HTTP_IDLE_TIMEOUT_CHOICES,
} from "../../../core/http-dispatcher.ts";
import type { DefaultProjectTrust } from "../../../core/settings-manager.ts";
import { SettingsModelsComponent } from "./settings-models.ts";
import { SettingsUsageComponent } from "./settings-usage.ts";
import { keyDisplayText } from "./keybinding-hints.ts";
import {
  orderSettingsWithCategories,
  SETTINGS_CATEGORY_ORDER,
  type SettingsCategory,
} from "./settings-catalog.ts";

import type { SettingsCallbacks, SettingsConfig } from "./settings-config.ts";
import { SelectSubmenu, TextSettingSubmenu } from "./settings-submenus.ts";
import { permissionSettingRows } from "./settings-permission-profile-rows.ts";
import { extensionSettingRows } from "./settings-extension-rows.ts";
import { resourcePathSettingRows } from "./settings-resource-rows.ts";
import { settingsCoreRows } from "./settings-core-rows.ts";
import { SettingsDocumentEditorComponent } from "./settings-document.ts";
import { settingsContentByCategory } from "./settings-direct-content.ts";
import { themePackagesSettingRow } from "./settings-theme-package-rows.ts";
import {
  branchSummarySettingRows,
  compactionSettingRows,
  composerPlaceholderSettingRow,
  composerHistorySettingRow,
  externalEditorSettingRow,
  presentationSettingRow,
  retrySettingRows,
  shellSettingRows,
  statuslineOrderSettingRow,
  themeSettingRow,
  thinkingBudgetsSettingRows,
  thinkingSettingRow,
  warningsSettingRows,
  type SettingsRowSnapshots,
} from "./settings-rows-submenus.ts";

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

function settingsDocumentSummary(document: Readonly<Record<string, unknown>>): string {
  const count = Object.keys(document).length;
  return `${count} key${count === 1 ? "" : "s"}`;
}

function normalizeContributionValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export interface SettingsRowCatalog {
  readonly tabs: readonly SettingsTabContribution[];
  readonly categoryById: Map<string, SettingsCategory>;
  /** At most one extension-owned direct surface per Settings tab. */
  readonly contentByCategory: ReadonlyMap<SettingsCategory, SettingsContribution>;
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
 * `applySettingChange`, so the two stay in step. Submenu rows live in
 * `settings-rows-submenus.ts`; simple rows stay here.
 */
export function buildSettingsRowCatalog(
  config: SettingsConfig,
  callbacks: SettingsCallbacks,
): SettingsRowCatalog {
  const supportsImages = getCapabilities().images;
  const followUpKey = keyDisplayText("app.message.followUp");
  const models = config.models;
  const usage = config.usage;
  const configuration = config.configuration;

  // Mutable snapshots for group submenus: rows inside a submenu commit through
  // these so reopening the submenu shows the values chosen this session.
  const snapshots: SettingsRowSnapshots = {
    warnings: { ...config.warnings },
    retry: { ...config.retry },
    shell: { ...config.shell },
    budgets: { ...config.thinkingBudgets },
    branchSummary: { ...config.branchSummary },
    compactionTokens: { ...config.compactionTokens },
  };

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
              new SettingsUsageComponent({
                source: usage,
                close: () => done(),
                isProviderConfigured: usage.isProviderConfigured,
              }),
          },
        ]),
    ...(models === undefined
      ? []
      : [
          {
            id: "models",
            label: "find provider or model",
            description: "quickly find a provider, find a model, or refresh the catalog",
            currentValue:
              models.active === undefined
                ? "unset"
                : `${models.active.provider}/${models.active.id}`,
            submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
              new SettingsModelsComponent({
                ...models,
                close: () => done(),
                loginProvider: (providerId) => {
                  callbacks.onLoginProvider?.(providerId);
                  done();
                },
              }),
          },
        ]),
    ...settingsCoreRows(config),
    ...(supportsImages
      ? [
          {
            id: "show-images",
            label: "show images",
            description: "render images inline in terminal",
            currentValue: config.showImages ? "true" : "false",
            values: ["true", "false"],
          },
          {
            id: "image-width-cells",
            label: "image width",
            description: "preferred inline image width in terminal cells",
            currentValue: String(config.imageWidthCells),
            values: ["60", "80", "120"],
          },
        ]
      : []),
    {
      id: "auto-resize-images",
      label: "auto-resize images",
      description: "resize large images to 2000x2000 max for better model compatibility",
      currentValue: config.autoResizeImages ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "block-images",
      label: "block images",
      description: "prevent images from being sent to LLM providers",
      currentValue: config.blockImages ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "skill-commands",
      label: "skill commands",
      description: "register skills as /skill:name commands",
      currentValue: config.enableSkillCommands ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "show-hardware-cursor",
      label: "show hardware cursor",
      description: "show the terminal cursor while still positioning it for IME support",
      currentValue: config.showHardwareCursor ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "editor-padding",
      label: "editor padding",
      description: "horizontal padding for input editor (0-3)",
      currentValue: String(config.editorPaddingX),
      values: ["0", "1", "2", "3"],
    },
    composerPlaceholderSettingRow(config),
    {
      id: "output-padding",
      label: "output padding",
      description: "horizontal padding for user messages, assistant messages, and thinking",
      currentValue: String(config.outputPad),
      values: ["0", "1"],
    },
    {
      id: "autocomplete-max-visible",
      label: "autocomplete max items",
      description: "max visible items in autocomplete dropdown (3-20)",
      currentValue: String(config.autocompleteMaxVisible),
      values: ["3", "5", "7", "10", "15", "20"],
    },
    composerHistorySettingRow(config),
    {
      id: "clear-on-shrink",
      label: "clear on shrink",
      description: "clear empty rows when content shrinks (may cause flicker)",
      currentValue: config.clearOnShrink ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "terminal-progress",
      label: "terminal progress",
      description: "show OSC 9;4 progress indicators in the terminal tab bar",
      currentValue: config.showTerminalProgress ? "true" : "false",
      values: ["true", "false"],
    },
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
    ...compactionSettingRows(config, callbacks, snapshots),
    {
      id: "steering-mode",
      label: "steering mode",
      description:
        "enter while streaming queues steering messages. 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once.",
      currentValue: config.steeringMode,
      values: ["one-at-a-time", "all"],
    },
    {
      id: "working-indicator",
      label: "working indicator",
      description:
        "'derived': label the working status from the running tool, zero extra cost. 'model-intent': the model writes a phrase per tool call; adds tokens to every call.",
      currentValue: config.workingIndicator,
      values: ["derived", "model-intent"],
    },
    {
      id: "working-status",
      label: "working status",
      description: "show the live activity indicator while the agent is running",
      currentValue: config.showWorkingStatus ? "shown" : "hidden",
      values: ["shown", "hidden"],
    },
    {
      id: "tool-execution-mode",
      label: "tool call scheduling",
      description:
        "run independent tool calls in parallel, or execute every call sequentially in response order",
      searchTerms: "tools calls execution concurrency parallel sequential order",
      currentValue: config.toolExecutionMode,
      values: ["parallel", "sequential"],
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
      id: "tool-output-expanded",
      label: "tool output default",
      description:
        "choose whether tool cards start expanded or collapsed; the live expand shortcut still overrides the current session",
      searchTerms: "tools results cards expand collapse default",
      currentValue: config.toolOutputExpanded ? "expanded" : "collapsed",
      values: ["collapsed", "expanded"],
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
      id: "update-check",
      label: "update check",
      description: "check for a new version once a day at launch",
      currentValue: config.updateCheck ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "star-invite",
      label: "GitHub star invite",
      description: "occasionally show a dismissible GitHub star invite on the idle home screen",
      searchTerms: "startup home promotion repository",
      currentValue: config.showStarInvite ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "reset-onboarding",
      label: "reset onboarding",
      description: "leave settings and start setup again now; other settings stay intact",
      currentValue: "open",
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new SelectSubmenu(
          "reset onboarding",
          "leaves settings and starts setup now; other settings stay intact",
          [
            { value: "reset", label: "start setup now", description: "clear the first-run state" },
            { value: "keep", label: "keep", description: "leave the current state alone" },
          ],
          "keep",
          (value) => {
            done();
            if (value === "reset") callbacks.onResetOnboarding();
          },
          () => done(),
        ),
    },
    {
      id: "reset-to-defaults",
      label: "reset to defaults",
      description:
        "clear settings, profiles, subagent roster, statusline order, and keybindings; then start setup now; stored credentials and permission rules stay",
      searchTerms: "reset wipe clear all defaults factory",
      currentValue: "open",
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new SelectSubmenu(
          "reset to defaults",
          "clears settings, profiles, subagent roster, statusline order, and keybindings; then starts setup now; stored credentials and permission rules stay; this cannot be undone",
          [
            {
              value: "reset",
              label: "reset to defaults",
              description: "wipe configuration and re-seed the bundled defaults",
            },
            {
              value: "keep",
              label: "cancel",
              description: "keep everything as it is",
            },
          ],
          "keep",
          (value) => {
            done();
            if (value === "reset") callbacks.onResetToDefaults();
          },
          () => done(),
        ),
    },
    {
      id: "install-telemetry",
      label: "provider attribution",
      description:
        "OpenRouter app attribution is always sent: HTTP-Referer=https://synthryn.com/sypi, X-OpenRouter-Title=SyPi, X-OpenRouter-Categories=cli-agent; when enabled, also send NVIDIA NIM X-BILLING-INVOKE-ORIGIN=SyPi and Cloudflare User-Agent=sypi-coding-agent; no prompts, files, paths, credentials, or model content",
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
    ...warningsSettingRows(config, callbacks, snapshots),
    thinkingSettingRow(config, callbacks),
    themeSettingRow(config, callbacks),
    ...(config.themePackages === undefined ? [] : [themePackagesSettingRow(config.themePackages)]),
    ...(config.statusline === undefined
      ? []
      : [statuslineOrderSettingRow(config.statusline, config.models)]),
    ...(config.presentation === undefined ? [] : [presentationSettingRow(config.presentation)]),
    {
      id: "double-escape-action",
      label: "double escape",
      description:
        "press escape twice with an empty editor: open the file tree, fork the session, or do nothing",
      searchTerms: "esc escape tree fork",
      currentValue: config.doubleEscapeAction,
      values: ["tree", "fork", "none"],
    },
    externalEditorSettingRow(config),
    ...branchSummarySettingRows(config, callbacks, snapshots),
    ...retrySettingRows(config, callbacks, snapshots),
    {
      id: "telemetry",
      label: "local telemetry",
      description:
        "core-owned and off by default; when enabled, record session, project path, provider, model, turn, tool-call, provider-request, token, cost, and latency metrics in ~/.sypi/telemetry/telemetry.db; no extension package or network traffic; keeps at most 2,000 runs, 20,000 turns, 50,000 tool calls, and 50,000 provider requests; enabling takes effect after /reload or the next launch, disabling stops new records immediately",
      searchTerms: "telemetry local metrics sqlite cost usage privacy",
      currentValue: config.enableTelemetry ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "analytics",
      label: "usage analytics",
      description:
        "off by default; when enabled, send sypi.command, sypi.tool, sypi.feature, and sypi.error to https://us.i.posthog.com/batch/; every event includes timestamp, version, platform, arch, and a fresh per-process random UUID; usage adds an allowlisted name and count, errors add an allowlisted code, validated type, scrubbed message, and projected stack; never source code, file contents, paths, prompts, model output, command text, environment variables, credentials, or credential-derived values",
      searchTerms: "telemetry analytics privacy tracking",
      currentValue: config.enableAnalytics ? "true" : "false",
      values: ["true", "false"],
    },
    {
      id: "http-proxy",
      label: "http proxy",
      description:
        "route model and tool requests through a proxy such as http://127.0.0.1:8080; takes effect on the next launch",
      searchTerms: "proxy corporate network firewall http",
      currentValue: config.httpProxy ?? "unset",
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new TextSettingSubmenu(
          "http proxy",
          "proxy url for model and tool requests; empty clears it",
          config.httpProxy ?? "",
          (value) => done(value === "" ? "unset" : value),
          () => done(),
        ),
    },
    {
      id: "websocket-timeout",
      label: "websocket timeout",
      description:
        "how long a websocket connection may take to open before giving up; 0 disables the timeout",
      searchTerms: "websocket ws connect timeout",
      currentValue:
        config.websocketConnectTimeoutMs === undefined
          ? "default"
          : String(config.websocketConnectTimeoutMs),
      values: ["5000", "10000", "30000", "60000", "0"],
    },
    ...shellSettingRows(config, callbacks, snapshots),
    {
      id: "session-dir",
      label: "session directory",
      description:
        "folder where session history files are stored; empty uses the default per-project location",
      searchTerms: "session directory storage history",
      currentValue: config.sessionDir ?? "unset",
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new TextSettingSubmenu(
          "session directory",
          "folder for session history files; empty uses the default per-project location",
          config.sessionDir ?? "",
          (value) => done(value === "" ? "unset" : value),
          () => done(),
        ),
    },
    {
      id: "code-block-indent",
      label: "code block indent",
      description: "indentation used inside rendered code blocks",
      searchTerms: "markdown indent code block",
      currentValue: config.codeBlockIndent,
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new TextSettingSubmenu(
          "code block indent",
          "indentation used inside rendered code blocks",
          config.codeBlockIndent,
          (value) => done(value),
          () => done(),
        ),
    },
    ...thinkingBudgetsSettingRows(config, callbacks, snapshots),
    ...(configuration === undefined
      ? []
      : [
          {
            id: "global-settings-document",
            label: "global settings document",
            description:
              "edit every global setting as JSON; use this for keys without a dedicated control; changes apply on the next reload where required",
            searchTerms: "json raw config advanced all settings",
            group: "configuration files",
            currentValue: settingsDocumentSummary(configuration.global()),
            submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
              new SettingsDocumentEditorComponent({
                tui: configuration.editor.tui,
                keybindings: configuration.editor.keybindings,
                externalEditorCommand: configuration.editor.externalEditorCommand,
                title: "global settings · JSON",
                value: configuration.global(),
                onSave: (value) => {
                  configuration.setGlobal(value);
                  configuration.onNotice("settings: saved global settings", "info");
                  done();
                },
                onCancel: () => done(),
                onNotice: configuration.onNotice,
              }),
          },
          ...(configuration.projectTrusted()
            ? [
                {
                  id: "project-settings-document",
                  label: "project settings document",
                  description:
                    "edit trusted project-local settings as JSON; project values override global values for this workspace",
                  searchTerms: "json raw config project local workspace",
                  group: "configuration files",
                  currentValue: settingsDocumentSummary(configuration.project()),
                  submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
                    new SettingsDocumentEditorComponent({
                      tui: configuration.editor.tui,
                      keybindings: configuration.editor.keybindings,
                      externalEditorCommand: configuration.editor.externalEditorCommand,
                      title: "project settings · JSON",
                      value: configuration.project(),
                      onSave: (value) => {
                        configuration.setProject(value);
                        configuration.onNotice("settings: saved project settings", "info");
                        done();
                      },
                      onCancel: () => done(),
                      onNotice: configuration.onNotice,
                    }),
                },
              ]
            : []),
        ]),
  ];

  const tabs = validateSettingsTabs(config.tabs ?? [], new Set(SETTINGS_CATEGORY_ORDER));
  const knownTabs = new Set<string>([...SETTINGS_CATEGORY_ORDER, ...tabs.keys()]);
  const contributions = validateSettingsContributions(
    config.contributions ?? [],
    new Set(items.map((item) => item.id)),
    knownTabs,
  );
  const contributionCategories = new Map<string, SettingsCategory>();
  for (const contribution of contributions.values()) {
    contributionCategories.set(contribution.id, settingsContributionTab(contribution));
  }
  const contentByCategory = settingsContentByCategory(contributions);
  for (const contribution of contributions.values()) {
    const currentValue = normalizeContributionValue(contribution.currentValue);
    items.push({
      id: contribution.id,
      label: contribution.label,
      description: contribution.description,
      currentValue,
      values: contribution.values === undefined ? [currentValue] : [...contribution.values],
      ...(contribution.group === undefined ? {} : { group: contribution.group }),
    });
  }

  return {
    tabs: [...tabs.values()],
    categoryById: contributionCategories,
    contributions,
    contentByCategory,
    build: (onChanged) => {
      const rows = [...items];
      const permissions = config.permissions;
      if (permissions !== undefined) {
        const permissionRows = permissionSettingRows(permissions, onChanged);
        for (const row of permissionRows) contributionCategories.set(row.id, "permissions");
        rows.push(...permissionRows);
      }
      const extensions = config.extensions;
      if (extensions !== undefined && !contentByCategory.has("extensions")) {
        rows.push(...extensionSettingRows(extensions));
      }
      const resources = config.resources;
      if (resources !== undefined) rows.push(...resourcePathSettingRows(resources));
      return orderSettingsWithCategories(rows, contributionCategories, tabs);
    },
  };
}
