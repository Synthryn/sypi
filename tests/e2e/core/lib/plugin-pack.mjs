// The product reviews the single .tgz inside a plugin folder; it is gitignored and goes stale when the source changes.
import { execFile } from "node:child_process";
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
import { promisify } from "node:util";
import { connect } from "../../plugins/lib.mjs";

const PLUGINS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../plugins");

// Async throughout: a build runs for seconds, and a blocked event loop freezes every other job's
// screen polling in this process, failing their timing checks.
const run = promisify(execFile);
/** dir -> the check or rebuild under way, so concurrent jobs share one. */
const checked = new Map();

function newest(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return Math.max(0, ...readdirSync(path).map((name) => newest(join(path, name))));
}

async function isStale(dir) {
  const archive = readdirSync(dir).find((name) => name.endsWith(".tgz"));
  // Everything that can feed the build or the archive: src, host-side code, manifests.
  const sources = readdirSync(dir)
    .filter((name) => !["dist", "node_modules", "test"].includes(name) && !name.endsWith(".tgz"))
    .map((name) => join(dir, name));
  if (!archive) return true;
  const path = join(dir, archive);
  // The host reads only a root-level manifest; an archive packed with an older layout is stale whatever its age.
  if (
    !(await run("tar", ["-tzf", path], { encoding: "utf8", maxBuffer: 1 << 26 })).stdout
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
async function withDirLock(dir, fn) {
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
      else await new Promise((done) => setTimeout(done, 100));
    }
  } finally {
    rmSync(mine, { force: true });
  }
  try {
    return await fn();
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
  let done = checked.get(dir);
  if (done === undefined) {
    done = pack(dir);
    checked.set(dir, done);
    done.catch(() => checked.delete(dir));
  }
  return done;
}

async function pack(dir) {
  // Checked only under the lock: a rebuild in another process (the other size's run) adds and removes
  // pnpm temp files here, and walking the folder meanwhile fails on one that vanished.
  await withDirLock(dir, async () => {
    if (!(await isStale(dir))) return;
    try {
      // A plugin's node_modules pins the SyPi SDK archive; after an SDK change the build fails on it until reinstalled.
      await run(
        "pnpm",
        ["install", "--lockfile=false", "--prefer-offline", "--config.strict-dep-builds=false"],
        { cwd: dir },
      );
      await run("pnpm", ["run", "build"], { cwd: dir });
      await run("pnpm", ["run", "pack"], { cwd: dir });
    } catch (error) {
      throw new Error(
        `plugin archive in ${dir} is stale or missing and rebuilding failed; run: (cd ${dir} && pnpm install --lockfile=false && pnpm run build && pnpm run pack)\n${error.message}\n${String(error.stdout ?? "")}\n${String(error.stderr ?? "")}`,
        { cause: error },
      );
    }
  });
}

/** The plugin folder `plugins/<id>`, packed and current. */
export async function packedPluginDir(id) {
  const dir = join(PLUGINS, id);
  await ensurePacked(dir);
  return dir;
}

/**
 * Reviews and approves each repo plugin on the runtime at `state` (its capability approvals stay unanswered).
 * `settings`: package id -> the package settings to save, as Settings > Plugins would.
 */
export async function installPackedPlugins(state, ids, settings = {}) {
  const client = await connect(state, { approve: false });
  let lost;
  try {
    for (const id of ids) {
      const dir = await packedPluginDir(id);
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
    lost = await client.close();
  }
  if (lost.length > 0)
    throw new AggregateError(lost, "the plugin subscription failed while connected");
}
