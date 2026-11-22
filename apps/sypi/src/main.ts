#!/usr/bin/env node
import { mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { run } from "sytui";
import { registerDefaultActions } from "./actions/defaults.ts";
import { buildKeymap } from "./actions/keymap.ts";
import { createActionRegistry } from "./actions/registry.ts";
import { App } from "./app.tsx";
import { GraphicsProvider } from "./shell/graphics.tsx";
import { sypiHome } from "./config/home.ts";
import { defaultConfig, resolveConfig } from "./config/schema.ts";
import { attachOrStartRuntime } from "./runtime/attach.ts";
import { connectRuntime } from "./runtime/connect.ts";
import { createAppStore } from "./state/app-state.ts";
import { tailwindThemeCss } from "./theme/css.ts";
import { applyOverrides, buildCatalog } from "./theme/registry.ts";
import { loadUserThemes } from "./theme/spec.ts";
import { BUILTIN_THEMES } from "./theme/themes/builtin.ts";

const USAGE =
  "usage: sypi-next [--state-directory <dir>] [--workspace <dir>] [--config <file>] [--theme <id>]";

interface Arguments {
  readonly stateDirectory: string | undefined;
  readonly workspace: string | undefined;
  readonly config: string | undefined;
  readonly theme: string | undefined;
}

function parseArguments(args: readonly string[]): Arguments {
  const found: Record<string, string> = {};
  const flags = ["--state-directory", "--workspace", "--config", "--theme"];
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
  };
}

/** The runtime state lives in the SyPi home, shared with `pnpm run start`, so both clients attach to one runtime. */
function defaultStateDirectory(env: NodeJS.ProcessEnv): string {
  return join(sypiHome(env), "state");
}

function readJson(path: string, required: boolean): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(
      `cannot read config ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const env = process.env;
  const state = resolve(args.stateDirectory ?? defaultStateDirectory(env));
  mkdirSync(state, { recursive: true, mode: 0o700 });
  // The runtime refuses symlinked state paths (macOS /tmp, /var); pass the physical path.
  const stateDirectory = realpathSync(state);
  const workspace = realpathSync(args.workspace ?? env["INIT_CWD"] ?? process.cwd());
  if (!statSync(workspace).isDirectory()) throw new Error(`${workspace} is not a directory`);

  const home = sypiHome(env);
  const configPath = args.config ?? join(home, "config", "config.json");
  const { config: loaded, problems } = resolveConfig(
    defaultConfig(home),
    readJson(configPath, args.config !== undefined),
  );
  const config =
    args.theme === undefined ? loaded : { ...loaded, theme: { ...loaded.theme, id: args.theme } };
  const user = await loadUserThemes(config.theme.directory);
  const catalog = buildCatalog(BUILTIN_THEMES, user.specs, user.problems);
  const active = catalog.get(config.theme.id);
  if (active === undefined) {
    throw new Error(
      `unknown theme "${config.theme.id}"; available: ${catalog.themes.map((t) => t.id).join(", ")}`,
    );
  }
  for (const problem of [...problems, ...catalog.problems])
    process.stderr.write(`sypi-next: ${problem}\n`);
  const keymap = buildKeymap(config);

  const endpoint = await attachOrStartRuntime(stateDirectory, workspace, [
    "--state-directory",
    stateDirectory,
    "--workspace",
    workspace,
  ]);
  const session = await connectRuntime(endpoint, workspace);
  try {
    const store = createAppStore({ themeId: config.theme.id, runtime: session.status });
    const actions = createActionRegistry();
    const handle = run(
      createElement(
        GraphicsProvider,
        null,
        createElement(App, { store, catalog, config, actions }),
      ),
      {
        keymap,
        tailwind: { theme: tailwindThemeCss(applyOverrides(active, config.theme.overrides)) },
      },
    );
    registerDefaultActions(actions, { store, catalog, exit: () => handle.exit() });
    await handle.waitUntilExit();
  } finally {
    await session.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`sypi-next: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
