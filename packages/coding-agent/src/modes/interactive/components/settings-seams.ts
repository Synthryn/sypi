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
  resolveProfileName,
  type EffectiveProfileOptions,
  type ScopedSettingsUpdater,
} from "../../../core/profile.ts";
import { sanitizeStatuslineOrder } from "../../../core/tui/statusline/statusline-order.ts";
import {
  readStatuslineSettings,
  type StatuslineSettings,
} from "../../../core/tui/statusline/statusline-state.ts";
import type { SettingsConfig } from "./settings-config.ts";

/** Where a project pins profile settings — the trusted layer that outranks the
 *  global profile the settings editor writes (mirrors core/profile.ts). */
const PROJECT_PROFILE_FILE = `${CONFIG_DIR_NAME}/profile.json`;

function asSettingsRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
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
): NonNullable<SettingsConfig["permissions"]> {
  const directory = () =>
    profilePermissionDirectory({
      agentDir,
      profile: resolveProfileName({
        cwd: cwd(),
        agentDir,
        projectTrusted: projectTrusted(),
      }),
    });
  const store = new PermissionRulesetStore({ directory });
  return {
    listRulesets: () => store.list(),
    rules: (name) => store.load(name),
    addRule: (name, rule) => {
      fs.mkdirSync(directory(), { recursive: true, mode: 0o700 });
      store.append(name, rule);
    },
    writeRules: (name, rules) => store.write(name, rules),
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
