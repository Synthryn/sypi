/**
 * Settings seams for the settings surface: profile-scoped readers/writers
 * over the permission and statusline blocks. The statusline seam reads the
 * effective block (global plus trusted project layer, like the HUD does) and
 * writes the whitelist back to the active global profile.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import {
  PermissionRulesetStore,
  profilePermissionDirectory,
} from "../../../core/permission-ruleset-store.ts";
import {
  createScopedSettingsReader,
  createScopedSettingsUpdater,
  readProfileDocument,
  readProfileToolNames,
  readSubagentToolNames,
  resolveEffectiveProfileWithWarning,
  resolveProfileName,
  type EffectiveProfileOptions,
  type ScopedSettingsUpdater,
  writeProfileDocument,
} from "../../../core/profile.ts";
import { resolvePermissionProfile } from "../../../core/permission-profile.ts";
import { sanitizeStatuslineOrder } from "../../../core/tui/statusline/statusline-order.ts";
import {
  readStatuslineSettings,
  type StatuslineSettings,
} from "../../../core/tui/statusline/statusline-state.ts";
import type { SettingsConfig } from "./settings-config.ts";

/** Where a project pins profile settings — the trusted layer that outranks the
 *  global profile the settings editor writes (mirrors core/profile.ts). */
const PROJECT_PROFILE_FILE = `${CONFIG_DIR_NAME}/profile.json`;
const PROJECT_PROFILE_PIN = `${CONFIG_DIR_NAME}/profile`;
const PERMISSION_RULESET_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/iu;
const TOOL_NAME = /^[a-z0-9][a-z0-9_.:-]{0,127}$/iu;

function asSettingsRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function projectProfileDocument(
  cwd: string,
  projectTrusted: boolean,
): Record<string, unknown> | undefined {
  if (!projectTrusted) return undefined;
  try {
    return asSettingsRecord(
      JSON.parse(fs.readFileSync(path.join(cwd, CONFIG_DIR_NAME, "profile.json"), "utf8")),
    );
  } catch {
    return undefined;
  }
}

function projectProfilePin(cwd: string, projectTrusted: boolean): string | undefined {
  if (!projectTrusted) return undefined;
  try {
    const value = fs.readFileSync(path.join(cwd, PROJECT_PROFILE_PIN), "utf8").trim();
    return value === "" ? undefined : value;
  } catch {
    return undefined;
  }
}

function fieldSource(
  field: string,
  global: Readonly<Record<string, unknown>>,
  project: Readonly<Record<string, unknown>> | undefined,
  fallback: "default",
): "default" | "profile" | "project override";
function fieldSource(
  field: string,
  global: Readonly<Record<string, unknown>>,
  project: Readonly<Record<string, unknown>> | undefined,
  fallback: "session default",
): "session default" | "profile" | "project override";
function fieldSource(
  field: string,
  global: Readonly<Record<string, unknown>>,
  project: Readonly<Record<string, unknown>> | undefined,
  fallback: "role defaults",
): "role defaults" | "profile" | "project override";
function fieldSource(
  field: string,
  global: Readonly<Record<string, unknown>>,
  project: Readonly<Record<string, unknown>> | undefined,
  fallback: "default" | "session default" | "role defaults",
): "default" | "session default" | "role defaults" | "profile" | "project override" {
  if (project !== undefined && Object.hasOwn(project, field)) return "project override";
  return Object.hasOwn(global, field) ? "profile" : fallback;
}

function normalizedToolNames(tools: readonly string[]): string[] {
  const names = [...new Set(tools.map((name) => name.trim()).filter((name) => name !== ""))];
  const invalid = names.find((name) => !TOOL_NAME.test(name));
  if (invalid !== undefined) throw new Error(`invalid tool name ${JSON.stringify(invalid)}`);
  return names;
}

/**
 * The project profile's path when its trusted layer pins `statusline.order`.
 * That layer wins in the effective profile, so a global write would change a
 * file the user is not looking at and leave the HUD exactly as it was.
 */
function statuslineOrderPin(cwd: string, projectTrusted: boolean): string | undefined {
  if (!projectTrusted) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(cwd, CONFIG_DIR_NAME, "profile.json"), "utf8"));
  } catch {
    return undefined;
  }
  const block = asSettingsRecord(asSettingsRecord(parsed)?.["statusline"]);
  return Array.isArray(block?.["order"]) ? PROJECT_PROFILE_FILE : undefined;
}

export function createSettingsPermissionsSeam(
  agentDir: string,
  cwd: () => string,
  projectTrusted: () => boolean,
  onNotice: (message: string, level: "info" | "warning" | "error") => void,
  knownTools: () => readonly string[] = () => [],
  onPolicyChanged: (reason: string) => void = () => {},
  onAgentToolsChanged: () => void = () => {},
): NonNullable<SettingsConfig["permissions"]> {
  const options = (): EffectiveProfileOptions => ({
    agentDir,
    cwd: cwd(),
    projectTrusted: projectTrusted(),
  });
  const directory = () =>
    profilePermissionDirectory({
      agentDir,
      profile: resolveProfileName(options()),
    });
  const store = new PermissionRulesetStore({ directory });

  const pinnedBy = (field: string): string | undefined =>
    projectProfileDocument(cwd(), projectTrusted())?.[field] === undefined
      ? undefined
      : PROJECT_PROFILE_FILE;

  const writable = (field: string): boolean => {
    const effective = resolveEffectiveProfileWithWarning(options());
    if (effective.warning !== undefined) {
      onNotice(effective.warning.message, "warning");
      return false;
    }
    const pin = pinnedBy(field);
    if (pin === undefined) return true;
    onNotice(`permission: ${field} is set by ${pin} - edit project settings`, "warning");
    return false;
  };

  const writeProfileField = (field: "permissions" | "tools" | "subagentTools", value: unknown) => {
    if (!writable(field)) return false;
    const name = resolveProfileName(options());
    const current = readProfileDocument(agentDir, name);
    if (current === undefined) {
      onNotice(`permission: profile ${name} is unreadable - repair it in settings`, "error");
      return false;
    }
    const next: Record<string, unknown> = { ...current };
    if (value === undefined) Reflect.deleteProperty(next, field);
    else next[field] = value;
    writeProfileDocument(agentDir, name, next);
    return true;
  };

  return {
    snapshot: () => {
      const currentOptions = options();
      const effective = resolveEffectiveProfileWithWarning(currentOptions);
      const profile = effective.profile.name;
      const global = readProfileDocument(agentDir, profile) ?? {};
      const project = projectProfileDocument(cwd(), projectTrusted());
      const selection = resolvePermissionProfile(currentOptions);
      const agentTools = readProfileToolNames(currentOptions);
      const subagentTools = readSubagentToolNames(currentOptions);
      let profileSource: "global selection" | "project pin" = "global selection";
      if (projectProfilePin(cwd(), projectTrusted()) === profile) profileSource = "project pin";
      return {
        profile,
        profileSource,
        ruleset: selection.ok ? selection.ruleset : "unavailable",
        rulesetSource: fieldSource("permissions", global, project, "default"),
        ...(pinnedBy("permissions") === undefined ? {} : { rulesetPinnedBy: PROJECT_PROFILE_FILE }),
        ...(agentTools === undefined ? {} : { agentTools }),
        agentToolsSource: fieldSource("tools", global, project, "session default"),
        ...(pinnedBy("tools") === undefined ? {} : { agentToolsPinnedBy: PROJECT_PROFILE_FILE }),
        ...(subagentTools === undefined ? {} : { subagentTools }),
        subagentToolsSource: fieldSource("subagentTools", global, project, "role defaults"),
        ...(pinnedBy("subagentTools") === undefined
          ? {}
          : { subagentToolsPinnedBy: PROJECT_PROFILE_FILE }),
        ...(!selection.ok
          ? { policyError: selection.message }
          : effective.warning === undefined
            ? {}
            : { policyError: effective.warning.message }),
      };
    },
    knownTools: () => normalizedToolNames(knownTools()).toSorted(),
    setRuleset: (name) => {
      if (!PERMISSION_RULESET_NAME.test(name)) {
        onNotice("permission: choose a valid policy name", "warning");
        return;
      }
      if (!writeProfileField("permissions", name)) return;
      onPolicyChanged("the active profile permission policy changed");
      onNotice(`permission: agent policy now ${name}`, "info");
    },
    setAgentTools: (tools) => {
      const names = tools === undefined ? undefined : normalizedToolNames(tools);
      if (!writeProfileField("tools", names)) return;
      onAgentToolsChanged();
      onNotice(
        names === undefined
          ? "permission: agent tools now use session defaults"
          : `permission: agent tools limited to ${names.length}`,
        "info",
      );
    },
    setSubagentTools: (tools) => {
      const names = tools === undefined ? undefined : normalizedToolNames(tools);
      if (!writeProfileField("subagentTools", names)) return;
      onNotice(
        names === undefined
          ? "permission: subagent tools now use role defaults"
          : `permission: new subagents limited to ${names.length} tools`,
        "info",
      );
    },
    listRulesets: () => store.list(),
    rules: (name) => store.load(name),
    addRule: (name, rule) => {
      store.append(name, rule);
      onPolicyChanged("a permission rule was added");
    },
    writeRules: (name, rules) => {
      store.write(name, rules);
      onPolicyChanged("permission rules changed");
    },
    onNotice,
  };
}

/**
 * Settings seam over the active profile's `statusline` block: reads the
 * effective block and writes the whitelist back to the active global profile.
 * Writes sanitize the order so unknown ids never reach disk; `onRefresh`
 * repaints the statusline without a session reload when the host can.
 *
 * The editor owns the global layer only. When a trusted project layer pins the
 * order, that pin is what the HUD renders, so the seam reports it and refuses
 * the write instead of editing the global file behind the pin.
 */
export function createSettingsStatuslineSeam(
  agentDir: string,
  cwd: () => string,
  projectTrusted: () => boolean,
  onRefresh?: () => void,
): NonNullable<SettingsConfig["statusline"]> & {
  readonly statuslineSettings: () => StatuslineSettings;
} {
  const options = (): EffectiveProfileOptions => ({
    cwd: cwd(),
    agentDir,
    projectTrusted: projectTrusted(),
  });
  // Resolve the effective-profile options per call so cwd/project trust stay
  // live across the seam's lifetime (mirrors the extension runner's reader).
  const read = (key: string): Readonly<Record<string, unknown>> | undefined =>
    createScopedSettingsReader(options())(key);
  const write: ScopedSettingsUpdater = (key, update) =>
    createScopedSettingsUpdater(options())(key, update);
  return {
    profile: () => resolveProfileName(options()),
    order: () => {
      const block = read("statusline");
      const raw = block?.["order"];
      return Array.isArray(raw) ? (raw as readonly string[]) : [];
    },
    orderPinnedBy: () => statuslineOrderPin(cwd(), projectTrusted()),
    setOrder: (order) => {
      if (statuslineOrderPin(cwd(), projectTrusted()) !== undefined) return;
      write("statusline", (current) => ({ ...current, order: sanitizeStatuslineOrder(order) }));
      onRefresh?.();
    },
    // Live settings snapshot for a fidelity-accurate statusline preview. Reads
    // the same effective block the HUD reads, so the preview matches reality.
    statuslineSettings: () => readStatuslineSettings(read("statusline")),
  };
}
