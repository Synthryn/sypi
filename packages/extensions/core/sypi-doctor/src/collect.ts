/**
 * Impure seams used by `/doctor` to read the filesystem.
 *
 * The probes stay separate from `probes.ts`, so aggregation remains pure and
 * testable. Filesystem reads are bounded and read-only. PATH lookup starts no
 * subprocess, parse checks read one file, and scratch walks use a node cap.
 */
import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CHEAP_CATALOG,
  activeSubagentRouting,
  discoverGate,
  getAgentDir,
  inspectAgentRoster,
  loadAllSubagentDefinitions,
  profileDiagnostics,
  projectSlug,
  readAuthStore,
  recentCheapQueryFailures,
  resolveActiveProfileName,
  resolveSpawnDef,
  readSubagentAuthMap,
  resolveConfig,
  sandboxSupport,
  statePath,
  VERSION,
  type Profile,
  type SandboxResolution,
} from "@synthryn/sypi-coding-agent/extension-api";
import type {
  CodegraphSnapshot,
  DoctorSeams,
  RosterSnapshot,
  ScratchUsage,
  StateHealth,
} from "./probes.ts";
import { readTerminalEnvironment } from "./probes-environment.ts";

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

function profileFile(name: string): string | undefined {
  return PROFILE_NAME_PATTERN.test(name)
    ? join(getAgentDir(), "profiles", `${name}.json`)
    : undefined;
}

/** Read profile bytes without `stateDir()`, which creates absent directories. */
function readProfileReadOnly(name: string): Profile | undefined {
  const raw = readProfileRaw(name);
  if (raw === undefined) return undefined;
  const diagnostics = profileDiagnostics(raw, "profile");
  if (diagnostics.some((diagnostic) => diagnostic.issue !== "unknown")) return undefined;
  const body = { ...raw };
  delete body["$schema"];
  return { name, ...(body as Omit<Profile, "name">) };
}

function listProfilesReadOnly(): string[] {
  try {
    return readdirSync(join(getAgentDir(), "profiles"))
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .filter((name) => PROFILE_NAME_PATTERN.test(name))
      .toSorted();
  } catch {
    return [];
  }
}

function listRulesetsReadOnly(): string[] {
  try {
    return readdirSync(join(getAgentDir(), "permissions"))
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => name.slice(0, -".jsonl".length))
      .filter((name) => PROFILE_NAME_PATTERN.test(name))
      .toSorted();
  } catch {
    return [];
  }
}

function sandboxResolution(profile: Profile | undefined): SandboxResolution {
  const raw = (profile as { sandbox?: unknown } | undefined)?.sandbox;
  if (raw === undefined) return { kind: "off" };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "invalid", config: { mode: "shadow", approval: "never", trustedFolders: [] } };
  }
  const record = raw as Record<string, unknown>;
  const validMode =
    record["mode"] === undefined || ["off", "shadow", "enforce"].includes(record["mode"] as string);
  const validApproval =
    record["approval"] === undefined ||
    ["never", "on-request", "untrusted"].includes(record["approval"] as string);
  const validFolders =
    record["trustedFolders"] === undefined ||
    (Array.isArray(record["trustedFolders"]) &&
      record["trustedFolders"].every((item) => typeof item === "string"));
  if (!validMode || !validApproval || !validFolders) {
    return { kind: "invalid", config: { mode: "shadow", approval: "never", trustedFolders: [] } };
  }
  return resolveConfig(
    record as {
      mode?: "off" | "shadow" | "enforce";
      approval?: "never" | "on-request" | "untrusted";
      trustedFolders?: string[];
    },
  );
}

/**
 * True when `binary` resolves to an executable: a path with a directory
 * component is checked directly, a bare name is searched across PATH. Pure
 * filesystem probe — no subprocess — so it is deterministic and instant.
 */
export function defaultBinaryExists(binary: string): boolean {
  if (binary === "") return false;
  if (basename(binary) !== binary) return isExecutable(binary);
  const dirs = (process.env["PATH"] ?? "").split(delimiter);
  return dirs.some((dir) => dir !== "" && isExecutable(join(dir, binary)));
}

/**
 * Parse health of a JSON state file: `absent` when the file is missing (a
 * first run, not a fault), `corrupt` when present but unparseable, else `ok`.
 * Never throws or rewrites — it only names a corruption the runtime masks.
 */
export function readStateHealth(path: string = statePath()): StateHealth {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    return "corrupt";
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? "ok" : "corrupt";
  } catch {
    return "corrupt";
  }
}

/** Cap on directory entries visited, so a pathological scratch tree stays bounded. */
const SCRATCH_NODE_CAP = 100_000;

/**
 * Sum the byte size of the per-session scratch tree and count its direct
 * session subdirectories. Bounded by {@link SCRATCH_NODE_CAP} (size becomes a
 * floor past that); symlinks are never followed, so the walk can't escape the root.
 */
export function measureScratch(root: string = join(getAgentDir(), "scratch")): ScratchUsage {
  let bytes = 0;
  let visited = 0;
  let truncated = false;
  let topEntries: string[];
  try {
    topEntries = readdirSync(root);
  } catch {
    return { bytes: 0, sessions: 0, truncated: false };
  }
  let sessions = 0;
  const stack: string[] = [];
  for (const name of topEntries) {
    const full = join(root, name);
    try {
      if (lstatSync(full).isDirectory()) {
        sessions += 1;
        stack.push(full);
      }
    } catch {
      // vanished/unreadable top-level entry — skip
    }
  }
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (visited >= SCRATCH_NODE_CAP) {
        truncated = true;
        break;
      }
      visited += 1;
      const full = join(dir, name);
      try {
        const stat = lstatSync(full);
        if (stat.isDirectory()) stack.push(full);
        else if (stat.isFile()) bytes += stat.size;
      } catch {
        // vanished/unreadable entry — skip
      }
    }
    if (truncated) break;
  }
  return { bytes, sessions, truncated };
}

/**
 * Raw parsed JSON of a profile file, for config validation. Undefined when
 * missing/unparseable/not-an-object. Unlike {@link readProfile} it applies no
 * schema, so a bad value in a permissive block still parses and stays visible.
 */
export function readProfileRaw(name: string): Record<string, unknown> | undefined {
  const path = profileFile(name);
  if (path === undefined) return undefined;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Theme names on disk (`sypi/themes/<name>.json`). Undefined when the dir is
 * absent/unreadable so the config probe skips the theme dangling-ref check
 * rather than false-positive. Never creates the dir (read-only).
 */
export function listThemes(): readonly string[] | undefined {
  try {
    return readdirSync(join(getAgentDir(), "themes"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -".json".length));
  } catch {
    return undefined;
  }
}

/**
 * Installed sypi extension package names — the name space the extensions
 * gate validates against. Resolved from the extension collection this package
 * belongs to. In a checkout the collection is the workspace home two levels
 * above this module (`packages/extensions/`) with the `core/` and `optional/`
 * tiers holding one package per child; in an installed extensions dir the
 * siblings sit flat beside this package. Undefined when unreadable.
 */
export function listInstalledExtensions(): readonly string[] | undefined {
  const names = new Set<string>();
  const tierDirs = ["core", "optional"] as const;
  const take = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && existsSync(join(dir, entry.name, "package.json"))) {
        names.add(entry.name);
      }
    }
  };
  // Installed layout: siblings flat in the scope dir next to this package.
  take(fileURLToPath(new URL("../../", import.meta.url)));
  // Tiered checkout layout: the collection home (`packages/extensions/`) holds
  // the `core/` and `optional/` tiers one package per child.
  const collection = fileURLToPath(new URL("../../../", import.meta.url));
  for (const tier of tierDirs) take(join(collection, tier));
  if (names.size === 0) return undefined;
  return [...names].toSorted((a, b) => a.localeCompare(b));
}

const EMPTY_CODEGRAPH_SNAPSHOT: CodegraphSnapshot = {
  present: false,
  builtAt: 0,
  files: 0,
  defs: 0,
  refs: 0,
};

/**
 * Read the persisted codegraph index snapshot directly off disk, at the same
 * path sypi-codegraph itself uses (never imports that extension, only the
 * shared `core/paths` convention). Any read/shape failure yields "not present".
 */
export function readCodegraphSnapshot(cwd: string): CodegraphSnapshot {
  const path = join(getAgentDir(), "codegraph", `${projectSlug(cwd)}.json`);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return EMPTY_CODEGRAPH_SNAPSHOT;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      Array.isArray((parsed as Record<string, unknown>)["defs"]) &&
      Array.isArray((parsed as Record<string, unknown>)["refs"]) &&
      Array.isArray((parsed as Record<string, unknown>)["files"]) &&
      typeof (parsed as Record<string, unknown>)["builtAt"] === "number"
    ) {
      const record = parsed as {
        defs: unknown[];
        refs: unknown[];
        files: unknown[];
        builtAt: number;
      };
      return {
        present: true,
        builtAt: record.builtAt,
        files: record.files.length,
        defs: record.defs.length,
        refs: record.refs.length,
      };
    }
  } catch {
    // fall through to "not present"
  }
  return EMPTY_CODEGRAPH_SNAPSHOT;
}

/**
 * Read-only roster/tool inspection. This reuses roster lint without seeding,
 * writing, or changing agent routing, so `/doctor` only reports bad names.
 */
export function inspectRoster(
  activeProfileName: string,
  profileNames: readonly string[],
  toolNames: readonly string[] | undefined,
  cwd = process.cwd(),
): RosterSnapshot {
  const roster = inspectAgentRoster({
    activeProfile: activeProfileName,
    profileNames,
    ...(toolNames === undefined ? {} : { toolNames }),
  });
  const launchIssues: string[] = [];
  try {
    const definitions = loadAllSubagentDefinitions(cwd, false);
    const auth = readSubagentAuthMap();
    const routing = activeSubagentRouting(cwd, false);
    for (const [name, definition] of definitions) {
      try {
        const resolved = resolveSpawnDef(definition, {
          auth,
          routing,
          sessionProvider: "",
        });
        if (typeof resolved === "string") launchIssues.push(`launch: ${name} — ${resolved}`);
      } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : String(error);
        launchIssues.push(`launch: ${name} — ${detail}`);
      }
    }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    launchIssues.push(`launch: roster resolution failed — ${detail}`);
  }
  return { ...roster, toolNames, launchChecked: true, launchIssues: launchIssues.toSorted() };
}

/** Gather the live seams for the current working directory. Read-only. */
export function realSeams(
  cwd: string,
  toolNames?: readonly string[],
  promptCacheAudit?: DoctorSeams["promptCacheAudit"],
): DoctorSeams {
  const activeProfileName = resolveActiveProfileName(cwd);
  const profile = readProfileReadOnly(activeProfileName);
  const profileNames = listProfilesReadOnly();
  const extensions = listInstalledExtensions();
  // One read: health and credentials have to describe the same bytes.
  const authStore = readAuthStore();
  return {
    now: () => Date.now(),
    auth: authStore.auth,
    authHealth: authStore.health,
    catalog: DEFAULT_CHEAP_CATALOG,
    cheapFailures: recentCheapQueryFailures(),
    rtkBinary: profile?.rtk?.binary ?? "rtk",
    binaryExists: defaultBinaryExists,
    activeProfile: profile,
    activeProfileName,
    activeProfileRaw: readProfileRaw(activeProfileName),
    profileNames,
    readProfileByName: readProfileReadOnly,
    stateHealth: readStateHealth(),
    gate: discoverGate(cwd),
    scratch: measureScratch(),
    configResources: {
      rulesets: listRulesetsReadOnly(),
      themes: listThemes(),
      extensions,
    },
    codegraph: readCodegraphSnapshot(cwd),
    sandboxSupport: sandboxSupport(process.platform),
    sandboxConfig: sandboxResolution(profile),
    runtime: {
      identity: "sypi",
      version: VERSION,
      cwd,
      activeProfile: activeProfileName,
      statePath: statePath(),
    },
    extensionNames: extensions,
    roster: inspectRoster(activeProfileName, profileNames, toolNames, cwd),
    terminal: readTerminalEnvironment(),
    ...(promptCacheAudit === undefined ? {} : { promptCacheAudit }),
  };
}
