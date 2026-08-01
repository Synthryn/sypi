import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { SelectItem } from "@synthryn/sypi-tui";
import {
  activeProfile,
  type FormStep,
  listProfiles,
  type Profile,
  profilePath,
  readProfile,
  runForm,
  setActiveProfile,
  sypiHome,
  writeProfile,
} from "./deps.ts";
import { bundledProfileBody } from "./seeds.ts";
import { pickOverlay, profileFault } from "./profile-board.ts";

// ── create / duplicate / delete ──────────────────────────────────────

/** A profile name is a file name: alphanumeric start, then dot/dash/underscore. */
const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
const PROFILE_NAME_MAX = 48;

/**
 * Why `raw` cannot name a profile, or undefined when it can. Rejects anything
 * that would escape the profiles directory or collide with a profile that
 * already exists — duplicating onto an existing name re-prompts rather than
 * silently overwriting someone's file.
 */
export function profileNameProblem(raw: string, taken: readonly string[]): string | undefined {
  const name = raw.trim();
  if (name === "") return "give it a name";
  if (name.length > PROFILE_NAME_MAX) return `too long — ${PROFILE_NAME_MAX} characters at most`;
  if (!PROFILE_NAME_PATTERN.test(name)) return "letters, digits, dot, dash and underscore only";
  if (name.includes("..")) return "no two dots in a row";
  if (taken.includes(name)) return `"${name}" already exists — pick another name`;
  return undefined;
}

/**
 * Prompt for a new profile name and write it. `from` copies that profile's
 * body (duplicate); absent starts from an empty body, which is every default.
 * Returns the created name, or undefined when the prompt was cancelled.
 */
export async function createProfile(
  ctx: ExtensionCommandContext,
  from?: string,
): Promise<string | undefined> {
  const taken = listProfiles();
  const step: FormStep = {
    kind: "input",
    key: "name",
    title: from === undefined ? "name the new profile" : `duplicate "${from}" as`,
    placeholder: from === undefined ? "a name for this profile" : `${from}-copy`,
    validate: (value) => profileNameProblem(value, taken),
  };
  const result = await runForm(ctx, [step], getSelectListTheme(), "centered");
  if (result.aborted) return undefined;
  const name = (result.values["name"] ?? "").trim();
  if (profileNameProblem(name, taken) !== undefined) return undefined;
  const source = from === undefined ? undefined : readProfile(from);
  if (from !== undefined && source === undefined) {
    ctx.ui.notify(`profile: cannot duplicate "${from}" - ${profileFault(from)}`, "error");
    return undefined;
  }
  const body: Omit<Profile, "name"> = source === undefined ? {} : stripName(source);
  writeProfile({ name, ...body });
  ctx.ui.notify(
    from === undefined
      ? `profile: created "${name}"`
      : `profile: duplicated "${from}" to "${name}"`,
    "info",
  );
  return name;
}

/** A profile body without its file-derived name (the name is the file, never the content). */
function stripName(profile: Profile): Omit<Profile, "name"> {
  const { name: _name, ...body } = profile;
  return body;
}

/**
 * The outcome of a delete: whether the file went, and whether the active
 * profile moved as a result (which the caller must re-apply).
 */
export interface DeleteOutcome {
  readonly deleted: boolean;
  readonly switchedTo?: string;
}

/**
 * Delete a profile, backing the file up first. Two cases have defined answers
 * rather than a crash: the LAST profile is refused (nothing would remain to
 * load), and the ACTIVE profile is allowed but hands the session to the next
 * remaining profile before its file goes.
 */
export async function deleteProfile(
  name: string,
  ctx: ExtensionCommandContext,
): Promise<DeleteOutcome> {
  const names = listProfiles();
  if (!names.includes(name)) {
    ctx.ui.notify(`profile: "${name}" does not exist — nothing to delete`, "warning");
    return { deleted: false };
  }
  const remaining = names.filter((other) => other !== name);
  if (remaining.length === 0) {
    ctx.ui.notify("profile: cannot delete the last profile — create another one first", "warning");
    return { deleted: false };
  }
  const wasActive = name === activeProfile(ctx.cwd);
  const successor = remaining[0];
  const confirmed = await ctx.ui.confirm(
    `Delete profile "${name}"?`,
    wasActive
      ? `It is the active profile, so the session switches to "${successor}" and reloads. The file is first moved to a timestamped .bak sibling — nothing is lost.`
      : `The file is first moved to a timestamped .bak sibling — nothing is lost.`,
  );
  if (!confirmed) return { deleted: false };

  const target = profilePath(name);
  const backup = `${target}.bak-${backupStamp(new Date())}`;
  renameSync(target, backup);
  ctx.ui.notify(`profile: deleted "${name}" — backed up to ${backup}`, "info");
  if (!wasActive || successor === undefined) return { deleted: true };
  // The state still names a profile whose file just went; point it somewhere
  // real before anything reads it again.
  setActiveProfile(successor);
  ctx.ui.notify(`profile: ${successor}`, "info");
  // A project pin outranks state.json, so a pin naming the deleted profile
  // still wins — say so rather than letting the next session fall back silently.
  if (activeProfile(ctx.cwd) === name) {
    ctx.ui.notify(
      `profile: this project still pins "${name}" — edit .sypi/profile to change it`,
      "warning",
    );
  }
  return { deleted: true, switchedTo: successor };
}

// ── reset to defaults ────────────────────────────────────────────────

type ResetDomain = "roster" | "rulesets" | "profile";

function isResetDomain(value: string): value is ResetDomain {
  return value === "roster" || value === "rulesets" || value === "profile";
}

/**
 * On-disk target for a reset domain, mirroring where the roster/ruleset
 * extensions seed their own state (they can't be imported directly).
 * Uses `sypiHome()`, not `stateDir`, so probing never creates the dir.
 */
function resetTarget(domain: ResetDomain, name: string): string {
  switch (domain) {
    case "roster":
      return join(sypiHome(), "subagents", "roster");
    case "rulesets":
      return join(sypiHome(), "permissions");
    case "profile":
      return profilePath(name);
  }
}

function resetLabel(domain: ResetDomain, name: string): string {
  switch (domain) {
    case "roster":
      return "subagent roster";
    case "rulesets":
      return "permission rulesets";
    case "profile":
      return `profile "${name}"`;
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `yyyymmdd-hhmmss` local-time stamp for a `.bak-<stamp>` backup sibling. */
function backupStamp(now: Date): string {
  const date = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `${date}-${time}`;
}

/**
 * Reset one domain: back up its on-disk target (rename, never delete), then
 * restore defaults. Only the profile domain re-seeds immediately (owned
 * here); roster/rulesets wait for their own extension's next session_start.
 */
function resetDomain(
  domain: ResetDomain,
  name: string,
  stamp: string,
  ctx: ExtensionCommandContext,
): boolean {
  const target = resetTarget(domain, name);
  const label = resetLabel(domain, name);
  if (!existsSync(target)) {
    ctx.ui.notify(`reset: ${label} — nothing to reset (already at defaults)`, "info");
    return false;
  }
  const backup = `${target}.bak-${stamp}`;
  renameSync(target, backup);
  if (domain === "profile") {
    // Owned seed: a custom (unseeded) profile resets to an empty body = pure
    // defaults; a bundled one (personal/work or a preset) keeps its baseline.
    writeProfile({ name, ...bundledProfileBody(name) });
    ctx.ui.notify(`reset: ${label} backed up to ${backup} — re-seeded now`, "info");
    return true;
  }
  ctx.ui.notify(`reset: ${label} backed up to ${backup} — /reload to re-seed defaults`, "info");
  return false;
}

/**
 * The "reset to defaults" editor row: pick a domain, confirm, back up +
 * restore. Returns whether the profile JSON was rewritten, so the editor
 * knows to re-apply on close.
 */
export async function resetToDefaults(
  name: string,
  ctx: ExtensionCommandContext,
): Promise<boolean> {
  const items: SelectItem[] = [
    { value: "roster", label: "subagent roster", description: "subagents/roster/*.md" },
    { value: "rulesets", label: "permission rulesets", description: "permissions/*.jsonl" },
    { value: "profile", label: "this profile", description: `profiles/${name}.json` },
    {
      value: "everything",
      label: "everything above",
      description: "roster + rulesets + this profile",
    },
  ];
  const chosen = await pickOverlay(ctx, items, 0);
  if (chosen === undefined) return false;
  let domains: ResetDomain[];
  if (chosen === "everything") domains = ["roster", "rulesets", "profile"];
  else if (isResetDomain(chosen)) domains = [chosen];
  else return false;
  const targets = domains.map((domain) => resetLabel(domain, name)).join(", ");
  const confirmed = await ctx.ui.confirm(
    "Reset to defaults?",
    `This backs up and resets ${targets}. Each target is first moved to a timestamped .bak sibling — nothing is deleted.`,
  );
  if (!confirmed) return false;
  const stamp = backupStamp(new Date());
  let wroteProfile = false;
  for (const domain of domains) {
    wroteProfile = resetDomain(domain, name, stamp, ctx) || wroteProfile;
  }
  return wroteProfile;
}
