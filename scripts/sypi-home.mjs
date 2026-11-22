// The one SyPi home (`~/.sypi`, override `SYPI_HOME`) and the one-time, explicit migration of the
// legacy XDG state directory into it. The legacy directory is only ever read.
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

const byName = (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

/** Directories created (mode 0700) under the home. Files inside `state` are 0600. */
export const HOME_DIRECTORIES = [
  "config",
  join("config", "themes"),
  join("config", "prompts"),
  "profiles",
  "plugins",
  "state",
  "logs",
];

const MARKER = ".state-migrated.json";

/** `SYPI_HOME` when absolute, otherwise `~/.sypi`. */
export function resolveHome({ env, home }) {
  const override = env.SYPI_HOME;
  return override && isAbsolute(override) ? override : join(home, ".sypi");
}

/** The pre-home state directory: `$XDG_STATE_HOME/sypi` (absolute only) or `~/.local/state/sypi`. */
export function legacyStateDirectory({ env, home }) {
  const xdg = env.XDG_STATE_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(home, ".local", "state"), "sypi");
}

/** Creates the home layout with mode 0700 (re-applied when it already exists). */
export function ensureHome(homeDirectory) {
  mkdirSync(homeDirectory, { recursive: true, mode: 0o700 });
  chmodSync(homeDirectory, 0o700);
  for (const name of HOME_DIRECTORIES) {
    const path = join(homeDirectory, name);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
  }
}

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function pidAlive(path) {
  try {
    const owner = JSON.parse(readFileSync(path, "utf8"));
    const pid = owner !== null && typeof owner === "object" ? owner.pid : 0;
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // PID reuse and permission failures count as alive, like the runtime's own lease check.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** Runtime-owned transient files that are neither state nor copied. */
const TRANSIENT =
  /(^|\/)(runtime\.sock(\.lock)?|runtime-starting\.pid|runtime-launch\.lock|runtime-[^/]*\.token)$|\.tmp-[0-9a-f]+$|\.reap-/u;

function walk(root, directory, plan) {
  for (const name of readdirSync(directory).toSorted(byName)) {
    const path = join(directory, name);
    const rel = relative(root, path);
    const stat = lstatSync(path);
    if (TRANSIENT.test(rel)) plan.left.push({ path: rel, reason: "runtime transient file" });
    else if (stat.isDirectory()) {
      plan.directories.push(rel);
      walk(root, path, plan);
    } else if (stat.isFile()) plan.files.push({ path: rel, size: stat.size });
    else plan.left.push({ path: rel, reason: "not a regular file or directory" });
  }
}

export function migrationState(homeDirectory) {
  return existsSync(join(homeDirectory, MARKER)) ? "done" : "pending";
}

/**
 * What a migration would copy, without writing anything. Throws while an old runtime owns the
 * legacy directory, or when the target state directory already holds files.
 */
export function planMigration({ legacy, home: homeDirectory }) {
  if (!existsSync(legacy)) return undefined;
  if (!lstatSync(legacy).isDirectory())
    throw new Error(`legacy state path is not a directory: ${legacy}`);
  if (migrationState(homeDirectory) === "done")
    throw new Error(`state already migrated into ${homeDirectory}`);
  for (const lock of [join(legacy, "runtime.sock.lock"), join(legacy, "runtime-starting.pid")])
    if (pidAlive(lock))
      throw new Error(
        `refusing to migrate: a runtime still owns ${legacy} (${lock}); stop it first`,
      );
  const target = join(homeDirectory, "state");
  if (existsSync(target) && readdirSync(target).length > 0)
    throw new Error(`refusing to migrate: ${target} is not empty`);
  const plan = { legacy, target, directories: [], files: [], left: [] };
  walk(legacy, legacy, plan);
  return plan;
}

/** Human-readable preview of a plan: every path that would be copied and every one left. */
export function describePlan(plan) {
  const lines = [`Would copy ${plan.files.length} file(s) from ${plan.legacy} to ${plan.target}:`];
  for (const file of plan.files) lines.push(`  copy  ${file.path} (${file.size} bytes)`);
  for (const left of plan.left) lines.push(`  left  ${left.path} (${left.reason})`);
  lines.push(`The old directory is never modified or deleted.`);
  return lines.join("\n");
}

/** Copies the plan, verifies every file by SHA-256, then records the switch. Returns the report. */
export function applyMigration(plan, homeDirectory) {
  ensureHome(homeDirectory);
  const created = [];
  try {
    for (const directory of plan.directories) {
      const path = join(plan.target, directory);
      mkdirSync(path, { recursive: true, mode: 0o700 });
      chmodSync(path, 0o700);
    }
    for (const file of plan.files) {
      const from = join(plan.legacy, file.path);
      const to = join(plan.target, file.path);
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      copyFileSync(from, to);
      created.push(to);
      chmodSync(to, 0o600);
      if (sha256(from) !== sha256(to)) throw new Error(`verification failed for ${file.path}`);
    }
  } catch (error) {
    // Only files this call created in the new home are removed; the old directory is untouched.
    for (const path of created) rmSync(path, { force: true });
    throw error;
  }
  const report = { copied: plan.files.map((f) => f.path), left: plan.left, source: plan.legacy };
  const fd = openSync(join(homeDirectory, MARKER), "wx", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(report)}\n`);
  } finally {
    closeSync(fd);
  }
  return report;
}
