import {
  type Component,
  Container,
  type RenderContext,
  type SettingItem,
  SettingsList,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import type { PermissionDecision, PermissionRule } from "../../../core/permission-rules.ts";
import { getSettingsListTheme, theme } from "../theme/theme.ts";
import type { SettingsConfig } from "./settings-config.ts";
import { SelectSubmenu } from "./settings-submenus.ts";

const PERMISSION_ACTIONS: readonly PermissionDecision[] = ["allow", "deny", "ask"];

const RULESET_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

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
      : fields.map(([key, value]) => `${key} ${value}`).join(" · ");
  return `${permissionActionDescription(rule.action)} · ${detail}`;
}

/**
 * One ruleset's rules: cycle the action or remove each rule, and add a new
 * path-scoped rule. Every mutation rewrites the ruleset through the host seam
 * and asks the outer list to refresh when this submenu closes.
 */
class PermissionRulesetSubmenu extends Container {
  /** The path glob is typed by this component; every other step is a child submenu. */
  private editingPath = false;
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
      label: "add path rule",
      description: "allow, deny, or ask for paths matching a glob",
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
          this.editingPath = true;
          this.pathInput = "";
        },
        () => this.showList(),
      ),
    );
  }

  private showList(selectId?: string): void {
    this.editingPath = false;
    this.swap(this.makeList(selectId));
  }

  private swap(next: Component): void {
    this.removeChild(this.current);
    this.current = next;
    this.addChild(this.current);
  }

  override render(width: number, context?: RenderContext): string[] {
    if (!this.editingPath) return super.render(width, context);
    return [
      theme.bold(theme.fg("accent", truncateToWidth(`add rule · ${this.name}`, width, ""))),
      theme.fg("muted", truncateToWidth("type a path glob; enter saves; esc back", width, "")),
      theme.fg("text", truncateToWidth(`> ${this.pathInput}`, width, "")),
    ];
  }

  handleInput(data: string): void {
    if (this.editingPath) {
      this.handlePathInput(data);
      return;
    }
    this.current.handleInput?.(data);
  }

  private handlePathInput(data: string): void {
    if (data === "\u001b") {
      this.editingPath = false;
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
      this.pathInput = Array.from(this.pathInput).slice(0, -1).join("");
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
      this.nameInput = Array.from(this.nameInput).slice(0, -1).join("");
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
      this.pathInput = Array.from(this.pathInput).slice(0, -1).join("");
      return;
    }
    if (data.length === 1 && data >= " " && this.pathInput.length < 256) this.pathInput += data;
  }
}

/**
 * One row per ruleset plus the top-level add-rule row. Re-derived on every
 * rebuild so new rulesets and changed rule counts refresh while the pane is
 * open; `onChanged` asks the owning list for that rebuild.
 */
export function permissionSettingRows(
  permissions: NonNullable<SettingsConfig["permissions"]>,
  onChanged: () => void,
): SettingItem[] {
  const rows: SettingItem[] = [];
  for (const name of permissions.listRulesets()) {
    const ruleCount = permissions.rules(name).length;
    rows.push({
      id: `permission-ruleset-${name}`,
      label: `ruleset ${name}`,
      description: "approval policy rules scoped to this profile",
      currentValue: `${ruleCount} rule${ruleCount === 1 ? "" : "s"}`,
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new PermissionRulesetSubmenu(name, permissions, () => done(), onChanged),
    });
  }
  rows.push({
    id: "permission-add-rule",
    label: "add permission rule",
    description: "add an allow, deny, or ask rule for paths matching a glob",
    currentValue: "open",
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      new AddPermissionRuleSubmenu(permissions, () => done(), onChanged),
  });
  return rows;
}
