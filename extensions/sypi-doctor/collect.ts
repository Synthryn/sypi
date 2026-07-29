/**
 * sypi-doctor/collect — the impure seams `/doctor` reads the real world
 * through, kept out of `probes.ts` so the aggregation stays pure and testable.
 * All three filesystem probes are strictly read-only and bounded: an executable
 * lookup across PATH (no subprocess), a single-file parse check, and a scratch
 * walk with a hard node cap. Nothing is written anywhere.
 */
import { accessSync, constants, existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { activeProfile, listProfiles, profilePath, readProfile } from "../../core/profile.ts";
import { sypiHome, projectSlug, scratchRoot, stateDir, statePath } from "../../core/paths.ts";
import { listRulesets } from "../../core/perm-client.ts";
import { discoverGate } from "../../core/gate.ts";
import {
  DEFAULT_CHEAP_CATALOG,
  readAuthMap,
  recentCheapQueryFailures,
} from "../../core/llm-child.ts";
import { readSandboxConfig, sandboxSupport } from "../../core/sandbox/index.ts";
import type {
  CodegraphSnapshot,
  ConfigResources,
  DoctorSeams,
  ScratchUsage,
  StateHealth,
} from "./probes.ts";

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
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
export function measureScratch(root: string = scratchRoot()): ScratchUsage {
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
  let text: string;
  try {
    text = readFileSync(profilePath(name), "utf8");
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
    return readdirSync(join(sypiHome(), "themes"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -".json".length));
  } catch {
    return undefined;
  }
}

/**
 * Installed sypi extension folder names — the name space the extensions
 * gate validates against. Resolved from this package's own `extensions/` dir.
 * Undefined when unreadable.
 */
export function listInstalledExtensions(): readonly string[] | undefined {
  try {
    const dir = fileURLToPath(new URL("../", import.meta.url));
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "index.ts")))
      .map((entry) => entry.name);
  } catch {
    return undefined;
  }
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
  const path = join(stateDir("codegraph"), `${projectSlug(cwd)}.json`);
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

export function collectConfigResources(): ConfigResources {
  return {
    rulesets: listRulesets(),
    themes: listThemes(),
    extensions: listInstalledExtensions(),
  };
}

/** Gather the live seams for the current working directory. Read-only. */
export function realSeams(cwd: string): DoctorSeams {
  const activeProfileName = activeProfile(cwd);
  const profile = readProfile(activeProfileName);
  return {
    now: () => Date.now(),
    auth: readAuthMap(),
    catalog: DEFAULT_CHEAP_CATALOG,
    cheapFailures: recentCheapQueryFailures(),
    rtkBinary: profile?.rtk?.binary ?? "rtk",
    binaryExists: defaultBinaryExists,
    activeProfile: profile,
    activeProfileName,
    activeProfileRaw: readProfileRaw(activeProfileName),
    profileNames: listProfiles(),
    readProfileByName: readProfile,
    stateHealth: readStateHealth(),
    gate: discoverGate(cwd),
    scratch: measureScratch(),
    configResources: collectConfigResources(),
    codegraph: readCodegraphSnapshot(cwd),
    sandboxSupport: sandboxSupport(process.platform),
    sandboxConfig: readSandboxConfig(cwd),
  };
}
