#!/usr/bin/env node
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { detectEnvironment, run, type SytuiHandle } from "sytui";
import { hostname } from "node:os";
import { keyBindings, registerDefaultActions } from "./actions/defaults.ts";
import { buildKeymap } from "./actions/keymap.ts";
import { createActionRegistry } from "./actions/registry.ts";
import { App } from "./app.tsx";
import { createSlotRegistry } from "./slots/registry.ts";
import { GraphicsProvider } from "./shell/graphics.tsx";
import { bindSettings } from "./config/bind.ts";
import { SETTINGS, profilesActive, themeId } from "./config/definitions.ts";
import { sypiHome } from "./config/home.ts";
import { configFrom, type SypiConfig } from "./config/schema.ts";
import { formatProblem, Settings } from "./config/settings.ts";
import { attachOrStartRuntime, waitForRuntimeExit } from "./runtime/attach.ts";
import { withWorkspaceSwitch } from "./runtime/workspace-switch.ts";
import { connectRuntime, type RuntimeSession } from "./runtime/connect.ts";
import type { SystemText } from "./runtime/adapter.ts";
import { systemEntryText } from "./features/session-commands/marker.ts";
import { fixtureSession } from "./runtime/fixture.ts";
import { FEATURES, installFeatures } from "./features/index.ts";
import { approvalsFeature } from "./features/approvals/index.ts";
import { subscriptionFeature } from "./features/subscription/index.ts";
import { settingsFeature } from "./features/settings/index.tsx";
import { profilesFeature } from "./features/profiles/index.tsx";
import { onboardingFeature } from "./features/onboarding/index.tsx";
import { memoryFeature } from "./features/memory/index.ts";
import { extensionsFeature } from "./features/extensions/index.tsx";
import { findCheckout } from "./runtime/extensions-artifact.ts";
import { mcpFeature } from "./features/mcp/index.tsx";
import { skillsFeature } from "./features/skills/index.tsx";
import { listSkills } from "./runtime/skills.ts";
import { skillRoots } from "./features/composer/shell.ts";
import { modelsFeature } from "./features/models/index.tsx";
import { createComposerFeature, withMentions } from "./features/composer/index.ts";
import { isRemote } from "./features/environment/host.ts";
import {
  createImageIntake,
  imagesFeature,
  localImageSource,
  modelVision,
  withImages,
} from "./features/images/index.tsx";
import { localSources } from "./features/composer/sources.ts";
import { runControlFeature } from "./features/run-control/index.ts";
import { sessionCommandsFeature } from "./features/session-commands/index.ts";
import { goalFeature } from "./features/goal/index.tsx";
import { pluginNoticesFeature } from "./features/plugin-notices/index.ts";
import { subagentsFeature } from "./features/subagents/index.ts";
import { libraryFeature } from "./features/library/index.tsx";
import { usageFeature } from "./features/usage/index.tsx";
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

/** The private state directory, created; the runtime refuses symlinked paths (macOS /tmp, /var), so it is the physical one. */
function stateDirectoryFor(args: Arguments): string {
  const state = resolve(args.stateDirectory ?? defaultStateDirectory(process.env));
  mkdirSync(state, { recursive: true, mode: 0o700 });
  return realpathSync(state);
}

/** The real runtime: the private state directory is shared with `pnpm run start`. */
async function connectRuntimeFor(
  args: Arguments,
  workspace: string,
  client: ClientStore,
  toolHeartbeatMs: number,
  extensions: Parameters<typeof connectRuntime>[3],
  systemText: SystemText,
): Promise<RuntimeSession> {
  const stateDirectory = stateDirectoryFor(args);
  const endpoint = await attachOrStartRuntime(stateDirectory, workspace, [
    "--state-directory",
    stateDirectory,
    "--workspace",
    workspace,
    "--tool-heartbeat-ms",
    String(toolHeartbeatMs),
  ]);
  return connectRuntime(endpoint, workspace, client, extensions, systemText);
}

/** What SyTUI reads once at start: the keymap and the copy-on-select policy; a change remounts. */
const bindingsKey = (c: SypiConfig): string =>
  JSON.stringify([keyBindings(c), c.environment.copyOnSelect]);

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
  settings.useProfile(settings.get(profilesActive) || undefined);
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
  const configStore = createStore(config);
  const open = (target: string): Promise<RuntimeSession> =>
    connectRuntimeFor(
      args,
      target,
      client,
      config.runtime.toolHeartbeatMs,
      {
        checkout: findCheckout(dirname(fileURLToPath(import.meta.url))),
        // Read when an action runs, so a changed setting applies without reconnecting.
        policy: () => {
          const { enableScope, settleMode, purgeOnRemove } = configStore.get().extensions;
          return { enableScope, settleMode, purgeOnRemove };
        },
      },
      (entry) => systemEntryText(configStore.get().session, entry),
    );
  const session =
    fixture === undefined
      ? withWorkspaceSwitch({
          initial: await open(workspace),
          open,
          released: () => waitForRuntimeExit(stateDirectoryFor(args)),
        })
      : fixtureSession(fixture, workspace, client, {
          autoApproveMs: args.fixtureApproval === "manual" ? false : 1500,
          onError: (error) => process.stderr.write(`sypi-next: fixture failed: ${String(error)}\n`),
        });
  try {
    const store = createAppStore({ themeId: config.theme.id, runtime: session.status });
    const unbind = bindSettings(settings, home, { config: configStore, app: store });
    settings.start();
    // File mentions in a prompt become attachments the runtime reads; `!` lines run in the runtime.
    const sources = localSources();
    // Images attach to the next prompt: pasted paths and `@` mentions; a model without vision refuses them.
    const environment = detectEnvironment();
    const intake = createImageIntake({
      config: configStore,
      source: localImageSource,
      remoteHost: () => (isRemote(environment) ? hostname() : undefined),
    });
    const withPictures = withImages(session.control, {
      client,
      config: configStore,
      intake,
      model: () => modelVision(session.models),
    });
    const control = withMentions(withPictures, {
      config: configStore,
      workspace,
      sources,
      intake,
    });
    const composer = createComposerFeature(
      {
        ...sources,
        shell: (command, options) => control.shell(command, options.addToContext),
      },
      intake,
    );
    const runControl = runControlFeature({ client, control, config: configStore });
    const approvals = approvalsFeature({ client, control });
    const subscription = subscriptionFeature({ source: session.subscription });
    // The runtime masks and resumes by the user's settings, so it hears about them now and on change.
    let sentPolicy = "";
    const pushPolicy = (): void => {
      const { subscription: pause, redaction, subagents } = configStore.get();
      const policy = {
        resumeJitterSeconds: pause.resumeJitterSeconds,
        unstatedBackoffSeconds: pause.unstatedBackoffSeconds,
        redaction: {
          transcript: redaction.transcript,
          log: redaction.log,
          patterns: redaction.patterns,
        },
        childFallbacks: Object.fromEntries(
          Object.entries(subagents.fallbacks).map(([role, chain]) => [
            role,
            chain.map((step) => ({
              credentialReference: step.credential,
              modelReference: step.model,
            })),
          ]),
        ),
      };
      const key = JSON.stringify(policy);
      if (key === sentPolicy) return;
      sentPolicy = key;
      void session.setPolicy(policy);
    };
    pushPolicy();
    const stopPolicy = configStore.subscribe(pushPolicy);
    const sessionCommands = sessionCommandsFeature({ client, control });
    const subagents = subagentsFeature({ source: session.subagents });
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
      ...FEATURES.map((feature) => (feature.id === "composer" ? composer : feature)),
      imagesFeature(intake),
      runControl.feature,
      approvals.feature,
      subscription.feature,
      sessionCommands,
      goalFeature({ control }),
      pluginNoticesFeature({ control }),
      subagents.feature,
      settingsFeature({ settings, catalog }),
      profilesFeature({ settings, home }),
      onboardingFeature({
        settings,
        themes: () => catalog.themes.map((t) => t.id),
        auto: fixture === undefined,
      }),
      memoryFeature({ source: session.memory }),
      extensionsFeature({
        source: session.extensions,
        run: (command) => control.send(`/${command}`),
      }),
      mcpFeature({ source: session.mcp }),
      skillsFeature({
        source: session.skills(() =>
          listSkills(session.status.workspace, skillRoots(configStore.get().composer.skillRoots)),
        ),
      }),
      modelsFeature({ source: session.models }),
      libraryFeature({ control }),
      usageFeature({ control }),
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
          copyOnSelect: current.environment.copyOnSelect,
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
    stopPolicy();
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
