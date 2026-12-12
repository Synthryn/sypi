// Plugin E2E building blocks (separate from the core harness): a private runtime per plugin, installed
// from the local catalog artifacts over RPC exactly as the Extensions page does, then driven through
// the plugin client. Never touches ~/.sypi. Needs a built dist (`node scripts/build.mjs`) and the
// catalog artifacts (`node scripts/catalog.mjs`, written to .cache/catalog).
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { osEnv, removeOsHome, withProcessEnv } from "../core/lib/osenv.mjs";
import {
  freeLoopbackProvider,
  sleep,
  spawnHelper,
  startRuntime,
  useFakeModel,
} from "../../../scripts/qualify/lib.mjs";

export { sleep, startRuntime };
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const dist = (file) => import(pathToFileURL(join(ROOT, "dist", file)).href);

/** The catalog's package ids (catalog/packages.json), in catalog order. */
export function catalogEntries() {
  return JSON.parse(readFileSync(join(ROOT, "catalog/packages.json"), "utf8")).packages;
}

/** The manifest a plugin ships (plugins/<id>/sypi-plugin.json). */
export const manifestOf = (id) =>
  JSON.parse(readFileSync(join(ROOT, "plugins", id, "sypi-plugin.json"), "utf8"));

/** The packed artifact of a catalog entry: `.cache/catalog` (what `scripts/catalog.mjs` writes), else the plugin's own pack. */
export function artifactOf(entry) {
  const file = `sypi-${entry.id}-${entry.version}.tgz`;
  for (const dir of [join(ROOT, ".cache/catalog"), join(ROOT, "plugins", entry.id)]) {
    const path = join(dir, file);
    if (existsSync(path)) {
      const sha256 = `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
      return { path, sha256 };
    }
  }
  throw new Error(`no artifact ${file} (run node scripts/catalog.mjs)`);
}

/** Like scripts/qualify `connect` (peer + plugin client on the runtime's private socket), against the current dist layout. */
export async function connect(state, { approve = true } = {}) {
  const { connectPrivateLocalService } = await dist("packages/client/src/local-connection.js");
  const { createRemoteProfilePeer } = await dist("packages/client/src/remote-profile-peer.js");
  const { createPluginClient } = await dist("packages/client/src/plugin-client.js");
  const { portableContributionMode } = await dist(
    "packages/protocol/src/plugin-contribution-contract.js",
  );
  const { encodeRpcRequest, parseRpcEnvelope } = await dist(
    "packages/protocol/src/rpc-envelope.js",
  );
  const { replayEventProjection } = await dist("packages/protocol/src/event-projection.js");
  const connection = await connectPrivateLocalService({
    socketPath: join(state, "runtime.sock"),
    credentialPath: join(state, "runtime-user.token"),
    clientInstanceId: "qualify",
  });
  let serial = 0;
  const rpc = async (method, params) => {
    const reply = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `q-${++serial}`, params)),
    );
    if (reply.kind !== "response" || !("result" in reply)) throw new Error(JSON.stringify(reply));
    return reply.result;
  };
  const peer = createRemoteProfilePeer(connection);
  const approvals = [];
  peer.onPluginApproval((approval) => {
    const label = `${approval.selector?.capability} ${approval.selector?.targetId}`;
    approvals.push(label);
    if (approve) peer.decidePluginApproval(approval, "allow-once").catch(() => {});
  });
  const opened = await rpc("client.runtime.open", {});
  const identity = replayEventProjection(new TextEncoder().encode(opened.frame), []).projection
    .identity;
  const plugins = createPluginClient(connection, portableContributionMode);
  // Every profile save asks for a repair: read the registry again, as the app's plugin settle does.
  // Once closed nothing is read again; a read that fails for any other reason while open is kept
  // and reported by close(), never dropped.
  let closed = false;
  let generation = 0;
  let unsubscribe;
  const lost = [];
  const subscribe = async () => {
    const mine = ++generation;
    await unsubscribe?.().catch(() => undefined);
    unsubscribe = undefined;
    for (let delayMs = 250, reads = 1; ; delayMs = Math.min(delayMs * 2, 4000), reads++) {
      if (closed || mine !== generation) return;
      try {
        const stop = await plugins.subscribeContributions(
          { attachmentId: "qualify", identity, afterCursor: "0" },
          () => {},
          (error) => {
            if (closed || mine !== generation) return;
            if (String(error).includes("requires repair")) repair();
            else keep(error);
          },
        );
        if (closed || mine !== generation) await stop().catch(() => undefined);
        else unsubscribe = stop;
        return;
      } catch (error) {
        if (closed || mine !== generation) return;
        // The registry moved under every read: the save that moved it settles, so read again later.
        if (!String(error).includes("kept changing") || reads >= 6) throw error;
        await sleep(delayMs);
      }
    }
  };
  const keep = (error) => {
    if (!closed) lost.push(error);
  };
  const repair = () => void subscribe().catch(keep);
  await subscribe();
  return {
    connection,
    peer,
    plugins,
    rpc,
    approvals,
    profileId: opened.profile.id,
    parseRpcEnvelope,
    /** Closes the connection; resolves to the subscription reads that failed while it was open. */
    async close() {
      closed = true;
      await connection.close?.()?.catch?.(() => undefined);
      return lost;
    },
  };
}

/**
 * A private runtime and a connected client on a fresh home under a short temp prefix (socket paths have a ~104-byte limit).
 * `approve`: allow plugin capability approvals once. `scripts` (the fake model's prompt -> steps table): start the scripted
 * model and sign it in, so `t.say(prompt)` runs real turns.
 */
export async function startHome({ args = [], approve = false, scripts, modelEnv = {} } = {}) {
  const root = mkdtempSync("/private/tmp/pe-");
  const osHome = `${root}-os`;
  const run = await withProcessEnv(osEnv(osHome), () => startRuntime(root, args));
  const stops = [() => run.stop()];
  let closing;
  try {
    const client = await connect(run.state, { approve });
    stops.unshift(() => (closing = client.close()));
    let model;
    if (scripts !== undefined) {
      // Another run can take a port between the probe and the listen: probe again until the model is up.
      for (;;) {
        const provider = await freeLoopbackProvider();
        try {
          const fake = await spawnHelper(
            "fake-model.mjs",
            {
              QUALIFY_SCRIPTS: JSON.stringify(scripts),
              QUALIFY_MODEL_PORT: String(provider.port),
              ...modelEnv,
            },
            "fake model on",
          );
          stops.unshift(() => fake.stop());
          model = { ...provider, log: fake.output };
          break;
        } catch (error) {
          if (!String(error).includes("EADDRINUSE")) throw error;
        }
      }
      await useFakeModel(client, model);
    }
    return {
      root,
      osHome,
      run,
      client,
      model,
      async close() {
        for (const stop of stops) {
          try {
            stop();
          } catch {
            // already closed
          }
        }
        // The runtime flushes state on SIGTERM; removing its tree under it only produces ENOENT noise.
        await sleep(800);
        // Installed packages are read-only: give the tree write bits before it goes.
        spawnSync("chmod", ["-R", "u+w", root]);
        rmSync(root, { recursive: true, force: true });
        removeOsHome(osHome);
        const lost = await closing;
        if (lost.length > 0)
          throw new AggregateError(lost, "the plugin subscription failed while connected");
      },
    };
  } catch (error) {
    for (const stop of stops) stop();
    throw error;
  }
}

/** Reviews and approves one catalog artifact; returns the installed-plugins list. */
export async function installEntry({ plugins }, entry) {
  const { path, sha256 } = artifactOf(entry);
  const review = await plugins.reviewPlugin(path, sha256);
  return plugins.approvePlugin(review.reviewId);
}

/** Polls `read` until it returns something truthy. */
export async function until(what, read, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const value = await read();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}

export const snapshotOf = async ({ plugins }) => await plugins.contributionSnapshot("qualify");

/** Error/refusal notices the host delivered (notification deliveries of severity error or warning). */
export function badNotices(snapshot) {
  return snapshot.snapshot.deliveries
    .map(({ delivery }) => delivery)
    .filter(
      (d) => d.kind === "notification" && (d.severity === "error" || d.severity === "warning"),
    )
    .map((d) => `${d.severity}: ${d.text}`);
}
