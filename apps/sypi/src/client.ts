import { createEffortOnce, withEffortOnce } from "./features/effort/once.ts";
import { existsSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { detectEnvironment, run, type SytuiHandle } from "sytui";
import { hostname } from "node:os";
import { keyBindings, registerDefaultActions, shippedCatalog } from "./actions/defaults.ts";
import { NO_OVERRIDES } from "./actions/catalog.ts";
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
import { beginEarlyLaunch, cancelEarlyLaunch, waitForRuntimeExit } from "./runtime/attach.ts";
import { parseArguments, runtimeArguments, USAGE } from "./runtime/launch-args.ts";
import { withWorkspaceSwitch } from "./runtime/workspace-switch.ts";
import {
  adoptSession,
  CONNECTING_SESSION,
  pendingSession,
  type PendingSession,
} from "./runtime/pending.ts";
import type { RuntimeSession } from "./runtime/connect.ts";
import { resumeLastSession } from "./features/session-commands/resume-last.ts";
import { systemEntryText } from "./features/session-commands/marker.ts";
import { enableTooltips, tooltipsReady } from "./ui/tooltips.ts";
import { FIRST_SCREEN, installFeatures } from "./features/index.ts";
import { approvalsFeature } from "./features/approvals/index.ts";
import { selectApprovalQueue } from "./features/approvals/model.ts";
import { settingChanges } from "./features/ask/setting-change.ts";
import { agentToolFeatures } from "./features/agent-tools/index.ts";
import { subscriptionFeature } from "./features/subscription/index.ts";
import { ProfileStore } from "./features/profiles/store.ts";
import { createStatusline } from "./features/statusline/index.tsx";
import { createTranscriptFeature } from "./features/transcript/index.ts";
import { createComposerFeature, withMentions } from "./features/composer/index.ts";
import { catalogSource, followRuntimePolicy } from "./runtime/policy.ts";
import { createHarIntake, harFeature, withHars } from "./features/har/index.tsx";
import { isRemote } from "./features/environment/host.ts";
import {
  createImageIntake,
  imagesFeature,
  localImageSource,
  modelVision,
  withImages,
} from "./features/images/index.tsx";
import { localSources, runtimeSources } from "./features/composer/sources.ts";
import { runControlFeature } from "./features/run-control/index.ts";
import { sessionCommandsFeature } from "./features/session-commands/index.ts";
import { subagentsFeature } from "./features/subagents/index.ts";
import { queueFeature } from "./features/queue/index.ts";
import { quitFeature } from "./features/quit/index.ts";
import { createAppStore } from "./state/app-state.ts";
import { createClientStore } from "./state/client-store.ts";
import { createStore } from "./state/create-store.ts";
import { tailwindThemeCss } from "./theme/css.ts";
import { tailwindOptions } from "./theme/snapshot.ts";
import { applyOverrides, buildCatalog } from "./theme/registry.ts";
import { followThemeFolder, publishThemesDirectory } from "./theme/live.ts";
import { loadUserThemes } from "./theme/spec.ts";
import { builtinThemes } from "./theme/themes/builtin.ts";
import { diagnostics } from "./diagnostics.ts";
import { inspectWriter } from "./inspect.ts";
import { installSubagentsLater } from "./runtime/fixture-scenario.ts";
import { connectRuntimeFor, fixtureName, stateDirectoryFor } from "./runtime/open.ts";

/** What SyTUI reads once at start: the keymap and the terminal environment options; a change remounts. */
const bindingsKey = (c: SypiConfig): string => JSON.stringify([keyBindings(c), terminalOptions(c)]);
const terminalOptions = ({ environment: e }: SypiConfig) => ({
  copyOnSelect: e.copyOnSelect,
  mouse: e.mouse,
  hyperlinks: e.hyperlinks,
  frameBudgetMs: e.frameBudgetMs,
  notifications: e.notifications,
  copyHosts: e.copyHosts,
  // "auto" stays unsent so SYTUI_RENDERER and NO_COLOR can still pick the renderer.
  ...(e.renderer === "auto" ? {} : { renderer: e.renderer }),
  ...(e.colorDepth === undefined ? {} : { colorDepth: e.colorDepth }),
  ...(e.locale === undefined ? {} : { locale: e.locale }),
});
/** Longest the exit waits for the runtime connection to close. */
const CLOSE_GRACE_MS = 500;

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const env = process.env;
  const fixture = args.fixture === undefined ? undefined : await fixtureName(args.fixture);
  if (args.fixtureApproval !== undefined && !["auto", "manual"].includes(args.fixtureApproval))
    throw new Error(USAGE);
  const workspace = realpathSync(args.workspace ?? env["INIT_CWD"] ?? process.cwd());
  if (!statSync(workspace).isDirectory()) throw new Error(`${workspace} is not a directory`);
  const home = sypiHome(env);
  if (args.config !== undefined && !existsSync(args.config))
    throw new Error(`cannot read config ${args.config}: no such file`);
  const settings = new Settings({
    registry: SETTINGS,
    onError: (error) => diagnostics.report(String(error)),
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
  const loadingThemes = loadUserThemes(config.theme.directory); // overlaps the runtime's start; a failure later cancels it
  const state = fixture === undefined ? stateDirectoryFor(args) : undefined;
  if (state !== undefined) {
    publishThemesDirectory(state, config.theme.directory); // the runtime hands it to plugins that draw in a user theme
    beginEarlyLaunch(
      state,
      workspace,
      runtimeArguments(
        state,
        workspace,
        config.runtime.toolHeartbeatMs,
        args.fixtureProvider,
        config.runtime.access,
        args.fixtureScenario,
      ),
    );
  }
  const user = await loadingThemes;
  const initial = buildCatalog(builtinThemes(), user.specs, user.problems);
  const active = initial.get(config.theme.id);
  if (active === undefined) {
    throw new Error(
      `unknown theme "${config.theme.id}"; available: ${initial.themes.map((t) => t.id).join(", ")}`,
    );
  }
  for (const problem of [...settings.problems.map(formatProblem), ...initial.problems]) {
    diagnostics.report(problem);
  }
  // A bad key setting stops the launch with its reason; the first mount reuses this compile.
  let keymap = { key: bindingsKey(config), compiled: buildKeymap(config) };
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
      {
        // Read when an action runs, so a changed setting applies without reconnecting.
        policy: () => {
          const { enableScope, settleMode, purgeOnRemove } = configStore.get().extensions;
          return { enableScope, settleMode, purgeOnRemove };
        },
      },
      (entry) => systemEntryText(configStore.get().session, entry),
    );
  // The screen is drawn at once on a stand-in session; the runtime's attach finishes behind it.
  // The connection (its code, the handshake, the first snapshot) starts once the first frame is
  // painted: its work would otherwise compete with drawing the screen.
  let startConnecting!: () => void;
  const drawn = new Promise<void>((begin) => {
    startConnecting = begin;
  });
  let firstCommit!: () => void;
  const committed = new Promise<void>((begin) => {
    firstCommit = begin;
  });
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
      released: () => waitForRuntimeExit(stateDirectoryFor(args)),
    });
  } else {
    // Not a static import: only a fixture run needs the scripted runtime.
    const { fixtureSession } = await import("./runtime/fixture.ts");
    session = fixtureSession(fixture, workspace, client, {
      autoApproveMs: args.fixtureApproval === "manual" ? false : 1500,
      onError: (error) => diagnostics.report(`fixture failed: ${String(error)}`),
    });
  }
  try {
    const store = createAppStore({
      themeId: config.theme.id,
      runtime: ready === undefined ? session.status : undefined,
    });
    // Typing and sending work at once; both belong to the session the runtime opens.
    if (ready !== undefined) client.switchSession(CONNECTING_SESSION);
    const unbind = bindSettings(settings, home, { config: configStore, app: store });
    settings.start();
    // File mentions in a prompt become attachments the runtime reads; `!` lines run in the runtime.
    const sources = localSources(() => store.get().directories ?? [], state);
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
    const effortOnce = createEffortOnce(); // a one-prompt effort ends when that prompt is admitted
    const mentions = { config: configStore, workspace, sources, intake };
    const control = withEffortOnce(withMentions(withPictures, mentions), effortOnce);
    const composer = createComposerFeature(runtimeSources(sources, control), intake, hars);
    const runControl = runControlFeature({ client, control, config: configStore });
    const approvals = approvalsFeature({ client, control });
    const subscription = subscriptionFeature({ source: session.subscription });
    // The runtime masks and resumes by the user's settings, so it hears about them now and on change.
    const settingsCatalog = catalogSource(SETTINGS, settings, {
      extensions: session.extensions,
      editor: session.admin.editor,
    });
    const stopPolicy = followRuntimePolicy(session, configStore, client, settingsCatalog);
    void settingsCatalog.refresh();
    const sessionCommands = sessionCommandsFeature({ client, control });
    const subagents = subagentsFeature({ source: session.subagents });
    const actions = createActionRegistry(() => {
      const phase = runControl.run.view().phase;
      return {
        activeSessionId: client.get().activeSessionId,
        overlayOpen: approvals.approvals.menuOpen.current,
        approvalPending: selectApprovalQueue(client.get()).current !== undefined,
        running: phase === "running" || phase === "stopping" || phase === "stopFailed",
      };
    });
    const profileStore = new ProfileStore(home, SETTINGS);
    let handle!: SytuiHandle;
    // SyTUI reports a commit before the frame is written, and `whenIdle` cannot be awaited from
    // inside that callback, so the wait starts from this promise's continuation.
    void committed
      .then(() => handle.whenIdle())
      .catch(() => undefined) // a closed app has nothing left to wait for
      .then(() => setImmediate(startConnecting));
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
      runControl.feature,
      approvals.feature,
      ...agentToolFeatures({ control, changes: settingChanges(settings, SETTINGS) }),
      subscription.feature,
      sessionCommands,
      subagents.feature,
      queueFeature({ source: session.queue }).feature,
      quitFeature({ source: session.exit, exit: () => handle.exit() }).feature,
    ]);
    // What is not on the first screen (settings, library, models, extensions...) loads before it is
    // drawn: installing it afterwards re-lays the screen out under the pointer, and a click that
    // lands in that window is lost.
    const { lateFeatures } = await import("./late-features.ts");
    const uninstallLate = installFeatures(
      context,
      lateFeatures({
        settings,
        catalog,
        home,
        session,
        control,
        effortOnce,
        config: configStore,
        profiles: () => profileStore.list(),
        onboard: fixture === undefined,
        ...(fixture === undefined ? { stateDirectory: stateDirectoryFor(args) } : {}),
      }),
    );
    const inspect = inspectWriter(process.env);
    const mount = (): SytuiHandle => {
      const current = configStore.get();
      const theme = catalog.get(store.get().themeId) ?? active;
      const key = current === config ? keymap.key : bindingsKey(current); // the first mount's config is the one just compiled
      if (keymap.key !== key) keymap = { key, compiled: buildKeymap(current) };
      return run(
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
          tailwind: tailwindOptions(
            tailwindThemeCss(applyOverrides(theme, current.theme.overrides)),
          ),
        },
      );
    };
    // SyTUI compiles the keymap when the app starts, so a changed binding remounts the app on the
    // new keymap; every store (transcript, drafts, slots) lives outside it and carries over.
    let mountedBindings = keymap.key;
    let rebinding = false;
    const stopRebinding = configStore.subscribe(() => {
      const next = configStore.get();
      const key = bindingsKey(next);
      if (key === mountedBindings) return;
      // The palette and the shortcut sheet read the registry: it follows the key settings.
      actions.rekey(new Map(shippedCatalog(next, NO_OVERRIDES).actions.map((a) => [a.id, a.keys])));
      try {
        buildKeymap(next);
      } catch {
        return; // an invalid chord keeps the working keymap
      }
      mountedBindings = key;
      rebinding = true;
      handle.exit();
    });
    diagnostics.hold();
    tooltipsReady.set(false);
    handle = mount();
    void drawn.finally(enableTooltips);
    // The stand-in session is replaced once the runtime attached; its failure ends the run as before.
    let attachFailure: { readonly error: unknown } | undefined;
    const followAttach = async (pending: Promise<RuntimeSession>): Promise<void> => {
      let real: RuntimeSession;
      try {
        real = await pending;
      } catch (error) {
        attachFailure = { error };
        handle.exit();
        return;
      }
      store.set((current) => ({ ...current, runtime: real.status }));
      await early?.settled(); // a prompt sent before the attach clears its own draft first
      const opened = await resumeLastSession(real, { home, workspace }, configStore, diagnostics);
      adoptSession(client, opened);
    };
    if (ready !== undefined) void followAttach(ready);
    let receipt = await handle.waitUntilExit();
    while (rebinding) {
      rebinding = false;
      handle = mount();
      receipt = await handle.waitUntilExit();
    }
    diagnostics.release();
    stopRebinding();
    stopPolicy();
    themes.stop();
    uninstallLate();
    uninstall();
    client.dispose();
    unbind();
    if (attachFailure !== undefined) throw attachFailure.error;
    if (receipt.error !== null) throw receipt.error; // SyTUI reports a failed run in the receipt
  } finally {
    diagnostics.release();
    settings.close();
    // A frozen runtime must not hold the exit: closing only detaches this client, and the process exits next.
    await Promise.race([session.close(), new Promise((done) => setTimeout(done, CLOSE_GRACE_MS))]);
  }
}

// SyTUI's stylesheet worker keeps a port referenced: a settled client must exit itself.
main()
  .then(() => process.exit())
  .catch((error: unknown) => {
    cancelEarlyLaunch();
    process.stderr.write(`sypi: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
