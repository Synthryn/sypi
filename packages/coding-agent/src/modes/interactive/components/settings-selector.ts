import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Transport } from "@synthryn/sypi-ai";
import {
  Container,
  getCapabilities,
  type Component,
  type RenderContext,
  type SelectItem,
  SelectList,
  type SelectListLayoutOptions,
  type SettingItem,
  SettingsList,
  Spacer,
  Text,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import type { AppearanceMode } from "../../../core/appearance.ts";
import {
  type SettingsContribution,
  validateSettingsContributions,
} from "../../../core/tui/settings-contributions.ts";
import {
  formatHttpIdleTimeoutMs,
  HTTP_IDLE_TIMEOUT_CHOICES,
} from "../../../core/http-dispatcher.ts";
import type {
  DefaultProjectTrust,
  PackageSource,
  WarningSettings,
} from "../../../core/settings-manager.ts";
import type { PermissionDecision, PermissionRule } from "../../../core/permission-rules.ts";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import type { TUI } from "@synthryn/sypi-tui";
import { ExtensionEditorComponent } from "./extension-editor.ts";
import { ExtensionSelectorComponent } from "./extension-selector.ts";
import {
  getSelectListTheme,
  getSettingsListTheme,
  getAvailableThemesWithPaths,
  parseAutoThemeSetting,
  resolveThemeAppearance,
  themeIdentityName,
  type TerminalTheme,
  theme,
} from "../theme/theme.ts";
import {
  SettingsModelsComponent,
  type SettingsModelFact,
  type SettingsModelsSource,
} from "./settings-models.ts";
import { SettingsUsageComponent, type SettingsUsageSource } from "./settings-usage.ts";
import { keyDisplayText } from "./keybinding-hints.ts";
import { ThemeGalleryComponent } from "./theme-gallery.ts";
import { ProfileWorkspaceComponent, type ProfileWorkspaceOptions } from "./profile-workspace.ts";
import { StatuslineOrderSubmenu, statuslineOrderSummary } from "./statusline-order.ts";
import type { StatuslineSettings } from "../../../core/tui/statusline/statusline-state.ts";
import type { PresentationProfileSelectorComponent } from "./presentation-profile-selector.ts";
import {
  categorizeSetting,
  orderSettingsWithCategories,
  resolveSettingsDeepLink,
  settingsCategories,
  settingsCategoryLabel,
} from "./settings-catalog.ts";
import type { SettingsCategory } from "./settings-catalog.ts";

const SETTINGS_SUBMENU_SELECT_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

const SETTINGS_SIDEBAR_MIN_COLUMNS = 56;
const SETTINGS_SIDEBAR_COLUMNS = 26;

type SettingsFocus = "categories" | "settings";

const THINKING_DESCRIPTIONS: Record<ThinkingLevel, string> = {
  off: "No reasoning",
  minimal: "Very brief reasoning (~1k tokens)",
  low: "Light reasoning (~2k tokens)",
  medium: "Moderate reasoning (~8k tokens)",
  high: "Deep reasoning (~16k tokens)",
  xhigh: "Extra-high reasoning (~32k tokens)",
  max: "Maximum reasoning",
};

const DEFAULT_PROJECT_TRUST_LABELS: Record<DefaultProjectTrust, string> = {
  ask: "Ask",
  always: "Always trust",
  never: "Never trust",
};

const DEFAULT_PROJECT_TRUST_BY_LABEL = new Map(
  Object.entries(DEFAULT_PROJECT_TRUST_LABELS).map(([value, label]) => [
    label,
    value as DefaultProjectTrust,
  ]),
);

const PERMISSION_ACTIONS: readonly PermissionDecision[] = ["allow", "deny", "ask"];

const RULESET_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

export interface SettingsConfig {
  /** Optional command route, such as `appearance/theme` or `models`. */
  settingsDeepLink?: string;
  autoCompact: boolean;
  showImages: boolean;
  imageWidthCells: number;
  autoResizeImages: boolean;
  blockImages: boolean;
  enableSkillCommands: boolean;
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  transport: Transport;
  httpIdleTimeoutMs: number;
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[];
  currentTheme: string;
  appearance: AppearanceMode;
  terminalTheme: TerminalTheme;
  availableThemes: string[];
  hideThinkingBlock: boolean;
  showCacheMissNotices: boolean;
  collapseChangelog: boolean;
  enableInstallTelemetry: boolean;
  treeFilterMode: "default" | "no-tools" | "user-only" | "labeled-only" | "all";
  showHardwareCursor: boolean;
  editorPaddingX: number;
  outputPad: 0 | 1;
  autocompleteMaxVisible: number;
  quietStartup: boolean;
  defaultProjectTrust: DefaultProjectTrust;
  clearOnShrink: boolean;
  showTerminalProgress: boolean;
  warnings: WarningSettings;
  models?: {
    readonly source: SettingsModelsSource;
    readonly active?: { readonly provider: string; readonly id: string };
    select(model: SettingsModelFact): Promise<void>;
  };
  usage?: SettingsUsageSource;
  presentation?: {
    readonly currentValue: string;
    open(done: () => void): PresentationProfileSelectorComponent;
  };
  /** Host-owned route content for persistent profile state. */
  profiles?: Omit<ProfileWorkspaceOptions, "onClose">;
  /** Statusline segment order editor backed by the active profile's block. */
  statusline?: {
    /** Name of the profile whose `statusline.order` edits target. */
    readonly profile: () => string;
    /** Currently-listed segment ids; empty means the built-in default order. */
    readonly order: () => readonly string[];
    /** Persist the whitelist; an empty array restores the built-in default. */
    readonly setOrder: (order: readonly string[]) => void;
    /** Live snapshot of the effective statusline toggles + thresholds, so the
     *  submenu preview honors the real tempo/usageLimit/etc. switches. */
    readonly statuslineSettings: () => StatuslineSettings;
  };
  /** Extension management: installed registry and package-source document. */
  extensions?: {
    readonly installed: readonly string[];
    readonly packages: () => readonly PackageSource[];
    readonly setPackages: (packages: readonly PackageSource[]) => void;
    readonly tui: TUI;
    readonly keybindings: KeybindingsManager;
    readonly externalEditorCommand: string;
    readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  };
  /** Approval-policy ruleset management backed by the permission ruleset store. */
  permissions?: {
    readonly listRulesets: () => readonly string[];
    readonly rules: (name: string) => readonly PermissionRule[];
    readonly addRule: (name: string, rule: PermissionRule) => void;
    readonly writeRules: (name: string, rules: readonly PermissionRule[]) => void;
    readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  };
  /**
   * Private host seam for original extension routes. This is intentionally not
   * part of the extension SDK; adapters stay in the interactive host.
   */
  contributions?: readonly SettingsContribution[];
}

export interface SettingsCallbacks {
  onProfilesOpen: () => void;
  onResetOnboarding: () => void;
  onAutoCompactChange: (enabled: boolean) => void;
  onShowImagesChange: (enabled: boolean) => void;
  onImageWidthCellsChange: (width: number) => void;
  onAutoResizeImagesChange: (enabled: boolean) => void;
  onBlockImagesChange: (blocked: boolean) => void;
  onEnableSkillCommandsChange: (enabled: boolean) => void;
  onSteeringModeChange: (mode: "all" | "one-at-a-time") => void;
  onFollowUpModeChange: (mode: "all" | "one-at-a-time") => void;
  onTransportChange: (transport: Transport) => void;
  onHttpIdleTimeoutMsChange: (timeoutMs: number) => void;
  onThinkingLevelChange: (level: ThinkingLevel) => void;
  onThemeChange: (theme: string) => void;
  onAppearanceChange: (appearance: AppearanceMode) => void;
  onThemePreview?: (theme: string) => void;
  onHideThinkingBlockChange: (hidden: boolean) => void;
  onShowCacheMissNoticesChange: (shown: boolean) => void;
  onCollapseChangelogChange: (collapsed: boolean) => void;
  onEnableInstallTelemetryChange: (enabled: boolean) => void;
  onTreeFilterModeChange: (
    mode: "default" | "no-tools" | "user-only" | "labeled-only" | "all",
  ) => void;
  onShowHardwareCursorChange: (enabled: boolean) => void;
  onEditorPaddingXChange: (padding: number) => void;
  onOutputPadChange: (padding: 0 | 1) => void;
  onAutocompleteMaxVisibleChange: (maxVisible: number) => void;
  onQuietStartupChange: (enabled: boolean) => void;
  onDefaultProjectTrustChange: (defaultProjectTrust: DefaultProjectTrust) => void;
  onClearOnShrinkChange: (enabled: boolean) => void;
  onShowTerminalProgressChange: (enabled: boolean) => void;
  onWarningsChange: (warnings: WarningSettings) => void;
  onCancel: () => void;
}

/**
 * A submenu component for selecting from a list of options.
 */
class WarningSettingsSubmenu extends Container {
  private settingsList: SettingsList;
  private state: WarningSettings;

  constructor(
    warnings: WarningSettings,
    onChange: (warnings: WarningSettings) => void,
    onCancel: () => void,
  ) {
    super();

    this.state = { ...warnings };

    const items: SettingItem[] = [
      {
        id: "anthropic-extra-usage",
        label: "Anthropic extra usage",
        description: "Warn when Anthropic subscription auth may use paid extra usage",
        currentValue: (this.state.anthropicExtraUsage ?? true) ? "true" : "false",
        values: ["true", "false"],
      },
    ];

    this.settingsList = new SettingsList(
      items,
      Math.min(items.length, 10),
      getSettingsListTheme(),
      (id, newValue) => {
        switch (id) {
          case "anthropic-extra-usage":
            this.state = { ...this.state, anthropicExtraUsage: newValue === "true" };
            onChange({ ...this.state });
            break;
        }
      },
      onCancel,
    );

    this.addChild(this.settingsList);
  }

  handleInput(data: string): void {
    this.settingsList.handleInput(data);
  }
}

class SelectSubmenu extends Container {
  private selectList: SelectList;

  constructor(
    title: string,
    description: string,
    options: SelectItem[],
    currentValue: string,
    onSelect: (value: string) => void,
    onCancel: () => void,
    onSelectionChange?: (value: string) => void,
  ) {
    super();

    // Title
    this.addChild(new Text(theme.bold(theme.fg("accent", title)), 0, 0));

    // Description
    if (description) {
      this.addChild(new Spacer(1));
      this.addChild(new Text(theme.fg("muted", description), 0, 0));
    }

    // Spacer
    this.addChild(new Spacer(1));

    // Select list
    this.selectList = new SelectList(
      options,
      Math.min(options.length, 10),
      getSelectListTheme(),
      SETTINGS_SUBMENU_SELECT_LIST_LAYOUT,
    );

    // Pre-select current value
    const currentIndex = options.findIndex((o) => o.value === currentValue);
    if (currentIndex !== -1) {
      this.selectList.setSelectedIndex(currentIndex);
    }

    this.selectList.onSelect = (item) => {
      onSelect(item.value);
    };

    this.selectList.onCancel = onCancel;

    if (onSelectionChange) {
      this.selectList.onSelectionChange = (item) => {
        onSelectionChange(item.value);
      };
    }

    this.addChild(this.selectList);

    // Hint
    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.fg("dim", "  enter select  esc back"), 0, 0));
  }

  handleInput(data: string): void {
    this.selectList.handleInput(data);
  }
}

class ThemeSubmenu extends Container {
  private readonly gallery: ThemeGalleryComponent;

  constructor(
    currentThemeSetting: string,
    appearance: AppearanceMode,
    terminalTheme: TerminalTheme,
    availableThemes: string[],
    callbacks: SettingsCallbacks,
    onDone: (selectedValue?: string) => void,
  ) {
    super();
    const autoTheme = parseAutoThemeSetting(currentThemeSetting);
    const currentTheme = autoTheme
      ? terminalTheme === "light"
        ? autoTheme.lightTheme
        : autoTheme.darkTheme
      : currentThemeSetting;
    const pathsByName = new Map(
      getAvailableThemesWithPaths().map((themeInfo) => [themeInfo.name, themeInfo]),
    );
    this.gallery = new ThemeGalleryComponent({
      currentTheme: themeIdentityName(currentTheme),
      appearance,
      availableThemes: availableThemes.map(
        (name) => pathsByName.get(name) ?? { name, path: undefined },
      ),
      onSelect: (value, selectedAppearance) => {
        callbacks.onAppearanceChange(selectedAppearance);
        onDone(value);
      },
      onCancel: () => {
        callbacks.onThemePreview?.(currentThemeSetting);
        onDone();
      },
      onPreview: (value, selectedAppearance) =>
        callbacks.onThemePreview?.(
          resolveThemeAppearance(value, selectedAppearance, terminalTheme, availableThemes) ??
            value,
        ),
    });
    this.addChild(this.gallery);
  }

  handleInput(data: string): void {
    this.gallery.handleInput(data);
  }
}

function permissionRuleScope(rule: PermissionRule): string {
  if (rule.path !== undefined) return `path ${rule.path}`;
  if (rule.command !== undefined) return `command ${rule.command}`;
  if (rule.tool !== undefined) return `tool ${rule.tool}`;
  return "any operation";
}

function permissionActionDescription(action: PermissionDecision): string {
  switch (action) {
    case "allow":
      return "run without asking";
    case "deny":
      return "refuse and block";
    case "ask":
      return "prompt before running";
  }
}

/** Readable one-line rule summary: action first, then each scoping field. */
function formatPermissionRule(rule: PermissionRule): string {
  const fields = Object.entries(rule).filter(([key]) => key !== "action");
  const detail =
    fields.length === 0
      ? "any operation"
      : fields.map(([key, value]) => `${key} ${String(value)}`).join(" · ");
  return `${permissionActionDescription(rule.action)} · ${detail}`;
}

/**
 * One ruleset's rules: cycle the action or remove each rule, and add a new
 * path-scoped rule. Every mutation rewrites the ruleset through the host seam
 * and asks the outer list to refresh when this submenu closes.
 */
class PermissionRulesetSubmenu extends Container {
  private scene: "list" | "action" | "path" | "confirm" = "list";
  private action: PermissionDecision | undefined;
  private pathInput = "";
  private current: Component;
  private readonly name: string;
  private readonly permissions: NonNullable<SettingsConfig["permissions"]>;
  private readonly done: () => void;
  private readonly onChanged: () => void;
  private mutated = false;

  constructor(
    name: string,
    permissions: NonNullable<SettingsConfig["permissions"]>,
    done: () => void,
    onChanged: () => void,
  ) {
    super();
    this.name = name;
    this.permissions = permissions;
    this.done = done;
    this.onChanged = onChanged;
    this.current = this.makeList();
    this.addChild(this.current);
  }

  private makeList(selectId?: string): Component {
    const rules = this.permissions.rules(this.name);
    const items: SettingItem[] = rules.map((rule, index) => ({
      id: `rule-${index}`,
      label: permissionRuleScope(rule),
      description: formatPermissionRule(rule),
      currentValue: rule.action,
      values: [...PERMISSION_ACTIONS, "remove"],
    }));
    items.push({
      id: "add-rule",
      label: "Add path rule",
      description: "Allow, deny, or ask for paths matching a glob",
      currentValue: "open",
      values: ["open"],
    });
    return new SettingsList(
      items,
      10,
      getSettingsListTheme(),
      (id, value) => this.onListChange(id, value),
      () => {
        if (this.mutated) this.onChanged();
        this.done();
      },
      selectId === undefined ? {} : { initialItemId: selectId },
    );
  }

  private onListChange(id: string, value: string): void {
    if (id === "add-rule") {
      this.action = undefined;
      this.showAction();
      return;
    }
    const index = Number.parseInt(id.slice("rule-".length), 10);
    const rules = this.permissions.rules(this.name);
    const rule = rules[index];
    if (rule === undefined) return;
    if (value === "remove") {
      // One keypress past 'ask' lands here; removal silently weakens policy,
      // so it needs an explicit confirm. Cancel restores the previous action.
      this.showConfirmRemove(index, rule);
      return;
    }
    this.mutated = true;
    this.permissions.writeRules(
      this.name,
      rules.map((candidate, at) =>
        at === index ? { ...candidate, action: value as PermissionDecision } : candidate,
      ),
    );
    this.permissions.onNotice(`permission: ${this.name} rule now ${value}`, "info");
    this.showList(id);
  }

  private showConfirmRemove(index: number, rule: PermissionRule): void {
    this.scene = "confirm";
    this.swap(
      new SelectSubmenu(
        `remove rule · ${permissionRuleScope(rule)}`,
        "removing this rule cannot be undone",
        [
          { value: "keep", label: "keep", description: "leave the rule unchanged" },
          { value: "remove", label: "remove", description: "delete the rule from this ruleset" },
        ],
        "keep",
        (value) => {
          if (value === "remove") {
            this.mutated = true;
            this.permissions.writeRules(
              this.name,
              this.permissions.rules(this.name).filter((_candidate, at) => at !== index),
            );
            this.permissions.onNotice(
              `permission: removed ${permissionRuleScope(rule)} from ${this.name}`,
              "info",
            );
          }
          this.showList();
        },
        () => this.showList(),
      ),
    );
  }

  private showAction(): void {
    this.scene = "action";
    this.swap(
      new SelectSubmenu(
        `add rule · ${this.name}`,
        "choose whether matching paths are allowed, denied, or asked",
        PERMISSION_ACTIONS.map((action) => ({
          value: action,
          label: action,
          description: permissionActionDescription(action),
        })),
        "ask",
        (action) => {
          this.action = action as PermissionDecision;
          this.scene = "path";
          this.pathInput = "";
        },
        () => this.showList(),
      ),
    );
  }

  private showList(selectId?: string): void {
    this.scene = "list";
    this.swap(this.makeList(selectId));
  }

  private swap(next: Component): void {
    this.removeChild(this.current);
    this.current = next;
    this.addChild(this.current);
  }

  override render(width: number, context?: RenderContext): string[] {
    if (this.scene !== "path") return super.render(width, context);
    return [
      theme.bold(theme.fg("accent", truncateToWidth(`add rule · ${this.name}`, width, ""))),
      theme.fg("muted", truncateToWidth("type a path glob; enter saves; esc back", width, "")),
      theme.fg("text", truncateToWidth(`> ${this.pathInput}`, width, "")),
    ];
  }

  handleInput(data: string): void {
    if (this.scene === "path") {
      this.handlePathInput(data);
      return;
    }
    this.current.handleInput?.(data);
  }

  private handlePathInput(data: string): void {
    if (data === "\u001b") {
      this.scene = "action";
      this.pathInput = "";
      return;
    }
    if (data === "\r" || data === "\n") {
      const path = this.pathInput.trim();
      if (path === "") {
        this.permissions.onNotice("permission: type a path glob to add a rule", "warning");
        return;
      }
      this.mutated = true;
      this.permissions.addRule(this.name, { action: this.action ?? "ask", path });
      this.permissions.onNotice(
        `permission: added ${this.action ?? "ask"} ${path} to ${this.name}`,
        "info",
      );
      this.showList();
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.pathInput = [...this.pathInput].slice(0, -1).join("");
      return;
    }
    if (data.length === 1 && data >= " " && this.pathInput.length < 256) this.pathInput += data;
  }
}

/**
 * Top-level add-rule flow: pick an existing ruleset (or create one), choose
 * the action, then type the path glob. Lives on the permissions category even
 * when no ruleset exists yet.
 */
class AddPermissionRuleSubmenu extends Container {
  private scene: "ruleset" | "name" | "action" | "path" = "ruleset";
  private readonly hadRulesetPicker: boolean;
  private rulesetName: string | undefined;
  private action: PermissionDecision | undefined;
  private nameInput = "";
  private pathInput = "";
  private current: Component | undefined;
  private readonly permissions: NonNullable<SettingsConfig["permissions"]>;
  private readonly done: () => void;
  private readonly onChanged: () => void;

  constructor(
    permissions: NonNullable<SettingsConfig["permissions"]>,
    done: () => void,
    onChanged: () => void,
  ) {
    super();
    this.permissions = permissions;
    this.done = done;
    this.onChanged = onChanged;
    const names = permissions.listRulesets();
    this.hadRulesetPicker = names.length > 0;
    if (names.length === 0) {
      this.scene = "name";
      return;
    }
    this.current = this.makeRulesetPicker(names);
    this.addChild(this.current);
  }

  private makeRulesetPicker(names: readonly string[]): Component {
    return new SelectSubmenu(
      "add rule",
      "choose the ruleset to add the path rule to",
      [
        ...names.map((name) => ({
          value: name,
          label: name,
          description: "existing approval policy",
        })),
        { value: "__new__", label: "new ruleset", description: "create a named policy" },
      ],
      names[0] ?? "",
      (value) => {
        if (value === "__new__") {
          this.scene = "name";
          this.nameInput = "";
          return;
        }
        this.rulesetName = value;
        this.showAction();
      },
      () => this.done(),
    );
  }

  private showAction(): void {
    this.scene = "action";
    this.swap(
      new SelectSubmenu(
        `add rule · ${this.rulesetName ?? ""}`,
        "choose whether matching paths are allowed, denied, or asked",
        PERMISSION_ACTIONS.map((action) => ({
          value: action,
          label: action,
          description: permissionActionDescription(action),
        })),
        "ask",
        (action) => {
          this.action = action as PermissionDecision;
          this.scene = "path";
          this.pathInput = "";
        },
        () => this.backToSource(),
      ),
    );
  }

  private backToSource(): void {
    if (this.hadRulesetPicker) {
      this.swap(this.makeRulesetPicker(this.permissions.listRulesets()));
      this.scene = "ruleset";
      return;
    }
    this.scene = "name";
    this.nameInput = "";
  }

  private swap(next: Component): void {
    if (this.current !== undefined) this.removeChild(this.current);
    this.current = next;
    this.addChild(next);
  }

  override render(width: number, context?: RenderContext): string[] {
    if (this.scene === "name") {
      return [
        theme.bold(theme.fg("accent", truncateToWidth("add rule · new ruleset", width, ""))),
        theme.fg(
          "muted",
          truncateToWidth("type a ruleset name; enter continues; esc back", width, ""),
        ),
        theme.fg("text", truncateToWidth(`> ${this.nameInput}`, width, "")),
      ];
    }
    if (this.scene === "path") {
      return [
        theme.bold(
          theme.fg("accent", truncateToWidth(`add rule · ${this.rulesetName ?? ""}`, width, "")),
        ),
        theme.fg("muted", truncateToWidth("type a path glob; enter saves; esc back", width, "")),
        theme.fg("text", truncateToWidth(`> ${this.pathInput}`, width, "")),
      ];
    }
    return super.render(width, context);
  }

  handleInput(data: string): void {
    switch (this.scene) {
      case "ruleset":
      case "action":
        this.current?.handleInput?.(data);
        return;
      case "name":
        this.handleNameInput(data);
        return;
      case "path":
        this.handlePathInput(data);
        return;
    }
  }

  private handleNameInput(data: string): void {
    if (data === "\u001b") {
      if (this.hadRulesetPicker) {
        this.swap(this.makeRulesetPicker(this.permissions.listRulesets()));
        this.scene = "ruleset";
      } else {
        this.done();
      }
      return;
    }
    if (data === "\r" || data === "\n") {
      const name = this.nameInput.trim();
      if (!RULESET_NAME.test(name)) {
        this.permissions.onNotice(
          "permission: ruleset names use letters, digits, dots, dashes, or underscores",
          "warning",
        );
        return;
      }
      this.rulesetName = name;
      this.showAction();
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.nameInput = [...this.nameInput].slice(0, -1).join("");
      return;
    }
    if (data.length === 1 && data >= " " && this.nameInput.length < 48) this.nameInput += data;
  }

  private handlePathInput(data: string): void {
    if (data === "\u001b") {
      this.scene = "action";
      this.pathInput = "";
      return;
    }
    if (data === "\r" || data === "\n") {
      const path = this.pathInput.trim();
      if (path === "") {
        this.permissions.onNotice("permission: type a path glob to add a rule", "warning");
        return;
      }
      const name = this.rulesetName;
      if (name === undefined) return;
      this.permissions.addRule(name, { action: this.action ?? "ask", path });
      this.permissions.onNotice(
        `permission: added ${this.action ?? "ask"} ${path} to ${name}`,
        "info",
      );
      this.onChanged();
      this.done();
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.pathInput = [...this.pathInput].slice(0, -1).join("");
      return;
    }
    if (data.length === 1 && data >= " " && this.pathInput.length < 256) this.pathInput += data;
  }
}

/** Registry view of the extensions loaded in this session. */
class InstalledExtensionsSubmenu extends Container {
  private readonly selector: ExtensionSelectorComponent;

  constructor(installed: readonly string[], done: () => void) {
    super();
    this.selector = new ExtensionSelectorComponent(
      "installed extensions",
      [...installed],
      () => done(),
      done,
    );
    this.addChild(this.selector);
  }

  handleInput(data: string): void {
    this.selector.handleInput(data);
  }
}

function isPackageSourceList(value: unknown): value is PackageSource[] {
  if (!Array.isArray(value)) return false;
  return value.every((entry) => {
    if (typeof entry === "string") return entry.trim() !== "";
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      const source = (entry as { source?: unknown }).source;
      return typeof source === "string" && source.trim() !== "";
    }
    return false;
  });
}

/**
 * JSON document editor for the package sources that install extensions.
 * Submitting parses and validates the document, then persists it through the
 * host seam so the next reload picks the new package set up.
 */
class ExtensionPackagesSubmenu extends Container {
  private readonly editor: ExtensionEditorComponent;

  constructor(extensions: NonNullable<SettingsConfig["extensions"]>, done: () => void) {
    super();
    this.editor = new ExtensionEditorComponent(
      extensions.tui,
      extensions.keybindings,
      "extension packages (JSON)",
      JSON.stringify(extensions.packages(), null, 2),
      (value) => {
        try {
          const parsed: unknown = JSON.parse(value);
          if (!isPackageSourceList(parsed)) {
            throw new Error("expected a JSON array of package sources");
          }
          extensions.setPackages(parsed);
          extensions.onNotice("extensions: package sources saved - run /reload to apply", "info");
          done();
        } catch (error) {
          extensions.onNotice(error instanceof Error ? error.message : String(error), "error");
        }
      },
      done,
      undefined,
      extensions.externalEditorCommand,
    );
    this.addChild(this.editor);
  }

  handleInput(data: string): void {
    this.editor.handleInput(data);
  }
}

/**
 * Main settings selector component.
 */
export class SettingsSelectorComponent extends Container {
  private allItems: SettingItem[] = [];
  private readonly rebuildAllItems: () => void;
  private categoryList: SelectList;
  private settingsList: SettingsList;
  private activeCategory: SettingsCategory;
  private focus: SettingsFocus;
  private readonly changeSetting: (id: string, newValue: string) => void;
  private profilesWorkspace: ProfileWorkspaceComponent | undefined;
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };

  constructor(config: SettingsConfig, callbacks: SettingsCallbacks) {
    super();

    const supportsImages = getCapabilities().images;
    const followUpKey = keyDisplayText("app.message.followUp");
    let currentWarnings = { ...config.warnings };
    const pairedTheme = parseAutoThemeSetting(config.currentTheme);
    const models = config.models;
    const usage = config.usage;
    const statusline = config.statusline;
    const presentation = config.presentation;
    const deepLink = resolveSettingsDeepLink(config.settingsDeepLink);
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
              label: "Usage",
              description:
                "Subscription windows and provider limits from the package-owned usage ledger",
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
              label: "Models",
              description: "Current model, provider readiness, and runtime-managed fallbacks",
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
              label: "Profiles",
              description:
                "Switchable context policy; global appearance and interaction stay in Settings",
              currentValue: "open",
              values: ["open"],
            },
          ]
        : []),
      {
        id: "autocompact",
        label: "Auto-compact",
        description: "Automatically compact context when it gets too large",
        currentValue: config.autoCompact ? "true" : "false",
        values: ["true", "false"],
      },
      {
        id: "steering-mode",
        label: "Steering mode",
        description:
          "Enter while streaming queues steering messages. 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once.",
        currentValue: config.steeringMode,
        values: ["one-at-a-time", "all"],
      },
      {
        id: "follow-up-mode",
        label: "Follow-up mode",
        description: `${followUpKey} queues follow-up messages until agent stops. 'one-at-a-time': deliver one, wait for response. 'all': deliver all at once.`,
        currentValue: config.followUpMode,
        values: ["one-at-a-time", "all"],
      },
      {
        id: "transport",
        label: "Transport",
        description: "Preferred transport for providers that support multiple transports",
        currentValue: config.transport,
        values: ["sse", "websocket", "websocket-cached", "auto"],
      },
      {
        id: "http-idle-timeout",
        label: "HTTP idle timeout",
        description:
          "Maximum idle gap while waiting for HTTP headers or body chunks. Disable for local models that pause longer than five minutes.",
        currentValue: formatHttpIdleTimeoutMs(config.httpIdleTimeoutMs),
        values: HTTP_IDLE_TIMEOUT_CHOICES.map((choice) => choice.label),
      },
      {
        id: "hide-thinking",
        label: "Hide thinking",
        description: "Hide thinking blocks in assistant responses",
        currentValue: config.hideThinkingBlock ? "true" : "false",
        values: ["true", "false"],
      },
      {
        id: "cache-miss-notices",
        label: "Cache miss notices",
        description: "Show transcript notices for significant prompt-cache misses",
        currentValue: config.showCacheMissNotices ? "true" : "false",
        values: ["true", "false"],
      },
      {
        id: "collapse-changelog",
        label: "Collapse changelog",
        description: "Show condensed changelog after updates",
        currentValue: config.collapseChangelog ? "true" : "false",
        values: ["true", "false"],
      },
      {
        id: "quiet-startup",
        label: "Quiet startup",
        description: "Disable verbose printing at startup",
        currentValue: config.quietStartup ? "true" : "false",
        values: ["true", "false"],
      },
      {
        id: "reset-onboarding",
        label: "Reset onboarding",
        description: "Clear first-run state so setup runs again on the next launch",
        currentValue: "open",
        submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
          new SelectSubmenu(
            "Reset onboarding",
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
        label: "Provider attribution",
        description:
          "Add attribution headers identifying this agent to OpenRouter, Cloudflare, and NVIDIA NIM",
        currentValue: config.enableInstallTelemetry ? "true" : "false",
        values: ["true", "false"],
      },
      {
        id: "default-project-trust",
        label: "Default project trust",
        description:
          "Fallback behavior when no extension or saved trust decision decides project trust",
        currentValue: DEFAULT_PROJECT_TRUST_LABELS[config.defaultProjectTrust],
        values: Object.values(DEFAULT_PROJECT_TRUST_LABELS),
      },
      {
        id: "tree-filter-mode",
        label: "Tree filter mode",
        description: "Default filter when opening /tree",
        currentValue: config.treeFilterMode,
        values: ["default", "no-tools", "user-only", "labeled-only", "all"],
      },
      {
        id: "warnings",
        label: "Warnings",
        description: "Enable or disable individual warnings",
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
        label: "Thinking level",
        description: "Reasoning depth for thinking-capable models",
        currentValue: config.thinkingLevel,
        submenu: (currentValue, done) =>
          new SelectSubmenu(
            "Thinking Level",
            "Select reasoning depth for thinking-capable models",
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
        label: "Appearance",
        description: "Theme identity and whole-interface system, dark, or light mode",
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
              label: "Statusline segments",
              description: "Which HUD segments show and in what order, for the active profile",
              searchTerms: "hud footer statusline segments order model context cost git session",
              currentValue: statuslineOrderSummary(statusline.order()),
              submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
                new StatuslineOrderSubmenu({
                  profile: statusline.profile(),
                  order: statusline.order(),
                  setOrder: statusline.setOrder,
                  settings: statusline.statuslineSettings,
                  modelName:
                    models?.active === undefined
                      ? undefined
                      : `${models.active.provider}/${models.active.id}`,
                  done: (value?: string) => done(value),
                }),
            },
          ]),
      ...(presentation === undefined
        ? []
        : [
            {
              id: "presentation",
              label: "Terminal presentation",
              description: "Glyphs, color depth, motion, contrast, and color-vision cues",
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
        label: "Show images",
        description: "Render images inline in terminal",
        currentValue: config.showImages ? "true" : "false",
        values: ["true", "false"],
      });
      items.splice(2, 0, {
        id: "image-width-cells",
        label: "Image width",
        description: "Preferred inline image width in terminal cells",
        currentValue: String(config.imageWidthCells),
        values: ["60", "80", "120"],
      });
    }

    // Image auto-resize toggle (always available, affects both attached and read images)
    items.splice(supportsImages ? 3 : 1, 0, {
      id: "auto-resize-images",
      label: "Auto-resize images",
      description: "Resize large images to 2000x2000 max for better model compatibility",
      currentValue: config.autoResizeImages ? "true" : "false",
      values: ["true", "false"],
    });

    // Block images toggle (always available, insert after auto-resize-images)
    const autoResizeIndex = items.findIndex((item) => item.id === "auto-resize-images");
    items.splice(autoResizeIndex + 1, 0, {
      id: "block-images",
      label: "Block images",
      description: "Prevent images from being sent to LLM providers",
      currentValue: config.blockImages ? "true" : "false",
      values: ["true", "false"],
    });

    // Skill commands toggle (insert after block-images)
    const blockImagesIndex = items.findIndex((item) => item.id === "block-images");
    items.splice(blockImagesIndex + 1, 0, {
      id: "skill-commands",
      label: "Skill commands",
      description: "Register skills as /skill:name commands",
      currentValue: config.enableSkillCommands ? "true" : "false",
      values: ["true", "false"],
    });

    // Hardware cursor toggle (insert after skill-commands)
    const skillCommandsIndex = items.findIndex((item) => item.id === "skill-commands");
    items.splice(skillCommandsIndex + 1, 0, {
      id: "show-hardware-cursor",
      label: "Show hardware cursor",
      description: "Show the terminal cursor while still positioning it for IME support",
      currentValue: config.showHardwareCursor ? "true" : "false",
      values: ["true", "false"],
    });

    // Editor padding toggle (insert after show-hardware-cursor)
    const hardwareCursorIndex = items.findIndex((item) => item.id === "show-hardware-cursor");
    items.splice(hardwareCursorIndex + 1, 0, {
      id: "editor-padding",
      label: "Editor padding",
      description: "Horizontal padding for input editor (0-3)",
      currentValue: String(config.editorPaddingX),
      values: ["0", "1", "2", "3"],
    });

    // Output padding toggle (insert after editor-padding)
    const editorPaddingIndex = items.findIndex((item) => item.id === "editor-padding");
    items.splice(editorPaddingIndex + 1, 0, {
      id: "output-padding",
      label: "Output padding",
      description: "Horizontal padding for user messages, assistant messages, and thinking",
      currentValue: String(config.outputPad),
      values: ["0", "1"],
    });

    // Autocomplete max visible toggle (insert after output-padding)
    const outputPaddingIndex = items.findIndex((item) => item.id === "output-padding");
    items.splice(outputPaddingIndex + 1, 0, {
      id: "autocomplete-max-visible",
      label: "Autocomplete max items",
      description: "Max visible items in autocomplete dropdown (3-20)",
      currentValue: String(config.autocompleteMaxVisible),
      values: ["3", "5", "7", "10", "15", "20"],
    });

    // Clear on shrink toggle (insert after autocomplete-max-visible)
    const autocompleteIndex = items.findIndex((item) => item.id === "autocomplete-max-visible");
    items.splice(autocompleteIndex + 1, 0, {
      id: "clear-on-shrink",
      label: "Clear on shrink",
      description: "Clear empty rows when content shrinks (may cause flicker)",
      currentValue: config.clearOnShrink ? "true" : "false",
      values: ["true", "false"],
    });

    // Terminal progress toggle (insert after clear-on-shrink)
    const clearOnShrinkIndex = items.findIndex((item) => item.id === "clear-on-shrink");
    items.splice(clearOnShrinkIndex + 1, 0, {
      id: "terminal-progress",
      label: "Terminal progress",
      description: "Show OSC 9;4 progress indicators in the terminal tab bar",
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

    // Permission and extension rows are re-derived on every rebuild so new
    // rulesets, rule counts, and package counts refresh while the pane is open.
    const dynamicItems = (): SettingItem[] => {
      const rows: SettingItem[] = [];
      const permissions = config.permissions;
      if (permissions !== undefined) {
        for (const name of permissions.listRulesets()) {
          const ruleCount = permissions.rules(name).length;
          contributionCategories.set(`permission-ruleset-${name}`, "permissions");
          rows.push({
            id: `permission-ruleset-${name}`,
            label: `Ruleset ${name}`,
            description: "Approval policy rules scoped to this profile",
            currentValue: `${ruleCount} rule${ruleCount === 1 ? "" : "s"}`,
            submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
              new PermissionRulesetSubmenu(
                name,
                permissions,
                () => done(),
                () => this.refreshSettingsList(),
              ),
          });
        }
        contributionCategories.set("permission-add-rule", "permissions");
        rows.push({
          id: "permission-add-rule",
          label: "Add permission rule",
          description: "Add an allow, deny, or ask rule for paths matching a glob",
          currentValue: "open",
          submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
            new AddPermissionRuleSubmenu(
              permissions,
              () => done(),
              () => this.refreshSettingsList(),
            ),
        });
      }

      const extensions = config.extensions;
      if (extensions !== undefined) {
        rows.push({
          id: "installed-extensions",
          label: "Installed extensions",
          description: "Extension packages loaded in this session",
          currentValue: `${extensions.installed.length} installed`,
          submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
            new InstalledExtensionsSubmenu(extensions.installed, () => done()),
        });
        rows.push({
          id: "extension-packages",
          label: "Extension packages",
          description: "Package sources that install extensions, as a JSON document",
          currentValue: `${extensions.packages().length} package${extensions.packages().length === 1 ? "" : "s"}`,
          submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
            new ExtensionPackagesSubmenu(extensions, () => done()),
        });
      }
      return rows;
    };

    this.rebuildAllItems = () => {
      this.allItems = orderSettingsWithCategories(
        [...items, ...dynamicItems()],
        contributionCategories,
      );
    };
    this.rebuildAllItems();
    this.changeSetting = (id, newValue) => {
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
        case "cache-miss-notices":
          callbacks.onShowCacheMissNoticesChange(newValue === "true");
          break;
        case "collapse-changelog":
          callbacks.onCollapseChangelogChange(newValue === "true");
          break;
        case "quiet-startup":
          callbacks.onQuietStartupChange(newValue === "true");
          break;
        case "install-telemetry":
          callbacks.onEnableInstallTelemetryChange(newValue === "true");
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
        case "output-padding":
          callbacks.onOutputPadChange(newValue === "0" ? 0 : 1);
          break;
        case "autocomplete-max-visible":
          callbacks.onAutocompleteMaxVisibleChange(parseInt(newValue, 10));
          break;
        case "clear-on-shrink":
          callbacks.onClearOnShrinkChange(newValue === "true");
          break;
        case "terminal-progress":
          callbacks.onShowTerminalProgressChange(newValue === "true");
          break;
        case "theme":
          callbacks.onThemeChange(newValue);
          break;
        default:
          contributions.get(id)?.open();
          break;
      }
    };
    this.activeCategory = deepLink?.category ?? "profiles";
    this.focus = deepLink === undefined ? "categories" : "settings";
    this.profilesWorkspace =
      config.profiles === undefined
        ? undefined
        : new ProfileWorkspaceComponent({
            ...config.profiles,
            onClose: () => {
              this.focus = "categories";
            },
          });
    this.categoryList = this.createCategoryList(callbacks);
    const initialItemId = deepLink?.settingId ?? this.itemsForCategory(this.activeCategory)[0]?.id;
    this.settingsList = this.createSettingsList(initialItemId);
  }

  getSettingsList(): SettingsList {
    return this.settingsList;
  }

  override render(width: number, context?: RenderContext): string[] {
    return width < SETTINGS_SIDEBAR_MIN_COLUMNS
      ? this.renderNarrow(width, context)
      : this.renderWide(width, context);
  }

  handleInput(data: string): void {
    // Pane-switch keys are only ours while the pane shows a plain list; an
    // open submenu (or the profile editor) needs tab/arrows for itself.
    if (!this.contentCapturesInput()) {
      if (data === "\t" || data === "\u001b[Z") {
        this.focus = this.focus === "categories" ? "settings" : "categories";
        return;
      }
      if (data === "\u001b[D") {
        this.focus = "categories";
        return;
      }
      if (data === "\u001b[C") {
        this.focus = "settings";
        return;
      }
    }
    if (
      this.focus === "settings" &&
      this.activeCategory === "profiles" &&
      this.profilesWorkspace !== undefined
    ) {
      this.profilesWorkspace.handleInput(data);
      return;
    }
    (this.focus === "categories" ? this.categoryList : this.settingsList).handleInput(data);
  }

  private contentCapturesInput(): boolean {
    if (this.focus !== "settings") return false;
    if (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) {
      return this.profilesWorkspace.isCapturingInput();
    }
    return this.settingsList.isSubmenuOpen();
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private createCategoryList(callbacks: SettingsCallbacks): SelectList {
    const list = new SelectList(
      settingsCategories().map((category) => ({
        value: category,
        label: settingsCategoryLabel(category),
        description:
          category === "profiles" && this.profilesWorkspace !== undefined
            ? "profile workspace"
            : `${this.itemsForCategory(category).length} settings`,
      })),
      settingsCategories().length,
      getSelectListTheme(),
      SETTINGS_SUBMENU_SELECT_LIST_LAYOUT,
    );
    list.setSelectedIndex(settingsCategories().indexOf(this.activeCategory));
    list.onSelectionChange = (item) => this.selectCategory(item.value as SettingsCategory, false);
    list.onSelect = (item) => this.selectCategory(item.value as SettingsCategory, true);
    list.onCancel = callbacks.onCancel;
    return list;
  }

  private createSettingsList(initialItemId: string | undefined): SettingsList {
    // The pane shows exactly one category, already named in the title and the
    // pane label; the per-item group heading would repeat it a third time.
    const items = this.itemsForCategory(this.activeCategory).map(
      ({ group: _group, ...item }) => item,
    );
    return new SettingsList(
      items,
      10,
      getSettingsListTheme(),
      this.changeSetting,
      () => {
        this.focus = "categories";
      },
      { enableSearch: true, ...(initialItemId === undefined ? {} : { initialItemId }) },
    );
  }

  private selectCategory(category: SettingsCategory, open: boolean): void {
    if (category !== this.activeCategory) {
      if (this.settingsList.isSubmenuOpen()) {
        // An open submenu may hold unsaved edits (JSON editors, add-rule
        // input); keep the pane and snap the category highlight back.
        this.categoryList.setSelectedIndex(settingsCategories().indexOf(this.activeCategory));
        return;
      }
      this.activeCategory = category;
      this.settingsList = this.createSettingsList(undefined);
    }
    if (open) this.focus = "settings";
  }

  /** Rebuild the current pane so dynamic rows (ruleset names, counts) refresh,
   *  keeping the cursor on the item it was on before the rebuild. */
  private refreshSettingsList(): void {
    this.rebuildAllItems();
    this.settingsList = this.createSettingsList(this.settingsList.selectedItemId());
  }

  private itemsForCategory(category: SettingsCategory): SettingItem[] {
    return this.allItems.filter(
      (item) =>
        categorizeSetting(item.id) === category || item.group === settingsCategoryLabel(category),
    );
  }

  private settingsContent(width: number, context?: RenderContext): string[] {
    if (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) {
      return this.profilesWorkspace.render(width, context);
    }
    return this.settingsList.render(width, context);
  }

  private renderWide(width: number, context?: RenderContext): string[] {
    const viewportRows = settingsViewportRows();
    const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(20, Math.floor(width * 0.28)));
    const contentWidth = Math.max(20, width - sidebarWidth - 3);
    const inCategories = this.focus === "categories";
    const header = [
      theme.bold(
        theme.fg(
          "accent",
          truncateToWidth(`settings · ${settingsCategoryLabel(this.activeCategory)}`, width, ""),
        ),
      ),
      this.paneLabelsRow(sidebarWidth, inCategories),
      "",
    ];
    const bodyRows = Math.max(1, viewportRows - header.length - 2);
    this.settingsList.setMaxVisible(bodyRows - 4);
    const categories = this.categoryList.render(sidebarWidth, context?.offset(header.length, 0));
    const settings = this.settingsContent(
      contentWidth,
      context?.offset(header.length, sidebarWidth + 3),
    );
    const body: string[] = [];
    for (let index = 0; index < bodyRows; index += 1) {
      const left = inCategories
        ? (categories[index] ?? "")
        : this.faintPaneLine(categories[index] ?? "");
      const right = inCategories
        ? this.faintPaneLine(settings[index] ?? "")
        : (settings[index] ?? "");
      body.push(`${padVisible(left, sidebarWidth)} │ ${right}`);
    }
    return [
      ...header,
      ...body,
      "",
      theme.fg("dim", truncateToWidth(this.settingsFooterHint(), width, "")),
    ];
  }

  private renderNarrow(width: number, context?: RenderContext): string[] {
    const viewportRows = settingsViewportRows();
    const inCategories = this.focus === "categories";
    const title = inCategories
      ? "settings · categories"
      : `settings · ${settingsCategoryLabel(this.activeCategory)}`;
    const hint = inCategories
      ? "enter/→ open category  esc close"
      : "tab/← categories  type to search  esc close";
    const content =
      !inCategories && this.activeCategory === "profiles" && this.profilesWorkspace !== undefined
        ? this.profilesWorkspace
        : inCategories
          ? this.categoryList
          : this.settingsList;
    const header = [
      theme.bold(theme.fg("accent", truncateToWidth(title, width, ""))),
      theme.fg("dim", "─".repeat(width)),
      "",
    ];
    const bodyRows = Math.max(1, viewportRows - header.length - 2);
    this.settingsList.setMaxVisible(bodyRows - 4);
    const lines = content.render(width, context?.offset(header.length, 0));
    const body: string[] = [];
    for (let index = 0; index < bodyRows; index += 1) {
      body.push(lines[index] ?? "");
    }
    return [...header, ...body, "", theme.fg("dim", truncateToWidth(hint, width, ""))];
  }

  /**
   * Pane anchor row: names each half of the split and marks the focused side
   * with the accent token. The receded side falls to dim, so the focus state
   * reads at a glance without needing the list arrows.
   */
  private paneLabelsRow(sidebarWidth: number, inCategories: boolean): string {
    const categoriesLabel = inCategories
      ? theme.bold(theme.fg("accent", "categories"))
      : theme.fg("dim", "categories");
    const contentLabel = inCategories
      ? theme.fg("dim", settingsCategoryLabel(this.activeCategory))
      : theme.bold(theme.fg("accent", settingsCategoryLabel(this.activeCategory)));
    return `${padVisible(categoriesLabel, sidebarWidth)} │ ${contentLabel}`;
  }

  /**
   * Recede one pane line with SGR faint. Wrapping the already-colored line
   * keeps every inner color (including the unthemed rows and the search box)
   * visible but washed out, so the focused pane's accent rows are the only
   * bright element. Blank lines stay untouched to avoid stray escapes. Full
   * resets (`\x1b[0m`) and intensity resets (`\x1b[22m`) inside the line would
   * cancel the faint, so each is re-armed right after it.
   */
  private faintPaneLine(line: string): string {
    if (line === "") return line;
    const rearmed = line
      .replaceAll("\x1b[0m", "\x1b[0m\x1b[2m")
      .replaceAll("\x1b[22m", "\x1b[22m\x1b[2m");
    return `\x1b[2m${rearmed}\x1b[22m`;
  }

  /** Legend pinned to the bottom of the fullscreen surface, per focus. */
  private settingsFooterHint(): string {
    if (this.focus === "categories") {
      return "enter/→ open category  tab switch pane  esc close";
    }
    return "enter/click change  type to search  tab/← categories  esc close";
  }
}

/** Viewport height of a fullscreen settings surface; unknown terminals fall back. */
function settingsViewportRows(): number {
  const rows = process.stdout.rows;
  if (typeof rows === "number" && Number.isFinite(rows) && rows > 0)
    return Math.max(8, Math.floor(rows));
  return 40;
}

function padVisible(value: string, width: number): string {
  return value + " ".repeat(Math.max(0, width - visibleWidth(value)));
}
