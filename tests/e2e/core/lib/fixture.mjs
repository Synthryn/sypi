// A fresh, isolated home per scenario: private SYPI_HOME, state, workspace and a scripted fake model.
// Core only: no plugin is ever installed. Never touches ~/.sypi or ~/sypi-review.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSession, processesOf, sleep } from "./session.mjs";
import { osEnv, removeOsHome, withProcessEnv } from "./osenv.mjs";
import { connectPeer } from "./signin.mjs";
import { installPackedPlugins } from "./plugin-pack.mjs";
import {
  ROOT,
  freeLoopbackProvider,
  spawnHelper,
  startRuntime,
  useFakeModel,
} from "../../../../scripts/qualify/lib.mjs";

export const E2E_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_REPLY = "Fake model reply.";
export const ENTRY = join(ROOT, "dist/apps/sypi/src/main.js");

/**
 * Seeds: `onboarded` (signed in to the fake model, onboarding done: lands on the composer),
 * `signed-in` (signed in, onboarding still to do), `first-run` (empty home: onboarding from step 1).
 * `kitty`: (second argument) the run's Kitty window (lib/kitty.mjs); sessions then start in it instead of a pyte PTY.
 * `plugins`: ids of repo plugins (plugins/<id>) installed and enabled before the client first starts, as the
 * Extensions page would (built and packed when stale); usable at any size, so a scenario can walk a plugin at 45x60.
 * `pluginSettings`: package id -> package settings saved with the install; a function (awaited) of the fixture root and the seeding peer gives paths a fake program needs or host records, such as a network destination, the settings name.
 * `settings`: extra TOML appended to settings.toml. `calm`: stop the timers that redraw by themselves.
 */
export const SEEDS = ["onboarded", "signed-in", "first-run"];

const CALM =
  '[intent]\nspinner = ""\n[subagents]\nshowElapsed = false\ntickMs = 60000\n[tools]\nspinnerFrames = "\u280b"\n[turns]\nduration = false\n';

// Installed trees are read-only; give them write bits first.
function makeWritable(path) {
  try {
    chmodSync(path, 0o700);
    if (statSync(path).isDirectory())
      for (const entry of readdirSync(path)) makeWritable(join(path, entry));
  } catch {
    // vanished while walking
  }
}

function removeTree(dir) {
  if (existsSync(dir)) makeWritable(dir);
  rmSync(dir, { recursive: true, force: true });
}

/** Creates the home for one scenario under `root` and returns its handle. */
export async function createFixture(
  root,
  {
    seed = "onboarded",
    scripts = {},
    settings = "",
    calm = false,
    reply = DEFAULT_REPLY,
    plugins = [],
    pluginSettings,
  } = {},
  { kitty } = {},
) {
  if (!SEEDS.includes(seed)) throw new Error(`unknown seed ${seed}`);
  if (!existsSync(ENTRY)) throw new Error("dist is missing: run `node scripts/build.mjs` first");
  const cleanups = [];
  const sessions = [];
  const fixture = {
    root,
    seed,
    sessions,
    home: join(root, "home"),
    state: join(root, "home", "state"),
    workspace: join(root, "ws"),
    osHome: `${root}-os`,
    model: undefined,
  };
  const settingsText = [
    seed === "first-run" ? "" : "[onboarding]\ndone = true\n",
    calm ? CALM : "",
    settings,
  ].join("");
  try {
    removeTree(root);
    removeOsHome(fixture.osHome);
    mkdirSync(root, { recursive: true });
    fixture.osEnv = osEnv(fixture.osHome);
    const model = await freeLoopbackProvider();
    const fake = await spawnHelper(
      "fake-model.mjs",
      {
        QUALIFY_MODEL_PORT: String(model.port),
        QUALIFY_SCRIPTS: JSON.stringify({ "": { steps: [{ text: reply }] }, ...scripts }),
      },
      "fake model on",
    );
    cleanups.push(() => fake.stop());
    fixture.model = { ...model, log: fake.output };
    // A private runtime signs the fake model in over RPC, then stops: the client starts its own on the same state.
    const run = await withProcessEnv(fixture.osEnv, () => startRuntime(root));
    cleanups.push(() => run.stop());
    if (seed !== "first-run") {
      const client = await connectPeer(run.state);
      await useFakeModel(client, model);
      const settingsFor =
        typeof pluginSettings === "function" ? await pluginSettings(root, client) : pluginSettings;
      client.connection.close?.();
      if (plugins.length > 0) await installPackedPlugins(run.state, plugins, settingsFor);
    }
    run.stop();
    await until(
      async () => (await processesOf(root, 0)).length === 0,
      10000,
      async () =>
        `the seeding runtime to stop; still running:\n${(await processesOf(root, 0))
          .map((p) => `${p.pid} ${p.command}`)
          .join("\n")}`,
    );
    writeFileSync(join(fixture.home, "config", "settings.toml"), settingsText);
    mkdirSync(fixture.workspace, { recursive: true });
  } catch (error) {
    await Promise.allSettled(cleanups.map(async (stop) => stop()));
    throw error;
  }

  /** Launches the built client in a PTY on this home. */
  /** `workspace`: the folder the window opens in (default the fixture's own); every window shares the one home. */
  fixture.launch = ({
    cols = 150,
    rows = 44,
    args = [],
    env = {},
    cellsOnly = true,
    workspace = fixture.workspace,
  } = {}) => {
    // Test-id channel (see inspect.mjs): one file per launch, tailed by the session.
    const inspectFile = join(root, `inspect-${sessions.length + 1}.jsonl`);
    const session = createSession({
      kitty,
      inspectFile,
      command: [
        process.execPath,
        "--no-memory-reducer",
        "--max-semi-space-size=1",
        ENTRY,
        "--state-directory",
        fixture.state,
        "--workspace",
        workspace,
        ...args,
      ],
      cols,
      rows,
      cwd: workspace,
      cellsOnly,
      marker: root,
      env: {
        ...fixture.osEnv,
        SYPI_HOME: fixture.home,
        SYPI_CREDENTIAL_STORE: "file",
        XDG_STATE_HOME: join(fixture.home, "xdg"),
        SYPI_E2E_INSPECT: inspectFile,
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        ...env,
      },
    });
    sessions.push(session);
    return session;
  };

  fixture.dispose = async ({ keep = false } = {}) => {
    // Every helper is stopped even when a session fails to close.
    await Promise.allSettled(sessions.map(async (session) => session.close()));
    await Promise.allSettled(cleanups.map(async (stop) => stop()));
    // Kill until none is left: a client killed in the same pass may have started a fresh runtime, and deleting
    // the state under a live runtime leaves it running with nothing to tell it to stop.
    await until(
      async () => {
        const left = await processesOf(root, 0);
        for (const { pid } of left) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // gone
          }
        }
        return left.length === 0;
      },
      10000,
      async () =>
        `the scenario's processes to exit; still running:\n${(await processesOf(root, 0))
          .map((p) => `${p.pid} ${p.command}`)
          .join("\n")}`,
    );
    if (!keep) {
      removeTree(root);
      removeOsHome(fixture.osHome);
    }
  };
  return fixture;
}

async function until(test, ms, what) {
  // Test once more after the deadline: a late timer must not fail a condition that already holds.
  for (const end = Date.now() + ms; ; await sleep(150)) {
    if (await test()) return;
    if (Date.now() >= end) break;
  }
  throw new Error(`timed out waiting for ${typeof what === "function" ? await what() : what}`);
}
