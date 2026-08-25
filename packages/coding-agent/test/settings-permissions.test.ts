import { type RenderContext, type RenderedRegion } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { stripAnsi } from "../src/utils/ansi.ts";
import type { PermissionRule } from "../src/core/permission-rules.ts";
import {
  SettingsSelectorComponent,
  type SettingsCallbacks,
  type SettingsConfig,
} from "../src/modes/interactive/components/settings-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const noop = (): void => {};

function context(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => current,
  };
  return current;
}

function config(): SettingsConfig {
  return {
    autoCompact: false,
    showImages: false,
    imageWidthCells: 60,
    autoResizeImages: true,
    blockImages: false,
    enableSkillCommands: true,
    steeringMode: "all",
    followUpMode: "all",
    toolExecutionMode: "parallel",
    workingIndicator: "derived",
    showWorkingStatus: true,
    transport: "auto",
    httpIdleTimeoutMs: 30_000,
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    currentTheme: "dark",
    appearance: "dark",
    terminalTheme: "dark",
    availableThemes: ["dark"],
    hideThinkingBlock: false,
    toolOutputExpanded: false,
    showCacheMissNotices: true,
    collapseChangelog: false,
    enableInstallTelemetry: false,
    enableTelemetry: false,
    treeFilterMode: "default",
    showHardwareCursor: false,
    editorPaddingX: 0,
    composerPlaceholder: "Ask anything, edit files, run tools",
    outputPad: 0,
    autocompleteMaxVisible: 5,
    composerHistoryLimit: 100,
    quietStartup: false,
    updateCheck: true,
    showStarInvite: true,
    defaultProjectTrust: "ask",
    clearOnShrink: false,
    showTerminalProgress: true,
    warnings: {},
    doubleEscapeAction: "tree",
    enableAnalytics: false,
    retry: {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 2000,
      providerMaxRetryDelayMs: 60000,
    },
    externalEditorCommand: "nano",
    shell: {},
    codeBlockIndent: "  ",
    thinkingBudgets: {},
    branchSummary: { reserveTokens: 16384, skipPrompt: false },
    compactionTokens: { reserveTokens: 16384, keepRecentTokens: 20000 },
  };
}

function callbacks(): SettingsCallbacks {
  return {
    onProfilesOpen: noop,
    onResetOnboarding: noop,
    onResetToDefaults: noop,
    onAutoCompactChange: noop,
    onShowImagesChange: noop,
    onImageWidthCellsChange: noop,
    onAutoResizeImagesChange: noop,
    onBlockImagesChange: noop,
    onEnableSkillCommandsChange: noop,
    onSteeringModeChange: noop,
    onFollowUpModeChange: noop,
    onToolExecutionModeChange: noop,
    onWorkingIndicatorChange: noop,
    onShowWorkingStatusChange: noop,
    onTransportChange: noop,
    onHttpIdleTimeoutMsChange: noop,
    onThinkingLevelChange: noop,
    onThemeChange: noop,
    onAppearanceChange: noop,
    onHideThinkingBlockChange: noop,
    onToolOutputExpandedChange: noop,
    onShowCacheMissNoticesChange: noop,
    onCollapseChangelogChange: noop,
    onEnableInstallTelemetryChange: noop,
    onEnableTelemetryChange: noop,
    onTreeFilterModeChange: noop,
    onShowHardwareCursorChange: noop,
    onEditorPaddingXChange: noop,
    onComposerPlaceholderChange: noop,
    onOutputPadChange: noop,
    onAutocompleteMaxVisibleChange: noop,
    onComposerHistoryLimitChange: noop,
    onQuietStartupChange: noop,
    onUpdateCheckChange: noop,
    onShowStarInviteChange: noop,
    onDefaultProjectTrustChange: noop,
    onClearOnShrinkChange: noop,
    onShowTerminalProgressChange: noop,
    onWarningsChange: noop,
    onDoubleEscapeActionChange: noop,
    onEnableAnalyticsChange: noop,
    onRetryChange: noop,
    onHttpProxyChange: noop,
    onWebSocketConnectTimeoutMsChange: noop,
    onExternalEditorChange: noop,
    onShellChange: noop,
    onSessionDirChange: noop,
    onCodeBlockIndentChange: noop,
    onThinkingBudgetsChange: noop,
    onBranchSummaryChange: noop,
    onCompactionTokensChange: noop,
    onCancel: noop,
  };
}

function fakePermissions(initial: Record<string, PermissionRule[]> = {}) {
  const rulesets = new Map<string, PermissionRule[]>(
    Object.entries(initial).map(([name, rules]) => [name, [...rules]]),
  );
  const notices: string[] = [];
  let ruleset = Object.keys(initial)[0] ?? "trusted";
  let agentTools: readonly string[] | undefined;
  let subagentTools: readonly string[] | undefined;
  const seam: NonNullable<SettingsConfig["permissions"]> = {
    snapshot: () => ({
      profile: "personal",
      profileSource: "global selection",
      ruleset,
      rulesetSource: "profile",
      ...(agentTools === undefined ? {} : { agentTools }),
      agentToolsSource: agentTools === undefined ? "session default" : "profile",
      ...(subagentTools === undefined ? {} : { subagentTools }),
      subagentToolsSource: subagentTools === undefined ? "role defaults" : "profile",
    }),
    knownTools: () => ["read", "grep", "find", "ls", "write", "edit", "bash", "agent"],
    setRuleset: (name) => {
      ruleset = name;
    },
    setAgentTools: (tools) => {
      agentTools = tools === undefined ? undefined : [...tools];
    },
    setSubagentTools: (tools) => {
      subagentTools = tools === undefined ? undefined : [...tools];
    },
    listRulesets: () => [...rulesets.keys()],
    rules: (name) => rulesets.get(name) ?? [],
    addRule: (name, rule) => rulesets.set(name, [...(rulesets.get(name) ?? []), rule]),
    writeRules: (name, rules) => rulesets.set(name, [...rules]),
    onNotice: (message) => notices.push(message),
  };
  return {
    seam,
    rulesets,
    notices,
    selectedRuleset: () => ruleset,
    agentTools: () => agentTools,
    subagentTools: () => subagentTools,
  };
}

function activate(
  selector: SettingsSelectorComponent,
  regions: RenderedRegion[],
  id: string,
): void {
  regions
    .find((region) => region.id === id)
    ?.handlePointer({ kind: "activate", column: 0, row: 0 });
}

describe("Settings permissions surface", () => {
  beforeEach(() => initTheme("dark"));

  it("lists rulesets and their rule counts in the permissions category", () => {
    const permissions = fakePermissions({ personal: [{ action: "allow", path: "**/build/**" }] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const text = selector.render(80).join("\n");
    expect(text).toContain("permissions");
    expect(text).toContain("default project trust");
    expect(text).toContain("profile personal");
    expect(text).toContain("agent policy");
    expect(text).toContain("subagent tools");
    expect(text).toContain("policy personal");
    expect(text).toContain("1 rule");
  });

  it("changes the active profile policy without editing its rules", () => {
    const permissions = fakePermissions({ personal: [], work: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-agent-policy");
    selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    expect(permissions.selectedRuleset()).toBe("work");
    expect(permissions.rulesets.get("personal")).toEqual([]);
    expect(permissions.rulesets.get("work")).toEqual([]);
  });

  it("sets a profile-owned ceiling for newly launched subagents", () => {
    const permissions = fakePermissions({ personal: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-subagent-tools");
    selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    expect(permissions.subagentTools()).toEqual(["read", "grep", "find", "ls"]);
    expect(selector.render(80).join("\n")).toContain("read only");
  });

  it("shows trusted project ownership instead of editing the hidden profile layer", () => {
    const permissions = fakePermissions({ personal: [] });
    const base = permissions.seam.snapshot();
    const seam: NonNullable<SettingsConfig["permissions"]> = {
      ...permissions.seam,
      snapshot: () => ({
        ...base,
        ruleset: "locked",
        rulesetSource: "project override",
        rulesetPinnedBy: ".sypi/profile.json",
      }),
    };
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-agent-policy");

    const text = selector.render(80).join("\n");
    expect(text).toContain("agent policy · project override");
    expect(text).toContain(".sypi/profile.json");
    expect(permissions.selectedRuleset()).toBe("personal");
  });

  it("cycles a rule action through the ruleset submenu and rewrites the policy", () => {
    const permissions = fakePermissions({ personal: [{ action: "allow", path: "**/x/**" }] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    const submenuRegions: RenderedRegion[] = [];
    selector.render(80, context(submenuRegions));
    activate(selector, submenuRegions, "settings-item-rule-0");
    expect(permissions.rulesets.get("personal")?.[0]?.action).toBe("deny");
    expect(permissions.notices.some((message) => message.includes("rule now deny"))).toBe(true);
  });

  it("moves rules so first-match order can be managed in Settings", () => {
    const permissions = fakePermissions({
      personal: [
        { action: "allow", path: "src/**" },
        { action: "ask", path: "src/secrets/**" },
      ],
    });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    const submenuRegions: RenderedRegion[] = [];
    selector.render(80, context(submenuRegions));
    activate(selector, submenuRegions, "settings-item-rule-1");

    expect(permissions.rulesets.get("personal")).toEqual([
      { action: "ask", path: "src/secrets/**" },
      { action: "allow", path: "src/**" },
    ]);
    expect(permissions.notices).toContain("permission: moved path src/secrets/** move earlier");
  });

  it("removes a rule only after the confirm step", () => {
    const permissions = fakePermissions({ personal: [{ action: "allow", path: "**/x/**" }] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    for (let step = 0; step < 3; step += 1) {
      const submenuRegions: RenderedRegion[] = [];
      selector.render(80, context(submenuRegions));
      activate(selector, submenuRegions, "settings-item-rule-0");
    }
    // Cycling past 'ask' opens the confirm submenu instead of removing.
    expect(permissions.rulesets.get("personal")).toEqual([{ action: "ask", path: "**/x/**" }]);
    expect(selector.render(80).join("\n")).toContain("remove rule");
    selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    expect(permissions.rulesets.get("personal")).toEqual([]);
    expect(permissions.notices.some((message) => message.includes("removed path **/x/**"))).toBe(
      true,
    );
  });

  it("keeps the rule when removal is cancelled in the confirm step", () => {
    const permissions = fakePermissions({ personal: [{ action: "allow", path: "**/x/**" }] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    for (let step = 0; step < 3; step += 1) {
      const submenuRegions: RenderedRegion[] = [];
      selector.render(80, context(submenuRegions));
      activate(selector, submenuRegions, "settings-item-rule-0");
    }
    selector.handleInput("\r");
    expect(permissions.rulesets.get("personal")).toEqual([{ action: "ask", path: "**/x/**" }]);
    // Back on the rule list with the previous action still shown.
    expect(selector.render(80).join("\n")).toContain("prompt before running");
  });

  it("adds a path rule inside an existing ruleset", () => {
    const permissions = fakePermissions({ personal: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    const submenuRegions: RenderedRegion[] = [];
    selector.render(80, context(submenuRegions));
    activate(selector, submenuRegions, "settings-item-add-rule");
    selector.handleInput("\u001b[B");
    selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    selector.handleInput("\r");
    for (const character of "**/secrets/**") selector.handleInput(character);
    selector.handleInput("\r");
    expect(permissions.rulesets.get("personal")).toEqual([
      { action: "deny", path: "**/secrets/**" },
    ]);
    expect(
      permissions.notices.some((message) => message.includes("added deny path **/secrets/**")),
    ).toBe(true);
  });

  it("adds a command rule without editing JSON Lines by hand", () => {
    const permissions = fakePermissions({ personal: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    const submenuRegions: RenderedRegion[] = [];
    selector.render(80, context(submenuRegions));
    activate(selector, submenuRegions, "settings-item-add-rule");
    selector.handleInput("\u001b[B");
    selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    selector.handleInput("\u001b[B");
    selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    for (const character of "git push**") selector.handleInput(character);
    selector.handleInput("\r");

    expect(permissions.rulesets.get("personal")).toEqual([
      { action: "deny", command: "git push**" },
    ]);
  });

  it("creates a ruleset and adds a rule when no ruleset exists yet", () => {
    const permissions = fakePermissions();
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-add-rule");
    for (const character of "work") selector.handleInput(character);
    selector.handleInput("\r");
    selector.handleInput("\u001b[B");
    selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    selector.handleInput("\r");
    for (const character of "**/tmp/**") selector.handleInput(character);
    selector.handleInput("\r");
    expect(permissions.rulesets.get("work")).toEqual([{ action: "deny", path: "**/tmp/**" }]);
    // The new ruleset appears without reopening settings.
    const text = selector.render(80).join("\n");
    expect(text).toContain("policy work");
    expect(text).toContain("1 rule");
  });

  it("refreshes the rule count after adding a rule inside a ruleset", () => {
    const permissions = fakePermissions({ personal: [{ action: "allow", path: "**/a/**" }] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    const submenuRegions: RenderedRegion[] = [];
    selector.render(80, context(submenuRegions));
    activate(selector, submenuRegions, "settings-item-add-rule");
    selector.handleInput("\r");
    selector.handleInput("\r");
    for (const character of "**/b/**") selector.handleInput(character);
    selector.handleInput("\r");
    // Closing the ruleset submenu refreshes the outer list's counts.
    selector.handleInput("\u001b");
    expect(permissions.rulesets.get("personal")).toHaveLength(2);
    expect(selector.render(80).join("\n")).toContain("2 rules");
  });

  it("delegates pane keys to an open submenu and blocks category switch while it is open", () => {
    const permissions = fakePermissions({ personal: [{ action: "allow", path: "**/x/**" }] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    expect(selector.getSettingsList().isSubmenuOpen()).toBe(true);

    // Tab and left-arrow reach the submenu (which ignores them) instead of
    // flipping panes; the rendered surface must not change.
    const withSubmenu = selector.render(80);
    selector.handleInput("\t");
    selector.handleInput("\u001b[D");
    expect(selector.render(80)).toEqual(withSubmenu);

    // Hovering another category cannot replace the pane under the submenu.
    const hoverRegions: RenderedRegion[] = [];
    selector.render(80, context(hoverRegions));
    hoverRegions
      .find((region) => region.id === "settings-item-category:profiles")
      ?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(selector.getSettingsList().isSubmenuOpen()).toBe(true);
    expect(selector.render(80).join("\n")).toContain("add rule");

    // Closing the submenu restores pane switching.
    selector.handleInput("\u001b");
    expect(selector.getSettingsList().isSubmenuOpen()).toBe(false);
    const beforeTab = selector.render(80);
    selector.handleInput("\t");
    expect(selector.render(80)).not.toEqual(beforeTab);
  });

  it("keeps the cursor on the edited ruleset when the pane refreshes", () => {
    const permissions = fakePermissions({ personal: [{ action: "allow", path: "**/a/**" }] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    const submenuRegions: RenderedRegion[] = [];
    selector.render(80, context(submenuRegions));
    activate(selector, submenuRegions, "settings-item-add-rule");
    selector.handleInput("\r");
    selector.handleInput("\r");
    for (const character of "**/b/**") selector.handleInput(character);
    selector.handleInput("\r");
    // Closing the submenu refreshes the outer list; the cursor must survive.
    selector.handleInput("\u001b");
    expect(selector.getSettingsList().isSubmenuOpen()).toBe(false);
    expect(selector.getSettingsList().selectedItemId()).toBe("permission-ruleset-personal");
  });

  it("hides the search row until a query exists and drops the duplicate group heading", () => {
    const permissions = fakePermissions({ personal: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const before = selector.render(50).map((line) => stripAnsi(line));
    expect(before.some((line) => line.trimEnd() === "> ")).toBe(false);
    expect(before.some((line) => line.trim() === "Permissions")).toBe(false);

    selector.handleInput("t");
    const after = selector.render(50).map((line) => stripAnsi(line));
    expect(after.some((line) => line.startsWith("> t"))).toBe(true);
  });

  it("keeps profile permission controls reachable at twenty columns", () => {
    const permissions = fakePermissions({ personal: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    const lines = selector.render(20, context(regions));

    expect(lines.every((line) => stripAnsi(line).length <= 20)).toBe(true);
    expect(regions.map((region) => region.id)).toEqual(
      expect.arrayContaining([
        "settings-item-permission-agent-policy",
        "settings-item-permission-agent-tools",
        "settings-item-permission-subagent-tools",
      ]),
    );

    activate(selector, regions, "settings-item-permission-subagent-tools");
    expect(selector.render(20).every((line) => stripAnsi(line).length <= 20)).toBe(true);
  });

  it("rejects a blank path glob with a notice and stays in the input", () => {
    const permissions = fakePermissions({ personal: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), permissions: permissions.seam, settingsDeepLink: "permissions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-permission-ruleset-personal");
    const submenuRegions: RenderedRegion[] = [];
    selector.render(80, context(submenuRegions));
    activate(selector, submenuRegions, "settings-item-add-rule");
    selector.handleInput("\r");
    selector.handleInput("\r");
    selector.handleInput("\r");
    expect(permissions.rulesets.get("personal")).toEqual([]);
    expect(permissions.notices.some((message) => message.includes("type a path glob"))).toBe(true);
  });
});
