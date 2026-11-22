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
import {
  attachOrStartRuntime,
  beginEarlyLaunch,
  cancelEarlyLaunch,
  takeEarlyLaunch,
  waitForRuntimeExit,
} from "./runtime/attach.ts";
import { parseArguments, runtimeArguments, USAGE, type Arguments } from "./runtime/launch-args.ts";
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
import { ProfileStore } from "./features/profiles/store.ts";
import { createPaletteFeature } from "./features/palette/index.tsx";
import { createTranscriptFeature } from "./features/transcript/index.ts";
import { grantsFeature } from "./features/grants/index.tsx";
import { destinationsFeature } from "./features/destinations/index.tsx";
import { onboardingFeature } from "./features/onboarding/index.tsx";
import { memoryFeature } from "./features/memory/index.ts";
import { extensionsFeature } from "./features/extensions/index.tsx";
import { findCheckout } from "./runtime/extensions-artifact.ts";
import { mcpFeature } from "./features/mcp/index.tsx";
import { pluginViewsFeature } from "./features/plugin-views/index.tsx";
import { skillsFeature } from "./features/skills/index.tsx";
import { listSkills } from "./runtime/skills.ts";
import { skillRoots } from "./features/composer/shell.ts";
import { modelsFeature } from "./features/models/index.tsx";
import { createComposerFeature, withMentions } from "./features/composer/index.ts";
import { runtimePolicy } from "./runtime/policy.ts";
import { createHarIntake, harFeature, withHars } from "./features/har/index.tsx";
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
import { instructionsFeature } from "./features/instructions/index.tsx";
import { originalsFeature } from "./features/originals/index.tsx";
import { usageFeature } from "./features/usage/index.tsx";
import { queueFeature } from "./features/queue/index.ts";
import { quitFeature } from "./features/quit/index.ts";
import { createAppStore } from "./state/app-state.ts";
import { createClientStore, type ClientStore } from "./state/client-store.ts";
import { createStore } from "./state/store.ts";
import { tailwindThemeCss } from "./theme/css.ts";
import { applyOverrides, buildCatalog } from "./theme/registry.ts";
import { FIXTURE_NAMES, isFixtureName } from "./testing/fixture/index.ts";
import { loadUserThemes } from "./theme/spec.ts";
import { BUILTIN_THEMES } from "./theme/themes/builtin.ts";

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
  const runtimeArgs = runtimeArguments(
    stateDirectory,
    workspace,
    toolHeartbeatMs,
    args.fixtureProvider,
  );
  const endpoint =
    (await takeEarlyLaunch(stateDirectory, workspace, runtimeArgs)) ??
    (await attachOrStartRuntime(stateDirectory, workspace, runtimeArgs));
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
  if (fixture === undefined) {
    // Overlaps the runtime's start with the theme load below; a failure after this cancels it.
    const state = stateDirectoryFor(args);
    beginEarlyLaunch(
      state,
      workspace,
      runtimeArguments(state, workspace, config.runtime.toolHeartbeatMs, args.fixtureProvider),
    );
  }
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
    const hars = createHarIntake({ config: configStore });
    const withPictures = withImages(withHars(session.control, { client, intake: hars }), {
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
      hars,
    );
    const runControl = runControlFeature({ client, control, config: configStore });
    const approvals = approvalsFeature({ client, control });
    const subscription = subscriptionFeature({ source: session.subscription });
    // The runtime masks and resumes by the user's settings, so it hears about them now and on change.
    let sentPolicy = "";
    const pushPolicy = (): void => {
      const policy = runtimePolicy(configStore.get());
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
    const profileStore = new ProfileStore(home, SETTINGS);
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
      ...FEATURES.map((feature) => {
        if (feature.id === "composer") return composer;
        if (feature.id === "transcript") {
          return createTranscriptFeature({ history: () => control.history });
        }
        if (feature.id === "palette") {
          return createPaletteFeature({ profiles: () => profileStore.list() });
        }
        return feature;
      }),
      imagesFeature(intake),
      harFeature(hars),
      runControl.feature,
      approvals.feature,
      subscription.feature,
      sessionCommands,
      goalFeature({ control }),
      pluginNoticesFeature({ control }),
      subagents.feature,
      queueFeature({ source: session.queue }).feature,
      quitFeature({ source: session.exit, exit: () => handle.exit() }).feature,
      settingsFeature({ settings, catalog }),
      profilesFeature({ settings, home, admin: session.admin }),
      grantsFeature({ source: session.admin.grants }),
      destinationsFeature({ source: session.admin.destinations }),
      onboardingFeature({
        settings,
        themes: () => catalog.themes.map((t) => t.id),
        admin: session.admin,
        auto: fixture === undefined,
      }),
      memoryFeature({ source: session.memory }),
      extensionsFeature({
        source: session.extensions,
        run: (command) => control.send(`/${command}`),
        ...(session.pluginProfile === undefined || session.pluginViews === undefined
          ? {}
          : { profile: { source: session.pluginProfile, views: session.pluginViews } }),
      }),
      mcpFeature({
        source: session.mcp,
        ...(session.mcpContext === undefined ? {} : { context: session.mcpContext }),
      }),
      ...(session.pluginViews === undefined
        ? []
        : [pluginViewsFeature({ views: session.pluginViews })]),
      skillsFeature({
        source: session.skills(() =>
          listSkills(session.status.workspace, skillRoots(configStore.get().composer.skillRoots)),
        ),
      }),
      modelsFeature({ source: session.models }),
      libraryFeature({ control }),
      usageFeature({ control }),
      originalsFeature({ control }),
      instructionsFeature({ control }),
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
  cancelEarlyLaunch();
  process.stderr.write(`sypi-next: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
