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
const TOOL_NAME = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
type PermissionRuleMatch = "path" | "tool" | "command" | "any";

const PERMISSION_RULE_MATCHES: readonly {
  readonly value: PermissionRuleMatch;
  readonly label: string;
  readonly description: string;
}[] = [
  { value: "path", label: "path", description: "match a file path glob" },
  { value: "tool", label: "tool", description: "match one model-facing tool name" },
  { value: "command", label: "command", description: "match a shell command glob" },
  { value: "any", label: "any operation", description: "match every operation below this rule" },
];

function permissionRuleMatchInputLabel(match: PermissionRuleMatch): string {
  if (match === "any") return "match";
  return match === "tool" ? "tool name" : `${match} glob`;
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
      : fields.map(([key, value]) => `${key} ${value}`).join(" · ");
  return `${permissionActionDescription(rule.action)} · ${detail}`;
}

/**
 * One ruleset's rules: cycle the action or remove each rule, and add a new
 * guided rule. Every mutation rewrites the ruleset through the host seam
 * and asks the outer list to refresh when this submenu closes.
 */
export class PermissionRulesetSubmenu extends Container {
  /** The match value is typed here; every choice is delegated to a child submenu. */
  private editingValue = false;
  private action: PermissionDecision | undefined;
  private match: PermissionRuleMatch | undefined;
  private valueInput = "";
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
      values: [
        ...PERMISSION_ACTIONS,
        ...(index > 0 ? ["move earlier"] : []),
        ...(index < rules.length - 1 ? ["move later"] : []),
        "remove",
      ],
    }));
    items.push({
      id: "add-rule",
      label: "add rule",
      description: "allow, deny, or ask for a path, tool, command, or any operation",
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
    if (value === "move earlier" || value === "move later") {
      const destination = value === "move earlier" ? index - 1 : index + 1;
      const reordered = [...rules];
      [reordered[index], reordered[destination]] = [
        reordered[destination] ?? rule,
        reordered[index] ?? rule,
      ];
      this.mutated = true;
      this.permissions.writeRules(this.name, reordered);
      this.permissions.onNotice(`permission: moved ${permissionRuleScope(rule)} ${value}`, "info");
      this.showList(`rule-${destination}`);
      return;
    }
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
        "choose whether matches are allowed, denied, or asked",
        PERMISSION_ACTIONS.map((action) => ({
          value: action,
          label: action,
          description: permissionActionDescription(action),
        })),
        "ask",
        (action) => {
          this.action = action as PermissionDecision;
          this.showMatch();
        },
        () => this.showList(),
      ),
    );
  }

  private showMatch(): void {
    this.editingValue = false;
    this.swap(
      new SelectSubmenu(
        `add rule · ${this.name}`,
        "choose what this rule matches",
        [...PERMISSION_RULE_MATCHES],
        "path",
        (match) => {
          this.match = match as PermissionRuleMatch;
          if (this.match === "any") {
            this.saveRule({ action: this.action ?? "ask" });
            return;
          }
          this.editingValue = true;
          this.valueInput = "";
        },
        () => this.showAction(),
      ),
    );
  }

  private showList(selectId?: string): void {
    this.editingValue = false;
    this.swap(this.makeList(selectId));
  }

  private saveRule(rule: PermissionRule): void {
    this.mutated = true;
    this.permissions.addRule(this.name, rule);
    this.permissions.onNotice(
      `permission: added ${rule.action} ${permissionRuleScope(rule)} to ${this.name}`,
      "info",
    );
    this.showList();
  }

  private swap(next: Component): void {
    this.removeChild(this.current);
    this.current = next;
    this.addChild(this.current);
  }

  override render(width: number, context?: RenderContext): string[] {
    if (!this.editingValue) return super.render(width, context);
    const match = this.match ?? "path";
    return [
      theme.bold(theme.fg("accent", truncateToWidth(`add rule · ${this.name}`, width, ""))),
      theme.fg(
        "muted",
        truncateToWidth(
          `type a ${permissionRuleMatchInputLabel(match)}; enter saves; esc back`,
          width,
          "",
        ),
      ),
      theme.fg("text", truncateToWidth(`> ${this.valueInput}`, width, "")),
    ];
  }

  handleInput(data: string): void {
    if (this.editingValue) {
      this.handleValueInput(data);
      return;
    }
    this.current.handleInput?.(data);
  }

  private handleValueInput(data: string): void {
    if (data === "\u001b") {
      this.editingValue = false;
      this.valueInput = "";
      return;
    }
    if (data === "\r" || data === "\n") {
      const match = this.match;
      const value = this.valueInput.trim();
      if (match === undefined || match === "any") return;
      if (value === "") {
        this.permissions.onNotice(
          `permission: type a ${permissionRuleMatchInputLabel(match)} to add a rule`,
          "warning",
        );
        return;
      }
      if (match === "tool" && !TOOL_NAME.test(value)) {
        this.permissions.onNotice(`permission: invalid tool name ${value}`, "warning");
        return;
      }
      this.saveRule({ action: this.action ?? "ask", [match]: value });
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.valueInput = Array.from(this.valueInput).slice(0, -1).join("");
      return;
    }
    if (data.length === 1 && data >= " " && this.valueInput.length < 256) this.valueInput += data;
  }
}

/**
 * Top-level add-rule flow: pick an existing ruleset (or create one), choose
 * the action, then choose and type its match. Lives on the permissions category even
 * when no ruleset exists yet.
 */
export class AddPermissionRuleSubmenu extends Container {
  private scene: "ruleset" | "name" | "action" | "scope" | "value" = "ruleset";
  private readonly hadRulesetPicker: boolean;
  private rulesetName: string | undefined;
  private action: PermissionDecision | undefined;
  private match: PermissionRuleMatch | undefined;
  private nameInput = "";
  private valueInput = "";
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
      "choose the policy to add the rule to",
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
        "choose whether matches are allowed, denied, or asked",
        PERMISSION_ACTIONS.map((action) => ({
          value: action,
          label: action,
          description: permissionActionDescription(action),
        })),
        "ask",
        (action) => {
          this.action = action as PermissionDecision;
          this.showMatch();
        },
        () => this.backToSource(),
      ),
    );
  }

  private showMatch(): void {
    this.scene = "scope";
    this.swap(
      new SelectSubmenu(
        `add rule · ${this.rulesetName ?? ""}`,
        "choose what this rule matches",
        [...PERMISSION_RULE_MATCHES],
        "path",
        (match) => {
          this.match = match as PermissionRuleMatch;
          if (this.match === "any") {
            this.saveRule({ action: this.action ?? "ask" });
            return;
          }
          this.scene = "value";
          this.valueInput = "";
        },
        () => this.showAction(),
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
    if (this.scene === "value") {
      const match = this.match ?? "path";
      return [
        theme.bold(
          theme.fg("accent", truncateToWidth(`add rule · ${this.rulesetName ?? ""}`, width, "")),
        ),
        theme.fg(
          "muted",
          truncateToWidth(
            `type a ${permissionRuleMatchInputLabel(match)}; enter saves; esc back`,
            width,
            "",
          ),
        ),
        theme.fg("text", truncateToWidth(`> ${this.valueInput}`, width, "")),
      ];
    }
    return super.render(width, context);
  }

  handleInput(data: string): void {
    switch (this.scene) {
      case "ruleset":
      case "action":
      case "scope":
        this.current?.handleInput?.(data);
        return;
      case "name":
        this.handleNameInput(data);
        return;
      case "value":
        this.handleValueInput(data);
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

  private handleValueInput(data: string): void {
    if (data === "\u001b") {
      this.showMatch();
      this.valueInput = "";
      return;
    }
    if (data === "\r" || data === "\n") {
      const match = this.match;
      const value = this.valueInput.trim();
      if (match === undefined || match === "any") return;
      if (value === "") {
        this.permissions.onNotice(
          `permission: type a ${permissionRuleMatchInputLabel(match)} to add a rule`,
          "warning",
        );
        return;
      }
      if (match === "tool" && !TOOL_NAME.test(value)) {
        this.permissions.onNotice(`permission: invalid tool name ${value}`, "warning");
        return;
      }
      this.saveRule({ action: this.action ?? "ask", [match]: value });
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.valueInput = Array.from(this.valueInput).slice(0, -1).join("");
      return;
    }
    if (data.length === 1 && data >= " " && this.valueInput.length < 256) this.valueInput += data;
  }

  private saveRule(rule: PermissionRule): void {
    const name = this.rulesetName;
    if (name === undefined) return;
    this.permissions.addRule(name, rule);
    this.permissions.onNotice(
      `permission: added ${rule.action} ${permissionRuleScope(rule)} to ${name}`,
      "info",
    );
    this.onChanged();
    this.done();
  }
}
