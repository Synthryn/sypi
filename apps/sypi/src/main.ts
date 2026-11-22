#!/usr/bin/env node
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { run, type SytuiHandle } from "sytui";
import { keyBindings, registerDefaultActions } from "./actions/defaults.ts";
import { buildKeymap } from "./actions/keymap.ts";
import { createActionRegistry } from "./actions/registry.ts";
import { App } from "./app.tsx";
import { createSlotRegistry } from "./slots/registry.ts";
import { GraphicsProvider } from "./shell/graphics.tsx";
import { bindSettings } from "./config/bind.ts";
import { SETTINGS, themeId } from "./config/definitions.ts";
import { sypiHome } from "./config/home.ts";
import { configFrom, type SypiConfig } from "./config/schema.ts";
import { formatProblem, Settings } from "./config/settings.ts";
import { attachOrStartRuntime } from "./runtime/attach.ts";
import { connectRuntime, type RuntimeSession } from "./runtime/connect.ts";
import { fixtureSession } from "./runtime/fixture.ts";
import { FEATURES, installFeatures } from "./features/index.ts";
import { approvalsFeature } from "./features/approvals/index.ts";
import { runControlFeature } from "./features/run-control/index.ts";
import { createAppStore } from "./state/app-state.ts";
import { createClientStore, type ClientStore } from "./state/client-store.ts";
import { createStore } from "./state/store.ts";
import { tailwindThemeCss } from "./theme/css.ts";
import { applyOverrides, buildCatalog } from "./theme/registry.ts";
import { FIXTURE_NAMES, isFixtureName } from "./testing/fixture/index.ts";
import { loadUserThemes } from "./theme/spec.ts";
import { BUILTIN_THEMES } from "./theme/themes/builtin.ts";

const USAGE =
  "usage: sypi-next [--state-directory <dir>] [--workspace <dir>] [--config <file.toml>] [--theme <id>] [--fixture <script>] [--fixture-approval auto|manual]";

interface Arguments {
  readonly stateDirectory: string | undefined;
  readonly workspace: string | undefined;
  readonly config: string | undefined;
  readonly theme: string | undefined;
  /** Run against a scripted fixture runtime instead of a provider-backed one. */
  readonly fixture: string | undefined;
  /** `manual` leaves the fixture's approvals for the person; `auto` (default) answers them after a moment. */
  readonly fixtureApproval: string | undefined;
}

function parseArguments(args: readonly string[]): Arguments {
  const found: Record<string, string> = {};
  const flags = [
    "--state-directory",
    "--workspace",
    "--config",
    "--theme",
    "--fixture",
    "--fixture-approval",
  ];
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? "";
    const value = args[index + 1];
    if (!flags.includes(flag) || value === undefined || value.startsWith("--") || flag in found) {
      throw new Error(USAGE);
    }
    found[flag] = value;
  }
  return {
    stateDirectory: found["--state-directory"],
    workspace: found["--workspace"],
    config: found["--config"],
    theme: found["--theme"],
    fixture: found["--fixture"],
    fixtureApproval: found["--fixture-approval"],
  };
}

/** The runtime state lives in the SyPi home, shared with `pnpm run start`, so both clients attach to one runtime. */
function defaultStateDirectory(env: NodeJS.ProcessEnv): string {
  return join(sypiHome(env), "state");
}

/** The real runtime: the private state directory is shared with `pnpm run start`. */
async function connectRuntimeFor(
  args: Arguments,
  workspace: string,
  client: ClientStore,
  toolHeartbeatMs: number,
): Promise<RuntimeSession> {
  const state = resolve(args.stateDirectory ?? defaultStateDirectory(process.env));
  mkdirSync(state, { recursive: true, mode: 0o700 });
  // The runtime refuses symlinked state paths (macOS /tmp, /var); pass the physical path.
  const stateDirectory = realpathSync(state);
  const endpoint = await attachOrStartRuntime(stateDirectory, workspace, [
    "--state-directory",
    stateDirectory,
    "--workspace",
    workspace,
    "--tool-heartbeat-ms",
    String(toolHeartbeatMs),
  ]);
  return connectRuntime(endpoint, workspace, client);
}

const bindingsKey = (c: SypiConfig): string => JSON.stringify(keyBindings(c));

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const env = process.env;
  const fixture = args.fixture;
  if (fixture !== undefined && !isFixtureName(fixture)) {
    throw new Error(`unknown fixture "${fixture}"; available: ${FIXTURE_NAMES.join(", ")}`);
  }
  if (args.fixtureApproval !== undefined && !["auto", "manual"].includes(args.fixtureApproval)) {
    throw new Error(USAGE);
  }
  const workspace = realpathSync(args.workspace ?? env["INIT_CWD"] ?? process.cwd());
  if (!statSync(workspace).isDirectory()) throw new Error(`${workspace} is not a directory`);

  const home = sypiHome(env);
  if (args.config !== undefined && !existsSync(args.config)) {
    throw new Error(`cannot read config ${args.config}: no such file`);
  }
  const settings = new Settings({
    registry: SETTINGS,
    home,
    workspace,
    ...(args.config === undefined ? {} : { globalFile: resolve(args.config) }),
  });
  if (args.theme !== undefined) {
    const result = settings.set(themeId, args.theme);
    if (!result.ok) throw new Error(result.message);
  }
  const config = configFrom(settings, home);
  const user = await loadUserThemes(config.theme.directory);
  const catalog = buildCatalog(BUILTIN_THEMES, user.specs, user.problems);
  const active = catalog.get(config.theme.id);
  if (active === undefined) {
    throw new Error(
      `unknown theme "${config.theme.id}"; available: ${catalog.themes.map((t) => t.id).join(", ")}`,
    );
  }
  for (const problem of [...settings.problems.map(formatProblem), ...catalog.problems]) {
    process.stderr.write(`sypi-next: ${problem}\n`);
  }
  buildKeymap(config); // a bad key setting stops the launch with its reason

  const client = createClientStore();
  const session =
    fixture === undefined
      ? await connectRuntimeFor(args, workspace, client, config.runtime.toolHeartbeatMs)
      : fixtureSession(fixture, workspace, client, {
          autoApproveMs: args.fixtureApproval === "manual" ? false : 1500,
          onError: (error) => process.stderr.write(`sypi-next: fixture failed: ${String(error)}\n`),
        });
  try {
    const store = createAppStore({ themeId: config.theme.id, runtime: session.status });
    const configStore = createStore(config);
    const unbind = bindSettings(settings, home, { config: configStore, app: store });
    settings.start();
    const runControl = runControlFeature({ client, control: session.control, config: configStore });
    const approvals = approvalsFeature({ client, control: session.control });
    const actions = createActionRegistry(() => {
      const phase = runControl.run.view().phase;
      return {
        activeSessionId: client.get().activeSessionId,
        running: phase === "running" || phase === "stopping" || phase === "stopFailed",
      };
    });
    let handle!: SytuiHandle;
    // Defaults first: features then give declared actions their handlers with `provide`.
    registerDefaultActions(actions, {
      store,
      catalog,
      exit: () => handle.exit(),
      handlers: runControl.run.handlers,
    });
    const slots = createSlotRegistry();
    const uninstall = installFeatures({ slots, client, app: store, config: configStore, actions }, [
      ...FEATURES,
      runControl.feature,
      approvals.feature,
    ]);
    const mount = (): SytuiHandle => {
      const current = configStore.get();
      const theme = catalog.get(store.get().themeId) ?? active;
      return run(
        createElement(
          GraphicsProvider,
          null,
          createElement(App, { store, catalog, config: configStore, actions, slots }),
        ),
        {
          keymap: buildKeymap(current),
          tailwind: { theme: tailwindThemeCss(applyOverrides(theme, current.theme.overrides)) },
        },
      );
    };

    // SyTUI compiles the keymap when the app starts, so a changed binding remounts the app on the
    // new keymap; every store (transcript, drafts, slots) lives outside it and carries over.
    let mountedBindings = bindingsKey(config);
    let rebinding = false;
    const stopRebinding = configStore.subscribe(() => {
      const next = configStore.get();
      const key = bindingsKey(next);
      if (key === mountedBindings) return;
      try {
        buildKeymap(next);
      } catch {
        return; // an invalid chord keeps the working keymap
      }
      mountedBindings = key;
      rebinding = true;
      handle.exit();
    });

    handle = mount();
    for (;;) {
      await handle.waitUntilExit();
      if (!rebinding) break;
      rebinding = false;
      handle = mount();
    }
    stopRebinding();
    uninstall();
    client.dispose();
    unbind();
  } finally {
    settings.close();
    await session.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`sypi-next: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
