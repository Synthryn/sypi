// The product reviews the single .tgz inside a plugin folder; it is gitignored and goes stale when the source changes.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  linkSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "../../plugins/lib.mjs";

const PLUGINS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../plugins");

const checked = new Set();

function newest(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(0, ...readdirSync(path).map((name) => newest(join(path, name))));
}

function isStale(dir) {
  const archive = readdirSync(dir).find((name) => name.endsWith(".tgz"));
  // Everything that can feed the build or the archive: src, host-side code, manifests.
  const sources = readdirSync(dir)
    .filter((name) => !["dist", "node_modules", "test"].includes(name) && !name.endsWith(".tgz"))
    .map((name) => join(dir, name));
  if (!archive) return true;
  const path = join(dir, archive);
  // The host reads only a root-level manifest; an archive packed with an older layout is stale whatever its age.
  if (
    !execFileSync("tar", ["-tzf", path], { encoding: "utf8" })
      .split("\n")
      .includes("plugin-manifest.json")
  )
    return true;
  return newest(path) < Math.max(...sources.filter(existsSync).map(newest));
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Runs `fn` holding a cross-process lock for `dir`: install/build/pack rewrite node_modules and dist, so they must not overlap. */
function withDirLock(dir, fn) {
  const lock = join(
    tmpdir(),
    `sypi-e2e-pack-${createHash("sha256").update(dir).digest("hex").slice(0, 16)}.lock`,
  );
  const mine = `${lock}.${String(process.pid)}.${randomBytes(4).toString("hex")}`;
  // The pid is written before the lock exists: linkSync publishes it whole or not at all.
  writeFileSync(mine, String(process.pid));
  try {
    for (;;) {
      try {
        linkSync(mine, lock);
        break;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      const owner = ownerOf(lock);
      if (owner !== undefined && !alive(owner)) reap(lock, owner);
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  } finally {
    rmSync(mine, { force: true });
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

const ownerOf = (lock) => {
  try {
    return Number(readFileSync(lock, "utf8"));
  } catch {
    return undefined; // released meanwhile
  }
};

/**
 * Removes the lock a dead `owner` left. Two waiters may both have seen it: the slower one's rename
 * would take the lock the faster one has since acquired, so it checks what it moved and puts a live lock back.
 */
function reap(lock, owner) {
  const trash = `${lock}.reap.${String(process.pid)}.${randomBytes(4).toString("hex")}`;
  try {
    renameSync(lock, trash);
  } catch {
    return; // someone else reaped it
  }
  if (ownerOf(trash) === owner) rmSync(trash, { force: true });
  else
    try {
      linkSync(trash, lock);
      rmSync(trash, { force: true });
    } catch {
      rmSync(trash, { force: true });
    }
}

/** Rebuild and pack a plugin folder once per run when its archive is missing or older than its sources. */
export function ensurePacked(dir) {
  if (checked.has(dir)) return;
  if (!isStale(dir)) {
    checked.add(dir);
    return;
  }
  withDirLock(dir, () => {
    // Another job or process may have rebuilt it while this one waited.
    if (!isStale(dir)) return;
    try {
      // A plugin's node_modules pins the SyPi SDK archive; after an SDK change the build fails on it until reinstalled.
      execFileSync(
        "pnpm",
        ["install", "--lockfile=false", "--prefer-offline", "--config.strict-dep-builds=false"],
        { cwd: dir, stdio: "pipe" },
      );
      execFileSync("pnpm", ["run", "build"], { cwd: dir, stdio: "pipe" });
      execFileSync("pnpm", ["run", "pack"], { cwd: dir, stdio: "pipe" });
    } catch (error) {
      throw new Error(
        `plugin archive in ${dir} is stale or missing and rebuilding failed; run: (cd ${dir} && pnpm install --lockfile=false && pnpm run build && pnpm run pack)\n${error.message}\n${String(error.stdout ?? "")}\n${String(error.stderr ?? "")}`,
        { cause: error },
      );
    }
  });
  checked.add(dir);
}

/** The plugin folder `plugins/<id>`, packed and current. */
export function packedPluginDir(id) {
  const dir = join(PLUGINS, id);
  ensurePacked(dir);
  return dir;
}

/**
 * Reviews and approves each repo plugin on the runtime at `state` (its capability approvals stay unanswered).
 * `settings`: package id -> the package settings to save, as Settings > Plugins would.
 */
export async function installPackedPlugins(state, ids, settings = {}) {
  const client = await connect(state, { approve: false });
  try {
    for (const id of ids) {
      const dir = packedPluginDir(id);
      const path = join(
        dir,
        readdirSync(dir).find((name) => name.endsWith(".tgz")),
      );
      const sha256 = `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
      const review = await client.plugins.reviewPlugin(path, sha256);
      await client.plugins.approvePlugin(review.reviewId);
    }
    const { peer, profileId } = client;
    for (const [packageId, value] of Object.entries(settings)) {
      await peer.openProfileEditor(profileId);
      const guard = peer.getProfileEditorState(profileId)?.guard;
      await peer.setPluginSettings(
        profileId,
        [{ origin: `local:sypi-${packageId}`, packageId, value }],
        guard,
      );
      await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    }
  } finally {
    // A failed review closed the connection already; its error, not this one, is the news.
    await client.connection.close?.()?.catch?.(() => undefined);
  }
}
