// The product reviews the single .tgz inside a plugin folder; it is gitignored and goes stale when the source changes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

/** Rebuild and pack a plugin folder once per run when its archive is missing or older than its sources. */
export function ensurePacked(dir) {
  if (checked.has(dir)) return;
  checked.add(dir);
  const archive = readdirSync(dir).find((name) => name.endsWith(".tgz"));
  // Everything that can feed the build or the archive: src, host-side code, manifests.
  const sources = readdirSync(dir)
    .filter((name) => !["dist", "node_modules", "test"].includes(name) && !name.endsWith(".tgz"))
    .map((name) => join(dir, name));
  const stale =
    !archive || newest(join(dir, archive)) < Math.max(...sources.filter(existsSync).map(newest));
  if (!stale) return;
  try {
    // A plugin's node_modules pins the SyPi SDK archive; after an SDK change the build fails on it until reinstalled.
    execFileSync(
      "pnpm",
      ["install", "--lockfile=false", "--prefer-offline", "--config.strict-dep-builds=false"],
      {
        cwd: dir,
        stdio: "pipe",
      },
    );
    execFileSync("pnpm", ["run", "build"], { cwd: dir, stdio: "pipe" });
    execFileSync("pnpm", ["run", "pack"], { cwd: dir, stdio: "pipe" });
  } catch (error) {
    throw new Error(
      `plugin archive in ${dir} is stale or missing and rebuilding failed; run: (cd ${dir} && pnpm install --lockfile=false && pnpm run build && pnpm run pack)\n${error.stderr ?? error.message}`,
      { cause: error },
    );
  }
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
