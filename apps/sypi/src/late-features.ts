import { todoBoardFeature } from "./features/todos/board/index.tsx";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { Settings } from "./config/settings.ts";
import type { SypiConfig } from "./config/schema.ts";
import { DEFERRED } from "./features/deferred.ts";
import {
  createTerminalStatusFeature,
  terminalStatusFeature,
} from "./features/terminal-status/index.ts";
import { bundlesFeature } from "./features/bundles/index.tsx";
import { createAppBundleHost } from "./features/bundles/host.ts";
import { createPromptsFeature } from "./features/prompts/index.tsx";
import {
  createNotificationsFeature,
  notificationsFeature,
} from "./features/notifications/index.tsx";
import { directoriesFeature } from "./features/directories/index.tsx";
import { lazyAddresses, lazyHandoff, lazyOriginals, lazyReplay } from "./features/lazy-features.ts";
import { createContextMenuFeature } from "./features/context-menu/index.tsx";
import { createPaletteFeature } from "./features/palette/index.tsx";
import { changesReviewFeature } from "./features/changes-review/index.tsx";
import { destinationsFeature } from "./features/destinations/index.tsx";
import { forgeSetupFeature } from "./features/forge-setup/index.tsx";
import { httpSetupFeature } from "./features/http-setup/index.tsx";
import { trackerSetupFeature } from "./features/tracker-setup/index.tsx";
import { pluginCredentialsFeature } from "./features/plugin-credentials/index.tsx";
import { pluginEditorFeature } from "./features/plugin-editor/index.ts";
import { pluginHandoffFeature } from "./features/plugin-handoff/index.ts";
import { pluginPermissionFeature } from "./features/plugin-permission/index.ts";
import { pluginUrlFeature } from "./features/plugin-url/index.tsx";
import { pluginSecretsFeature } from "./features/plugin-secrets/index.tsx";
import { pluginGhostFeature } from "./features/plugin-ghost/index.ts";
import { pluginSettingsFeature } from "./features/plugin-settings/index.tsx";
import { createClientExtensions } from "./client-extensions/manager.ts";
import { clientModules } from "./client-extensions/modules.ts";
import { addressKindsFeature } from "./features/addresses/kinds.ts";
import { extensionsFeature } from "./features/extensions/index.tsx";
import type { Feature } from "./features/feature.ts";
import { goalFeature } from "./features/goal/index.tsx";
import { grantsFeature } from "./features/grants/index.tsx";
import { createToolSwitches } from "./features/grants/tool-switches.ts";
import { findBarFeature } from "./features/find-bar/index.tsx";
import { homeFeature } from "./features/home/index.tsx";
import { recapFeature } from "./features/session-commands/recap.ts";
import { instructionsFeature } from "./features/instructions/index.tsx";
import { libraryFeature } from "./features/library/index.tsx";
import { setCheckpointLoader, setRecentLoader } from "./shell/shell-client.ts";
import { savedCheckpoints } from "./shell/workspace-checkpoints.ts";
import { forkFeature } from "./features/fork/index.tsx";
import { projectsFeature } from "./features/projects/index.tsx";
import { promptHistoryFeature } from "./features/prompt-history/index.tsx";
import { mcpFeature } from "./features/mcp/index.tsx";
import { memoryFeature } from "./features/memory/index.ts";
import { launchFeature } from "./features/launch/index.tsx";
import { leftoversFeature } from "./features/leftovers/index.ts";
import { effortFeature } from "./features/effort/index.ts";
import type { EffortOnce } from "./features/effort/once.ts";
import { modelRoleSettings } from "./config/domains/model-roles.ts";
import { modelsRecent } from "./config/domains/models-extra.ts";
import { modelsCatalogHintDismissed, modelsSources } from "./config/domains/models-catalogs.ts";
import { modelsFeature } from "./features/models/index.tsx";
import { sessionSlashFeature } from "./features/session-commands/slash.ts";
import { slashCommandsFeature } from "./features/slash-commands/index.tsx";
import { onboardingFeature } from "./features/onboarding/index.tsx";
import { pluginNoticesFeature } from "./features/plugin-notices/index.ts";
import { pluginStatusFeature } from "./features/plugin-status/index.ts";
import { pluginViewsFeature } from "./features/plugin-views/index.tsx";
import { planModeFeature } from "./features/plan-mode/index.ts";
import { profilesFeature } from "./features/profiles/index.tsx";
import { settingsFeature } from "./features/settings/index.tsx";
import { skillsFeature } from "./features/skills/index.tsx";
import { skillUsesIn } from "./features/skills/uses.ts";
import { skillRoots } from "./features/composer/shell.ts";
import { homeFolderFeature } from "./features/home-folder/index.ts";
import { printOnExitFeature } from "./features/print-on-exit/index.ts";
import { themeSchemeFeature } from "./features/theme-scheme/index.ts";
import { themeStudioFeature } from "./features/themes/index.tsx";
import { reloadFeature } from "./features/reload/index.ts";
import { vimToggleFeature } from "./features/key-presets/vim-toggle.ts";
import { uiModeFeature } from "./features/ui-mode/index.ts";
import { modelPresets } from "./config/domains/model-presets.ts";
import { contextWindows, effortDefault, modelTiers } from "./config/domains/model-tuning.ts";
import { draftEditorFeature } from "./features/draft-editor/index.tsx";
import { keyTogglesFeature } from "./features/key-toggles/index.ts";
import { lazyTour } from "./features/tour/lazy.ts";
import { usageFeature } from "./features/usage/index.tsx";
import { updateFeature } from "./features/update/index.ts";
import type { RuntimeSession } from "./runtime/connect.ts";
import type { RuntimeControl } from "./runtime/control.ts";
import { listSkills } from "./runtime/skills.ts";
import type { Store } from "./state/create-store.ts";
import type { ThemeCatalog } from "./theme/registry.ts";
import { dockPillsFeature } from "./features/dock-pills/index.tsx";
import { tokenRateFeature } from "./features/token-rate/index.ts";

/**
 * The features that are not on the first screen: settings, profiles, the session library, models,
 * extensions and the rest. They load after the shell is drawn, so the composer is up sooner.
 */
export function lateFeatures(deps: {
  readonly settings: Settings;
  readonly catalog: ThemeCatalog;
  readonly home: string;
  readonly session: RuntimeSession;
  readonly control: RuntimeControl;
  readonly effortOnce: EffortOnce;
  readonly config: Store<SypiConfig>;
  /** The palette lists these profiles. */
  readonly profiles: () => readonly string[];
  /** Open onboarding on install when it was never finished; false for fixtures and scripted runs. */
  readonly onboard: boolean;
  /** The runtime's state folder (absent for fixtures): packages keep their own files under `data/`. */
  readonly stateDirectory?: string;
  /** Resolves once the runtime holds the settings saved so far. */
  readonly settled?: () => Promise<void>;
  /** Settles once the real runtime replaced the stand-in session; absent when it was there from the start. */
  readonly connected?: Promise<unknown>;
}): Feature[] {
  const { settings, catalog, home, session, control, config } = deps;
  const bundles = createAppBundleHost(settings, session.mcp);
  const attached =
    session.onAttach === undefined ? {} : { onAttach: session.onAttach.bind(session) };
  return [
    ...DEFERRED.map((feature) => {
      if (feature.id === "prompts")
        return createPromptsFeature({
          bundleDirs: () => bundles.promptDirectories(),
          runtime: () => ({ control, models: session.models, once: deps.effortOnce }),
        });
      if (feature.id === "palette") return createPaletteFeature({ profiles: deps.profiles, home });
      if (feature.id === "context-menu") return createContextMenuFeature({ home });
      if (feature === terminalStatusFeature)
        return createTerminalStatusFeature({
          children: session.subagents.agents,
          usage: () => control.usage,
        });
      if (feature === notificationsFeature)
        return createNotificationsFeature({ outside: session.queue.outside });
      return feature;
    }),
    launchFeature({ settings }),
    homeFolderFeature({
      settings,
      workspace: realpathSync(session.status.workspace),
    }).feature,
    updateFeature({ settings }),
    vimToggleFeature({ settings }),
    reloadFeature(),
    uiModeFeature({ settings }),
    keyTogglesFeature({ settings }),
    draftEditorFeature(),
    goalFeature({ control }),
    todoBoardFeature({ control }),
    pluginNoticesFeature({ control }),
    changesReviewFeature(),
    lazyReplay(),
    settingsFeature({ settings, catalog }),
    themeStudioFeature({ catalog }),
    themeSchemeFeature({ catalog }),
    printOnExitFeature(),
    profilesFeature({ settings, home, admin: session.admin, ...attached }),
    grantsFeature({
      source: session.admin.grants,
      tools: createToolSwitches(settings),
      ...attached,
    }),
    destinationsFeature({ source: session.admin.destinations }),
    pluginCredentialsFeature({ source: session.admin.destinations }),
    pluginEditorFeature({ control }),
    pluginUrlFeature({ control }),
    pluginHandoffFeature({ control }),
    pluginPermissionFeature({ control }),
    ...(session.pluginSecrets === undefined
      ? []
      : [pluginSecretsFeature({ source: session.pluginSecrets })]),
    pluginSettingsFeature({ extensions: session.extensions, editor: session.admin.editor }),
    forgeSetupFeature({
      destinations: session.admin.destinations,
      editor: session.admin.editor,
      extensions: session.extensions,
    }),
    trackerSetupFeature({
      destinations: session.admin.destinations,
      editor: session.admin.editor,
      extensions: session.extensions,
    }),
    httpSetupFeature({
      destinations: session.admin.destinations,
      editor: session.admin.editor,
      extensions: session.extensions,
    }),
    onboardingFeature({
      settings,
      themes: () => catalog.themes,
      admin: session.admin,
      extensions: session.extensions,
      models: session.models,
      auto: deps.onboard,
    }),
    lazyTour({ settings }),
    memoryFeature({ source: session.memory }),
    extensionsFeature({
      source: session.extensions,
      settings,
      // Only the real runtime knows: the stand-in has no catalogue, and its empty answer would
      // record a home with history as new. A runtime without one leaves the question open.
      hadHistory: async () => {
        await deps.connected;
        if (control.library === undefined) throw new Error("no session catalogue");
        return (await control.library.list()).length > 0;
      },
      clients: (context) =>
        createClientExtensions({
          context,
          control,
          home,
          loaders: clientModules,
          ...(session.pluginViews === undefined ? {} : { views: session.pluginViews }),
          ...(deps.stateDirectory === undefined
            ? {}
            : { dataRoot: join(deps.stateDirectory, "data") }),
        }),
      ...(session.pluginProfile === undefined || session.pluginViews === undefined
        ? {}
        : { profile: { source: session.pluginProfile, views: session.pluginViews } }),
    }),
    bundlesFeature({ host: bundles, settings }),
    mcpFeature({
      source: session.mcp,
      ...(session.mcpContext === undefined ? {} : { context: session.mcpContext }),
      ...attached,
    }),
    ...(session.pluginViews === undefined
      ? []
      : [
          pluginViewsFeature({
            views: session.pluginViews,
            extensions: session.extensions,
            ...(deps.stateDirectory === undefined
              ? {}
              : { dataRoot: join(deps.stateDirectory, "data") }),
          }),
          pluginStatusFeature({ views: session.pluginViews }),
          pluginGhostFeature({ views: session.pluginViews, settings }),
          planModeFeature({ views: session.pluginViews, control, models: session.models }),
        ]),
    skillsFeature({
      source: session.skills(() =>
        listSkills(session.status.workspace, skillRoots(config.get().composer.skillRoots)),
      ),
      uses: skillUsesIn(home),
      ...attached,
    }),
    effortFeature({ source: session.models, once: deps.effortOnce }),
    modelsFeature({
      source: session.models,
      bindRole: (role, binding) => {
        const definition = modelRoleSettings[role];
        const scope = settings.profile === undefined ? "global" : "profile";
        const saved = settings.set(definition, binding, scope);
        return saved.ok || settings.set(definition, binding, "live").ok
          ? { ok: true }
          : { ok: false, reason: saved.message };
      },
      savePresets: (presets) => {
        const scope = settings.profile === undefined ? "global" : "profile";
        const saved = settings.set(modelPresets, presets, scope);
        return saved.ok || settings.set(modelPresets, presets, "live").ok
          ? { ok: true }
          : { ok: false, reason: saved.message };
      },
      setTier: (tier, value) => {
        const saved = settings.set(tier.setting, value, "global");
        return saved.ok || settings.set(tier.setting, value, "live").ok
          ? { ok: true }
          : { ok: false, reason: saved.message };
      },
      setModelTier: (model, tier) => {
        const { [model]: _old, ...rest } = settings.get(modelTiers);
        const next = tier === undefined ? rest : { ...rest, [model]: tier };
        const scope = settings.profile === undefined ? "global" : "profile";
        const saved = settings.set(modelTiers, next, scope);
        return saved.ok || settings.set(modelTiers, next, "live").ok
          ? { ok: true }
          : { ok: false, reason: saved.message };
      },
      setContextWindow: (model, tokens) => {
        const { [model]: _old, ...rest } = settings.get(contextWindows);
        const next = tokens === undefined ? rest : { ...rest, [model]: tokens };
        const scope = settings.profile === undefined ? "global" : "profile";
        const saved = settings.set(contextWindows, next, scope);
        return saved.ok || settings.set(contextWindows, next, "live").ok
          ? { ok: true }
          : { ok: false, reason: saved.message };
      },
      setSources: (sources) => {
        const scope = settings.profile === undefined ? "global" : "profile";
        const written = sources.join(",");
        const saved = settings.set(modelsSources, written, scope);
        return saved.ok || settings.set(modelsSources, written, "live").ok
          ? { ok: true }
          : { ok: false, reason: saved.message };
      },
      dismissCatalogHint: () => {
        const scope = settings.profile === undefined ? "global" : "profile";
        const saved = settings.set(modelsCatalogHintDismissed, true, scope);
        return saved.ok || settings.set(modelsCatalogHintDismissed, true, "live").ok
          ? { ok: true }
          : { ok: false, reason: saved.message };
      },
      ...(deps.settled === undefined ? {} : { settled: deps.settled }),
      setEffortDefault: (value) => {
        const scope = settings.profile === undefined ? "global" : "profile";
        const saved = settings.set(effortDefault, value as "auto", scope);
        return saved.ok || settings.set(effortDefault, value as "auto", "live").ok
          ? { ok: true }
          : { ok: false, reason: saved.message };
      },
      saveRecent: (keys) => {
        const scope = settings.profile === undefined ? "global" : "profile";
        if (!settings.set(modelsRecent, keys.join(","), scope).ok)
          settings.set(modelsRecent, keys.join(","), "live");
      },
    }),
    slashCommandsFeature({ models: session.models, mcp: session.mcp }),
    ...(session.leftovers === undefined
      ? []
      : [leftoversFeature({ source: session.leftovers }).feature]),
    libraryFeature({ control }),
    sessionSlashFeature({ control, settings, models: session.models }),
    forkFeature({ control }),
    {
      id: "session-list-source",
      install: ({ app }) => {
        // The catalogue connects after install, so it is read when the list loads.
        setRecentLoader(app, async () => (await control.library?.list()) ?? []);
        setCheckpointLoader(app, () => savedCheckpoints(control.library));
        return () => {
          setRecentLoader(app, undefined);
          setCheckpointLoader(app, undefined);
        };
      },
    },
    lazyHandoff({ control }),
    lazyAddresses({ control }),
    addressKindsFeature({ control, extensions: session.extensions }),
    directoriesFeature({ control }),
    promptHistoryFeature({ control }),
    usageFeature({
      control,
      resets: () => session.resets,
      models: session.models,
      mcp: () => session.mcp,
    }),
    homeFeature({ control, home }),
    recapFeature({ home }),
    projectsFeature({ home }),
    lazyOriginals({ control }),
    instructionsFeature({ control }),
    findBarFeature,
    tokenRateFeature(),
    dockPillsFeature(),
  ];
}
