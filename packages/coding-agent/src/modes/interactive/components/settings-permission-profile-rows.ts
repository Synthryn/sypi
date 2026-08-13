import { type Component, Container, type SettingItem } from "@synthryn/sypi-tui";
import type { SettingsConfig } from "./settings-config.ts";
import { AddPermissionRuleSubmenu, PermissionRulesetSubmenu } from "./settings-permission-rows.ts";
import { SelectSubmenu, TextSettingSubmenu } from "./settings-submenus.ts";

const RULESET_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const TOOL_NAME = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"] as const;
const PROJECT_WORK_TOOLS = [...READ_ONLY_TOOLS, "write", "edit", "bash", "agent"] as const;

type PermissionToolScope = "agent" | "subagent";

function sameTools(left: readonly string[] | undefined, right: readonly string[]): boolean {
  return (
    left !== undefined &&
    left.length === right.length &&
    left.every((name, index) => name === right[index])
  );
}

function toolAccessSummary(
  tools: readonly string[] | undefined,
  scope: PermissionToolScope,
): string {
  if (tools === undefined) return scope === "agent" ? "session default" : "role defaults";
  if (tools.length === 0) return "no tools";
  if (sameTools(tools, READ_ONLY_TOOLS)) return "read only";
  if (sameTools(tools, PROJECT_WORK_TOOLS)) return "project work";
  return `${tools.length} tools`;
}

class PermissionToolAccessSubmenu extends Container {
  private current: Component;
  private readonly scope: PermissionToolScope;
  private readonly tools: readonly string[] | undefined;
  private readonly permissions: NonNullable<SettingsConfig["permissions"]>;
  private readonly done: () => void;
  private readonly onChanged: () => void;

  constructor(
    scope: PermissionToolScope,
    tools: readonly string[] | undefined,
    permissions: NonNullable<SettingsConfig["permissions"]>,
    done: () => void,
    onChanged: () => void,
  ) {
    super();
    this.scope = scope;
    this.tools = tools;
    this.permissions = permissions;
    this.done = done;
    this.onChanged = onChanged;
    this.current = this.makePicker();
    this.addChild(this.current);
  }

  private makePicker(): Component {
    const known = this.permissions.knownTools();
    const current = sameTools(this.tools, READ_ONLY_TOOLS)
      ? "read-only"
      : sameTools(this.tools, PROJECT_WORK_TOOLS)
        ? "project-work"
        : this.tools === undefined
          ? "inherit"
          : sameTools(this.tools, known)
            ? "all-loaded"
            : "custom";
    const fallback = this.scope === "agent" ? "session defaults" : "role defaults";
    return new SelectSubmenu(
      `${this.scope} tool access`,
      this.scope === "agent"
        ? "choose the tool set this profile gives the agent"
        : "choose a ceiling for new subagents; roles and parent authority can only narrow it",
      [
        { value: "inherit", label: fallback, description: "remove the profile override" },
        {
          value: "read-only",
          label: "read only",
          description: "read, grep, find, and list files",
        },
        {
          value: "project-work",
          label: "project work",
          description: "read and edit files, run shell commands, and delegate when the role allows",
        },
        {
          value: "all-loaded",
          label: "all loaded tools",
          description: "cap access to every tool available in this session",
        },
        {
          value: "custom",
          label: "custom list",
          description: "type comma-separated tool names",
        },
      ],
      current,
      (value) => this.select(value, known),
      () => this.done(),
    );
  }

  private select(value: string, known: readonly string[]): void {
    if (value === "custom") {
      this.swap(
        new TextSettingSubmenu(
          `${this.scope} tool access · custom`,
          "comma-separated tool names; an empty list disables every tool",
          this.tools?.join(", ") ?? "",
          (raw) => this.saveCustom(raw),
          () => this.swap(this.makePicker()),
        ),
      );
      return;
    }
    const tools =
      value === "inherit"
        ? undefined
        : value === "read-only"
          ? READ_ONLY_TOOLS
          : value === "project-work"
            ? PROJECT_WORK_TOOLS
            : known;
    this.save(tools);
  }

  private saveCustom(raw: string): void {
    const tools = [
      ...new Set(
        raw
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== ""),
      ),
    ];
    const invalid = tools.find((name) => !TOOL_NAME.test(name));
    if (invalid !== undefined) {
      this.permissions.onNotice(`permission: invalid tool name ${invalid}`, "warning");
      return;
    }
    this.save(tools);
  }

  private save(tools: readonly string[] | undefined): void {
    if (this.scope === "agent") this.permissions.setAgentTools(tools);
    else this.permissions.setSubagentTools(tools);
    this.onChanged();
    this.done();
  }

  private swap(next: Component): void {
    this.removeChild(this.current);
    this.current = next;
    this.addChild(next);
  }

  handleInput(data: string): void {
    this.current.handleInput?.(data);
  }
}

function detailSubmenu(title: string, description: string, done: () => void): SelectSubmenu {
  return new SelectSubmenu(
    title,
    description,
    [{ value: "back", label: "back", description: "return to permissions" }],
    "back",
    () => done(),
    () => done(),
  );
}

/** Build the profile assignment, tool ceiling, and profile-owned policy rows. */
export function permissionSettingRows(
  permissions: NonNullable<SettingsConfig["permissions"]>,
  onChanged: () => void,
): SettingItem[] {
  const snapshot = permissions.snapshot();
  const group = `profile ${snapshot.profile} · ${snapshot.profileSource}`;
  const rulesetNames = [
    ...new Set([
      ...permissions.listRulesets(),
      ...(RULESET_NAME.test(snapshot.ruleset) ? [snapshot.ruleset] : []),
    ]),
  ].toSorted();
  const rows: SettingItem[] = [
    {
      id: "permission-agent-policy",
      label: "agent policy",
      description:
        snapshot.policyError ??
        `rules from ${snapshot.rulesetSource}; unmatched actions ask; safety floor always applies`,
      group,
      currentValue: snapshot.ruleset,
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) => {
        if (snapshot.policyError !== undefined) {
          return detailSubmenu("agent policy unavailable", snapshot.policyError, () => done());
        }
        if (snapshot.rulesetPinnedBy !== undefined) {
          return detailSubmenu(
            "agent policy · project override",
            `set by ${snapshot.rulesetPinnedBy}; edit project settings to change it`,
            () => done(),
          );
        }
        return new SelectSubmenu(
          `agent policy · ${snapshot.profile}`,
          "choose which profile-owned policy rules the agent uses",
          rulesetNames.map((name) => ({
            value: name,
            label: name,
            description: `${permissions.rules(name).length} rules; first match wins`,
          })),
          snapshot.ruleset,
          (name) => {
            permissions.setRuleset(name);
            onChanged();
            done();
          },
          () => done(),
        );
      },
    },
    {
      id: "permission-agent-tools",
      label: "agent tools",
      description: `tool access from ${snapshot.agentToolsSource}; changes apply on the next turn`,
      group,
      currentValue: toolAccessSummary(snapshot.agentTools, "agent"),
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        snapshot.agentToolsPinnedBy === undefined
          ? new PermissionToolAccessSubmenu(
              "agent",
              snapshot.agentTools,
              permissions,
              () => done(),
              onChanged,
            )
          : detailSubmenu(
              "agent tools · project override",
              `set by ${snapshot.agentToolsPinnedBy}; edit project settings to change them`,
              () => done(),
            ),
    },
    {
      id: "permission-subagent-tools",
      label: "subagent tools",
      description: `tool ceiling from ${snapshot.subagentToolsSource}; applies to new subagents; roles can only narrow it`,
      group,
      currentValue: toolAccessSummary(snapshot.subagentTools, "subagent"),
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        snapshot.subagentToolsPinnedBy === undefined
          ? new PermissionToolAccessSubmenu(
              "subagent",
              snapshot.subagentTools,
              permissions,
              () => done(),
              onChanged,
            )
          : detailSubmenu(
              "subagent tools · project override",
              `set by ${snapshot.subagentToolsPinnedBy}; edit project settings to change them`,
              () => done(),
            ),
    },
  ];
  for (const name of rulesetNames) {
    const ruleCount = permissions.rules(name).length;
    rows.push({
      id: `permission-ruleset-${name}`,
      label: `policy ${name}`,
      description: `custom rules stored under profile ${snapshot.profile}`,
      group: "policy rules",
      currentValue: `${name === snapshot.ruleset ? "active · " : ""}${ruleCount} rule${ruleCount === 1 ? "" : "s"}`,
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new PermissionRulesetSubmenu(name, permissions, () => done(), onChanged),
    });
  }
  rows.push({
    id: "permission-add-rule",
    label: "add permission rule",
    description: "add an allow, deny, or ask rule for a path, tool, command, or any operation",
    group: "policy rules",
    currentValue: "open",
    submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
      new AddPermissionRuleSubmenu(permissions, () => done(), onChanged),
  });
  return rows;
}
