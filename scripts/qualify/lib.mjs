// Deterministic building blocks for headless end-to-end qualification: a private runtime, RPC-level
// setup (model, plugin install, auto-approval), scripted fakes, and virtual-Kitty captures taken only
// at checkpoints. Needs `pnpm run build`; never touches ~/.sypi (every run gets its own home).
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { fork, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dist = (file) => import(pathToFileURL(join(ROOT, "dist", file)).href);
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** The responsive matrix a scenario captures its main surfaces at: desktop, small terminal, landscape and portrait phones. */
export const SIZES = {
  "150x44": { cols: 150, rows: 44 },
  "80x24": { cols: 80, rows: 24 },
  "60x40": { cols: 60, rows: 40 },
  "45x60": { cols: 45, rows: 60 },
  "40x60": { cols: 40, rows: 60 },
};
const SHOT = join(homedir(), ".omp/agent/skills/virtual-kitty-shot");
/** Environment a headless client run gets: no inherited colour switches, no host credentials. */
const CLEAN = new Set(["NO_COLOR", "CI", "FORCE_COLOR"]);
const cleanEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !CLEAN.has(name)));

/**
 * Settings of a headless capture. A capture waits for a quiet screen, and anything that redraws on a
 * timer (the intent spinner, the running time in the agents tray) keeps it from ever settling.
 */
export const CAPTURE_SETTINGS =
  '[onboarding]\ndone = true\n[intent]\nspinner = ""\n[subagents]\nshowElapsed = false\ntickMs = 60000\n';

/** A private home with onboarding switched off, a workspace, and the runtime serving them (`extraArgs`: runtime flags such as `--allow-files .`). */
export async function startRuntime(root, extraArgs = []) {
  // Installed packages are read-only, so a previous run's tree needs write bits before it can go.
  spawnSync("chmod", ["-R", "u+w", root]);
  rmSync(root, { recursive: true, force: true });
  const home = join(root, "home");
  const state = join(home, "state");
  const workspace = join(root, "ws");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(home, "config", "settings.toml"), CAPTURE_SETTINGS);
  const cwd = realpathSync(workspace);
  const env = { ...cleanEnv(), SYPI_HOME: home, SYPI_CREDENTIAL_STORE: "file" };
  const launch = async () => {
    const child = fork(
      join(ROOT, "dist/packages/runtime/src/main.js"),
      ["--state-directory", state, "--workspace", cwd, "--tool-heartbeat-ms", "2000", ...extraArgs],
      { stdio: ["ignore", "ignore", "inherit", "ipc"], execArgv: [], env },
    );
    const [message] = await Promise.race([
      once(child, "message"),
      once(child, "close").then(() => []),
    ]);
    if (message?.kind !== "runtime-ready")
      throw new Error(
        message === undefined ? "runtime exited during startup" : JSON.stringify(message),
      );
    return child;
  };
  let child = await launch();
  const run = {
    home,
    state,
    workspace: cwd,
    env,
    stop: () => child.kill("SIGTERM"),
    /** Stops the runtime and starts it again on the same state, as after a crash; reconnect afterwards. */
    async restart() {
      const closed = new Promise((done) => child.once("close", done));
      child.kill("SIGKILL");
      await closed;
      child = await launch();
    },
  };
  return run;
}

/** Peer + plugin client on the runtime's private socket; every plugin approval is allowed once unless `approve` is false. */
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
    // A capture of the approval dock leaves the answer to the client on screen.
    if (!approve) return;
    const label = `${approval.selector?.capability} ${approval.selector?.targetId}`;
    const t0 = Date.now();
    approvals.push(`seen ${t0} ${label}`);
    // A client attached for a capture may answer first; a lost race is not a failure.
    peer
      .decidePluginApproval(approval, "allow-once")
      .then(() => approvals.push(`allowed ${label} in ${Date.now() - t0} ms`))
      .catch((error) =>
        approvals.push(`lost ${label} after ${Date.now() - t0} ms: ${error.message}`),
      );
  });
  const opened = await rpc("client.runtime.open", {});
  const identity = replayEventProjection(new TextEncoder().encode(opened.frame), []).projection
    .identity;
  const plugins = createPluginClient(connection, portableContributionMode);
  // A scenario that publishes many panel revisions outruns the subscription, which then asks to be repaired: subscribe again.
  const subscribe = () =>
    plugins.subscribeContributions(
      { attachmentId: "qualify", identity, afterCursor: "0" },
      () => {},
      (error) => {
        if (!String(error).includes("requires repair")) throw error;
        void subscribe();
      },
    );
  await subscribe();
  return {
    connection,
    peer,
    plugins,
    rpc,
    approvals,
    profileId: opened.profile.id,
    parseRpcEnvelope,
  };
}

/** A free loopback port for the fake model: other runs hold the built-in local providers' own ports. */
export async function freeLoopbackProvider() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return { provider: "lm-studio", port };
}

/** Signs the keyless local provider in with `fake-model` and makes it the profile's model. */
export async function useFakeModel({ peer, profileId }, model) {
  await peer.providerAuth({
    action: "api-key",
    account: {
      provider: model.provider,
      accountId: "qualify",
      model: "fake-model",
      optionsJson: JSON.stringify({
        "chat-completions": {
          service: "local",
          local: {
            endpoint: `http://127.0.0.1:${model.port}/v1/chat/completions`,
            capabilities: "functions",
            responseMode: "sse",
            usage: true,
          },
        },
      }),
    },
    apiKey: "",
  });
  const binding = (await peer.listProviderBindings()).find((entry) => entry.model === "fake-model");
  if (binding === undefined) throw new Error("the runtime lists no fake-model binding");
  await peer.loadDraft(profileId);
  await peer.selectProviderBinding(profileId, binding.credentialReference, binding.modelReference);
  const saved = await peer.saveDraft(profileId);
  if (saved.status !== "saved") throw new Error(`profile not saved: ${JSON.stringify(saved)}`);
}

/** Allows every waiting file approval once, until the returned function is called. */
export function autoApprove({ peer }) {
  const stop = new AbortController();
  void (async () => {
    while (!stop.signal.aborted) {
      try {
        const { pendingApproval } = await peer.openWorkspace();
        if (pendingApproval !== undefined) await peer.decideApproval(pendingApproval, "allow-once");
      } catch {
        // A decision the capture client made first, or a turn that just ended.
      }
      await sleep(300);
    }
  })();
  return () => stop.abort();
}

/** Reviews and approves a packed plugin (`pnpm run pack` in its directory) for this runtime. */
export async function installPlugin({ plugins }, name) {
  const dir = join(ROOT, "plugins", name);
  const version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  const artifact = join(dir, `sypi-${name}-${version}.tgz`);
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const review = await plugins.reviewPlugin(artifact, digest);
  await plugins.approvePlugin(review.reviewId);
}

/** Spawns a helper process and resolves once it prints `ready` on stderr. */
export async function spawnHelper(file, env, ready, args = []) {
  const child = spawn(process.execPath, [...args, join(ROOT, "scripts/qualify", file)], {
    env: { ...process.env, ...env },
    // The stdin pipe is the helper's lifeline: it exits when this process dies, however it dies.
    stdio: ["pipe", "ignore", "pipe"],
  });
  let output = "";
  const gone = new Promise((done) => child.once("exit", done));
  await new Promise((done, fail) => {
    child.stderr.on("data", (part) => {
      output += part;
      if (output.includes(ready)) done();
    });
    child.once("close", () => fail(new Error(`${file} exited: ${output}`)));
  });
  return {
    output: () => output,
    /** Resolves once the helper has really exited (SIGKILL after 3 s). */
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
      await gone;
      clearTimeout(kill);
    },
  };
}

/**
 * One headless screenshot of a client attached to the runtime. `keys` are typed at the PTY (see the
 * virtual-kitty-shot skill); the screen is captured when it has been quiet for `settle` seconds.
 */
export function capture(
  run,
  png,
  {
    keys = [],
    settle = 4,
    cols = 130,
    rows = 40,
    timeout = 120,
    cellsOnly = false,
    args: clientArgs = [],
    home,
  } = {},
) {
  // `home`: a private home of its own (onboarding off), so the client starts a runtime itself, as the fixture scenarios need.
  if (home !== undefined) {
    spawnSync("chmod", ["-R", "u+w", home]);
    rmSync(home, { recursive: true, force: true });
    mkdirSync(join(home, "config"), { recursive: true });
    writeFileSync(join(home, "config", "settings.toml"), CAPTURE_SETTINGS);
  }
  const env = {
    ...run.env,
    ...(home === undefined ? {} : { SYPI_HOME: home }),
    XDG_STATE_HOME: join(home ?? run.home, "xdg"),
  };
  const pairs = Object.entries({
    SYPI_HOME: env.SYPI_HOME,
    SYPI_CREDENTIAL_STORE: "file",
    XDG_STATE_HOME: env.XDG_STATE_HOME,
    PATH: dirname(process.execPath) + ":/usr/bin:/bin",
  });
  const args = [
    join(SHOT, "scripts/vkshot.py"),
    "--out",
    png,
    "--cols",
    String(cols),
    "--rows",
    String(rows),
    "--settle",
    String(settle),
    "--timeout",
    String(timeout),
    "--cwd",
    run.workspace,
    ...pairs.flatMap(([key, value]) => ["--env", `${key}=${value}`]),
    ...(cellsOnly ? ["--cells-only"] : []),
    ...keys.flatMap((key) => ["--key", key]),
    "--",
    process.execPath,
    join(ROOT, "scripts/start.mjs"),
    ...clientArgs,
  ];
  const done = spawnSync(join(SHOT, ".venv/bin/python"), args, {
    env: cleanEnv(),
    encoding: "utf8",
  });
  return done.stdout.trim().split("\n").at(-1) ?? done.stderr;
}

// A submission id is its sequence id, and an id the state directory has seen is replayed, not run: so ids are unique per process, as a real client's are.
const RUN = randomUUID();
let submissions = 0;
/** Invokes a plugin slash command as the client does (`/name text`); returns its operation id. */
export async function pluginCommand({ plugins, profileId }, name, text) {
  const snapshot = await plugins.contributionSnapshot("qualify");
  const record = snapshot.snapshot.records.find(
    (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === name,
  );
  if (record === undefined) throw new Error(`the plugin declares no /${name} command`);
  const admitted = await plugins.invokePluginCommand({
    attachmentId: "qualify",
    command: { registrationId: record.registrationId, expectedRevision: record.revision },
    profileId,
    expectedConfigRevision: snapshot.snapshot.configRevision,
    submissionId: `qualify-${RUN}-${++submissions}`,
    arguments: text === undefined ? null : { text },
  });
  // The command presents a new view revision; acting on an older one would press a handle it supersedes.
  const seen = new Set(snapshot.viewBindings.map((binding) => binding.scope.viewRevision));
  await until(`/${name} to present its view`, async () =>
    (await plugins.contributionSnapshot("qualify")).viewBindings.some(
      (binding) => !seen.has(binding.scope.viewRevision),
    ),
  );
  return admitted.operationId;
}

/** The newest view binding for `viewId` offering an action whose node id matches `pattern`. */
export async function findAction({ plugins }, viewId, pattern) {
  const { viewBindings } = await plugins.contributionSnapshot("qualify");
  for (const binding of viewBindings
    .filter((entry) => entry.scope.viewId === viewId)
    .toReversed()) {
    const action = binding.actions.find((entry) => pattern.test(entry.nodeId));
    if (action !== undefined) return { binding, nodeId: action.nodeId, handle: action.handle };
  }
  return undefined;
}

/** Presses a button or enters text in a plugin view, exactly as the client's view action does. */
export async function viewAction({ rpc }, found, value) {
  const { binding, nodeId, handle } = found;
  // The raw call keeps the runtime's error text, which the typed client reduces to "invalid contract".
  await rpc("client.view.action", {
    attachmentId: "qualify",
    target: binding.target,
    execution: binding.execution,
    scope: binding.scope,
    nodeId,
    ...handle,
    value,
  });
}

/** Submits one user message; `ended` settles when the turn ends. */
export async function startMessage({ connection, rpc, parseRpcEnvelope }, text) {
  const ended = new Promise((done) => {
    connection.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (
        envelope.kind === "notification" &&
        envelope.method === "runtime.session.terminal" &&
        envelope.params?.submissionId?.startsWith(`qualify-turn-${RUN}`)
      )
        done(envelope.params);
    });
  });
  const opened = await rpc("client.runtime.open", {});
  await rpc("client.session.submit", {
    sequenceId: `qualify-turn-${RUN}-${++submissions}`,
    selectionRevision: opened.selectionRevision,
    payload: { text },
  });
  return { ended };
}

/** Sends a message and waits for the turn to end (or `ms`). */
export async function sendMessage(client, text, ms = 90000) {
  const { ended } = await startMessage(client, text);
  return Promise.race([ended, sleep(ms)]);
}

export const click = (col, row) => `\x1b[<0;${col};${row}M\x1b[<0;${col};${row}m`;

/** Polls `read` until it returns something, so checkpoints wait for state instead of for time. */
export async function until(what, read, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const value = await read();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The session's transcript rows as the runtime reports them (tool rows carry their result text). */
export async function transcript({ rpc }) {
  return (await rpc("client.runtime.open", {})).transcript ?? [];
}

/** Records one expectation; a failed one fails the run after every checkpoint has been captured. */
export const failures = [];
export function check(what, ok) {
  console.log(`[qualify] ${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
}
