/**
 * jardopi-doctor/collect — the impure seams `/doctor` reads the real world
 * through, kept out of `probes.ts` so the aggregation stays pure and testable.
 *
 * All three filesystem probes are strictly READ-ONLY and bounded: an executable
 * lookup across PATH (no subprocess), a single-file parse check, and a scratch
 * walk with a hard node cap. `realSeams` wires the rest straight to the core
 * helpers (auth map, cheap-provider catalog, failure ring, profile/gate/scratch
 * locators) — no extension is imported (L1), and nothing is written anywhere.
 */
import { accessSync, constants, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import {
  activeProfile,
  DEFAULT_CHEAP_CATALOG,
  discoverGate,
  listProfiles,
  readAuthMap,
  readProfile,
  recentCheapQueryFailures,
  scratchRoot,
  statePath,
} from "../../core/index.ts";
import type { DoctorSeams, ScratchUsage, StateHealth } from "./probes.ts";

/** True when `path` exists and is executable. */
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
 * Parse health of a JSON state file: `absent` when the file is missing (a first
 * run, not a fault), `corrupt` when present but unparseable, else `ok`. Never
 * throws and never rewrites — this is the read-only counterpart to core's
 * silent-self-heal recovery, so /doctor can name a corruption the runtime hides.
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
 * session subdirectories. Bounded by {@link SCRATCH_NODE_CAP}; when the cap is
 * hit the returned size is a floor (`truncated: true`). Symlinks are never
 * followed (lstat), so the walk can never escape the scratch root, and any
 * unreadable/vanished entry is skipped rather than thrown.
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
 * Gather the live seams for the current working directory. Reads only: Pi's
 * auth store, the active profile (for the rtk binary name and MCP map), the
 * on-disk profile list, state.json parse health, the discovered gate, the
 * scratch tree size, and the in-process cheapQuery failure ring.
 */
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
    profileNames: listProfiles(),
    readProfileByName: readProfile,
    stateHealth: readStateHealth(),
    gate: discoverGate(cwd),
    scratch: measureScratch(),
  };
}
