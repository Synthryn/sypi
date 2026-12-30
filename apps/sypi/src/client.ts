import { createEffort } from "./features/effort/auto.ts";
import { join } from "node:path";
import { createElement } from "react";
import { detectEnvironment, type SytuiHandle } from "@synthryn/sytui";
import { hostname } from "node:os";
import { registerDefaultActions, shippedCatalog } from "./actions/defaults.ts";
import { redraw } from "./redraw.ts";
import { runAttached } from "./run-app.ts";
import { CLOSE_GRACE_MS, closeOnSignals, endProcess, terminalReleased } from "./close-signals.ts";
import { compiles, keysKey, mountKey, terminalOptions } from "./bindings-key.ts";
import { NO_OVERRIDES } from "./actions/overrides.ts";
import { buildKeymap, keyProblems } from "./actions/keymap.ts";
import { createActionRegistry } from "./actions/registry.ts";
import { inlineRefusal, privateInlineProblems } from "./actions/inline-refusals.ts";
import { App } from "./app.tsx";
import { createSlotRegistry } from "./slots/registry.ts";
import { GraphicsProvider } from "./shell/graphics.tsx";
import { bindSettings } from "./config/bind.ts";
import { SETTINGS } from "./config/definitions.ts";
import { sypiHome } from "./config/home.ts";
import { cancelEarlyLaunch, waitForRuntimeExit } from "./runtime/attach.ts";
import { parseArguments, requireApart, resolveWorkspace } from "./runtime/launch-args.ts";
import { openLaunchSettings } from "./cli/launch-settings.ts";
import { confirmFoldersTrusted } from "./config/trust.ts";
import { loadStately } from "./ui/stately.ts";
import { exitIfUsage } from "./cli/usage.ts";
import { withWorkspaceSwitch } from "./runtime/workspace-switch.ts";
import { pendingSession, showStandIn, type PendingSession } from "./runtime/pending.ts";
import { exitFatal } from "./describe-fatal.ts";
import type { RuntimeSession } from "./runtime/connect.ts";
import { followAttach } from "./follow-attach.ts";
import { exitResumeHint } from "./features/quit/resume-hint.ts";
import { relaunch, restartAction, type RestartRequest } from "./features/quit/restart.ts";
import { signal } from "./runtime/signal.ts";
import { finishQuit } from "./features/terminal-status/index.ts";
import { privateSessions } from "./features/private/session.ts";
import { forgettingMarks } from "./features/changes-review/review.ts";
import { systemEntryText } from "./features/session-commands/marker.ts";
import { FIRST_SCREEN, installFeatures, welcomeFeatures } from "./features/index.ts";
import { lazyArrivals } from "./features/lazy-features.ts";
import { approvalsFeature } from "./features/approvals/index.ts";
import { selectApprovalQueue } from "./features/approvals/model.ts";
import { settingChanges } from "./features/ask/setting-change.ts";
import { agentToolFeatures } from "./features/agent-tools/index.ts";
import { subscriptionFeature } from "./features/subscription/index.ts";
import { ProfileStore } from "./features/profiles/store.ts";
import { createStatusline } from "./features/statusline/index.tsx";
import { createTranscriptFeature } from "./features/transcript/index.ts";
import { createComposerFeature } from "./features/composer/index.ts";
import { withPlanRole } from "./features/plan-mode/role.ts";
import { composerSendChain } from "./features/composer/send-chain.ts";
import { catalogSource, followRuntimePolicy } from "./runtime/policy.ts";
import { extensionOptions } from "./runtime/extension-options.ts";
import { createHarIntake, harFeature } from "./features/har/index.tsx";
import { isRemote } from "./features/environment/host.ts";
import { createImageIntake, imagesFeature, localImageSource } from "./features/images/index.tsx";
import { localSources, runtimeSources } from "./features/composer/sources.ts";
import { skillUsesIn } from "./features/skills/uses.ts";
import { runControlFeature } from "./features/run-control/index.ts";
import { sessionCommandsFeature } from "./features/session-commands/index.ts";
import { subagentsFeature } from "./features/subagents/index.ts";
import { queueFeature } from "./features/queue/index.ts";
import { quitFeature } from "./features/quit/index.ts";
import { createAppStore } from "./state/app-state.ts";
import { createClientStore } from "./state/client-store.ts";
import { postNotice } from "./state/notice.ts";
import { createStore } from "./state/create-store.ts";
import { themeTailwind } from "./theme/snapshot.ts";
import { buildCatalog } from "./theme/registry.ts";
import { followThemeFolder, publishThemesDirectory } from "./theme/live.ts";
import { loadUserThemes } from "./theme/spec.ts";
import { builtinThemes } from "./theme/themes/builtin.ts";
import { diagnostics } from "./diagnostics.ts";
import { inspectWriter } from "./inspect.ts";
import { installSubagentsLater } from "./runtime/fixture-scenario.ts";
import { beginRuntime, connectRuntimeFor, fixtureName, stateDirectoryFor } from "./runtime/open.ts";

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const env = process.env;
  const fixture = args.fixture === undefined ? undefined : await fixtureName(args.fixture);
  const workspace = resolveWorkspace(args, env);
  const state = fixture === undefined ? stateDirectoryFor(args) : undefined;
  if (state !== undefined && !args.connectOnly) requireApart(state, workspace);
  const home = sypiHome(env);
  const { settings, config, problems } = await openLaunchSettings(args, home, workspace);
  const loadingThemes = loadUserThemes(config.theme.directory); // overlaps the runtime's start; a failure later cancels it
  if (state !== undefined) {
    publishThemesDirectory(state, config.theme.directory); // the runtime hands it to plugins that draw in a user theme
    beginRuntime(args, state, workspace, config.runtime);
  }
  const user = await loadingThemes;
  const initial = buildCatalog(builtinThemes(), user.specs, user.problems);
  const active = initial.get(config.theme.id) ?? initial.themes[0];
  if (active === undefined) throw new Error("no theme loads");
  const startProblems = [...problems, ...keyProblems(config), ...privateInlineProblems(settings)];
  const why = initial.problems.join("; ") || "no theme has this name";
  if (initial.get(config.theme.id) === undefined)
    startProblems.push(`theme "${config.theme.id}" did not load: ${why}`);
  for (const problem of [...startProblems, ...initial.problems]) diagnostics.report(problem);
  // A bad key setting stops the launch with its reason; the first mount reuses this compile.
  let keymap = { key: keysKey(config), compiled: buildKeymap(config) };
  const client = createClientStore();
  const configStore = createStore(config);
  const themes = followThemeFolder({
    initial,
    config: configStore,
    ...(fixture === undefined ? { stateDirectory: stateDirectoryFor(args) } : {}),
  });
  const catalog = themes.catalog;
  const open = (target: string): Promise<RuntimeSession> =>
    connectRuntimeFor(
      args,
      target,
      client,
      config.runtime.toolHeartbeatMs,
      config.runtime.access,
      extensionOptions(configStore),
      (entry) => systemEntryText(configStore.get().session, entry),
    );
  const dropRunPlugins =
    fixture !== undefined || args.pluginFolders.length === 0
      ? undefined
      : await (
          await import("./cli/plugin-run.ts")
        ).installForRun(args.pluginFolders, () => open(workspace));
  // Drawn at once on a stand-in session; the attach waits for the first frame, not to slow it down.
  const [drawn, startConnecting] = signal();
  const [committed, firstCommit] = signal();
  setTimeout(startConnecting, 1000).unref(); // never wait on a frame that does not come
  let ready: Promise<RuntimeSession> | undefined;
  let early: PendingSession | undefined;
  let session: RuntimeSession;
  if (fixture === undefined) {
    ready = drawn.then(() => open(workspace));
    if (args.fixtureScenario === "subagents") void ready.then(installSubagentsLater);
    early = pendingSession(workspace, ready);
    session = withWorkspaceSwitch({
      initial: early.session,
      pending: ready,
      open,
      // Refused, never asked.
      admit: async (to) => {
        if (state !== undefined && !args.connectOnly) requireApart(state, to);
        await confirmFoldersTrusted(configStore.get().projectConfig.requireTrust, home, [to]);
      },
      released: () => waitForRuntimeExit(stateDirectoryFor(args)),
      notices: client,
    });
  } else {
    // Not a static import: only a fixture run needs the scripted runtime.
    const { fixtureSession } = await import("./runtime/fixture.ts");
    session = fixtureSession(fixture, workspace, client, {
      autoApproveMs: args.fixtureApproval === "manual" ? false : 1500,
      onError: (error) => diagnostics.report(`fixture failed: ${String(error)}`),
    });
  }
  const restart: RestartRequest = {};
  try {
    const store = createAppStore({
      themeId: config.theme.id,
      runtime: ready === undefined ? session.status : undefined,
    });
    // Typing and sending work at once; both belong to the session the runtime opens.
    if (ready !== undefined) showStandIn(client, args.resume);
    const unbind = bindSettings(settings, home, { config: configStore, app: store });
    settings.start();
    // File mentions in a prompt become attachments the runtime reads; `!` lines run in the runtime.
    const sources = localSources(
      () => store.get().directories ?? [],
      state,
      () => configStore.get().git.enabled,
    );
    const environment = detectEnvironment();
    const intake = createImageIntake({
      config: configStore,
      source: localImageSource,
      remoteHost: () => (isRemote(environment) ? hostname() : undefined),
    });
    const hars = createHarIntake({ config: configStore });
    const effort = createEffort({ models: session.models, config: configStore, app: store });
    const chain = composerSendChain({
      ...session,
      control: withPlanRole(session.control, {
        phase: () => store.get().planMode,
        enabled: () => configStore.get().planMode.useModelRole,
      }),
      client,
      config: configStore,
      workspace,
      sources,
      intake,
      hars,
      ready,
    });
    const privates = privateSessions(() => configStore.get().privacy.private);
    const control = privates.track(forgettingMarks(effort.wrap(chain.control), home));
    const composer = createComposerFeature(
      runtimeSources(sources, control, {
        arguments: { models: session.models, mcp: session.mcp, themes: () => catalog },
        references: (abort) => chain.references.list(abort),
        skillsUsed: (profile, ids) => skillUsesIn(home).record(profile, ids),
      }),
      intake,
      hars,
    );
    const runControl = runControlFeature({ client, control, config: configStore });
    const approvals = approvalsFeature({ client, control });
    const subscription = subscriptionFeature({
      source: session.subscription,
      resets: () => session.resets,
      models: session.models,
    });
    // The runtime masks and resumes by the user's settings: it hears them now and on change.
    const settingsCatalog = catalogSource(SETTINGS, settings, {
      extensions: session.extensions,
      editor: session.admin.editor,
    });
    const stopPolicy = followRuntimePolicy(session, configStore, client, settingsCatalog, drawn);
    void settingsCatalog.refresh();
    const subagents = subagentsFeature({ source: session.subagents, addresses: control });
    const actions = createActionRegistry(
      () => ({
        activeSessionId: client.get().activeSessionId,
        overlayOpen: approvals.approvals.menuOpen.current,
        approvalPending: selectApprovalQueue(client.get()).current !== undefined,
        running: runControl.run.busy(),
      }),
      (id) => configStore.get().actions.commands[id]?.title,
      (id) => (configStore.get().ui.mode === "inline" ? inlineRefusal(id) : undefined),
    );
    const profileStore = new ProfileStore(home, SETTINGS);
    let handle!: SytuiHandle;
    // SyTUI reports a commit before the frame is written, and `whenIdle` cannot be awaited from
    // inside that callback, so the wait starts from this promise's continuation.
    const painted = committed.then(() => handle.whenIdle()).catch(() => undefined); // a closed app has nothing left to wait for
    // Defaults first: features then give declared actions their handlers with `provide`.
    registerDefaultActions(actions, {
      store,
      catalog,
      exit: () => handle.exit(),
      keys: config.keys,
      handlers: runControl.run.handlers,
    });
    const slots = createSlotRegistry();
    const context = { slots, client, app: store, config: configStore, actions };
    const uninstall = installFeatures(context, [
      ...FIRST_SCREEN.map((feature) => {
        if (feature.id === "composer") return composer;
        if (feature.id === "transcript") return createTranscriptFeature({ runtime: () => control });
        if (feature.id === "statusline") return createStatusline({ usage: () => control.usage });
        return feature;
      }),
      imagesFeature(intake),
      harFeature(hars),
      chain.annotate,
      runControl.feature,
      approvals.feature,
      ...agentToolFeatures({ control, changes: settingChanges(settings, SETTINGS), sources }),
      subscription.feature,
      sessionCommandsFeature({ client, control }),
      subagents.feature,
      queueFeature({ source: session.queue }).feature,
      quitFeature({ source: session.exit, exit: () => handle.exit() }).feature,
      ...welcomeFeatures({ settings, home, control }),
    ]);
    // Settings, library, models, extensions... arrive once the first frame is written.
    const late = lazyArrivals(context, painted, async () => {
      const { lateFeatures, firstRun } = await import("./late-features.ts");
      return lateFeatures({
        settings,
        catalog,
        home,
        session,
        control,
        effortOnce: effort.once,
        config: configStore,
        profiles: () => profileStore.list(),
        ...(fixture === undefined ? await firstRun(configStore.get().onboarding.done) : {}),
        settled: () => stopPolicy.settled(),
        ...(ready === undefined ? {} : { connected: ready }),
        ...(fixture === undefined ? { stateDirectory: stateDirectoryFor(args) } : {}),
      });
    });
    // A first run draws onboarding in its first frame.
    if (fixture === undefined && !config.onboarding.done) await late.now();
    const inspect = inspectWriter(process.env);
    const mount = (): SytuiHandle => {
      const current = configStore.get();
      const theme = catalog.get(store.get().themeId) ?? active;
      return runAttached(
        store,
        createElement(
          GraphicsProvider,
          null,
          createElement(App, { store, catalog, config: configStore, actions, slots }),
        ),
        {
          keymap: keymap.compiled,
          ...terminalOptions(current),
          onCommitted: firstCommit,
          ...(inspect === undefined ? {} : { onFrameAccessibility: inspect }),
          nativeTrustCache: join(home, "cache", "native-trust.json"), // no re-hash of the binary
          tailwind: themeTailwind(theme, current.theme.overrides),
        },
      );
    };
    // A changed binding replaces the running keymap; changed terminal options or presentation remount the app; the stores outlive it.
    let mounted = mountKey(config);
    let rebinding = false;
    actions.provide({ id: "app.redraw", run: redraw });
    actions.provide(restartAction(args, workspace, client, restart, () => handle.exit()));
    const stopRebinding = configStore.subscribe(() => {
      const next = configStore.get();
      const keys = keysKey(next);
      if (keys !== keymap.key) {
        // The palette and the shortcut sheet read the registry: it follows the key settings.
        const shipped = shippedCatalog(next, NO_OVERRIDES).actions;
        actions.rekey(new Map(shipped.map((a) => [a.id, a.keys])));
        for (const problem of keyProblems(next)) postNotice(client, problem);
        if (!compiles(next)) return; // a keymap SyTUI refuses keeps the working one
        keymap = { key: keys, compiled: buildKeymap(next) };
        handle.setKeymap(keymap.compiled);
      }
      if (mountKey(next) === mounted) return;
      mounted = mountKey(next);
      rebinding = true;
      handle.exit();
    });
    diagnostics.hold();
    closeOnSignals(() => handle.exit()); // before the mount: a signal in between would leave raw mode
    handle = mount();
    let attachFailure: { readonly error: unknown } | undefined;
    const failed = (error: unknown): void => {
      attachFailure = { error };
      handle.exit();
    };
    // Attached after the late features are in: none misses what the runtime sends.
    const connect = (): void => {
      setImmediate(startConnecting);
      setTimeout(loadStately, 50).unref(); // before any approval
    };
    void late.done.then(connect, failed);
    if (ready !== undefined)
      void followAttach(ready, {
        session,
        store,
        early,
        arrived: late.done,
        failed,
        launch: {
          control,
          carry: [intake, hars],
          args,
          where: { home, workspace },
          config: configStore,
          client,
          actions,
          diagnostics,
          startProblems,
        },
      });
    let receipt = await handle.waitUntilExit();
    while (rebinding) {
      rebinding = false;
      handle = mount();
      receipt = await handle.waitUntilExit();
    }
    terminalReleased(); // an uncaught error throws here, which keeps the resume record
    const kept = (await privates.erase(control))?.message;
    diagnostics.release();
    stopRebinding();
    stopPolicy();
    themes.stop();
    late.stop();
    uninstall();
    const printed = exitResumeHint({ client, config: configStore, workspace, fixture });
    client.dispose();
    unbind();
    if (attachFailure !== undefined) throw attachFailure.error;
    if (receipt.error !== null) throw receipt.error; // SyTUI reports a failed run in the receipt
    finishQuit(restart.argv === undefined ? printed : undefined, kept); // a crash threw above and keeps the resume record
  } finally {
    diagnostics.release();
    settings.close();
    await dropRunPlugins?.();
    // A frozen runtime must not hold the exit: closing only detaches this client, and the process exits next.
    await Promise.race([session.close(), new Promise((done) => setTimeout(done, CLOSE_GRACE_MS))]);
  }
  if (restart.argv !== undefined) process.exitCode = await relaunch(restart.argv);
}

// SyTUI's stylesheet worker keeps a port referenced: a settled client must exit itself.
main()
  .then(endProcess)
  .catch((error: unknown) => {
    cancelEarlyLaunch();
    exitIfUsage(error);
    exitFatal(error);
  });
