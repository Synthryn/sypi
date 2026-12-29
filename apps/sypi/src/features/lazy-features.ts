import { detectEnvironment } from "@synthryn/sytui";
import { unprovided } from "../actions/defaults.ts";
import { bundledActions } from "../client-extensions/modules.ts";
import type { Settings } from "../config/settings.ts";
import type { DestinationsSource } from "../runtime/destinations.ts";
import type { ExtensionsSource } from "../runtime/extensions.ts";
import type { MemorySource } from "../runtime/memory.ts";
import type { ModelsSource } from "../runtime/models.ts";
import type { ProfileAdmin } from "../runtime/profile-admin.ts";
import type { ProfileEditorSource } from "../runtime/profile-editor.ts";
import type { RuntimeControl } from "../runtime/control.ts";
import type { ThemeChoice } from "./onboarding/page.ts";
import type { Feature, FeatureContext } from "./feature.ts";
import type { usageFeature } from "./usage/index.tsx";
import { ADDRESS_VIEW } from "./addresses/model.ts";
import { CHANGES_REVIEW_OPEN } from "./changes-review/ids.ts";
import { FIND_OPEN } from "./find-bar/shortcut.ts";
import { INSTRUCTIONS_PREVIEW, INSTRUCTIONS_RELOAD } from "./instructions/ids.ts";
import { followProfiles, type FollowedProfiles } from "./profiles/follow.ts";
import { SESSION_HANDOFF } from "./handoff/model.ts";
import { installFeatures } from "./index.ts";
import { lazyFeature } from "./lazy.ts";

// Rarely used features are imported and installed the first time one of their actions runs (see `lazy.ts`). The action
// entries below are what the palette, the slash menu and the key bindings see until then; each
// must match what the real feature registers (`lazy-features.test.ts` checks they do).

/**
 * Every feature the first frame does not draw, loaded once `painted` resolves (`now` loads them at
 * once). Their keys and slash names are the declared actions nothing handles yet and the bundled
 * packages' ones: a press or command that comes first loads them and then runs.
 */
export function lazyArrivals(
  context: FeatureContext,
  painted: Promise<unknown>,
  load: () => Promise<readonly Feature[]>,
): {
  readonly done: Promise<void>;
  readonly now: () => Promise<void>;
  readonly stop: () => void;
} {
  let install!: () => void | Promise<void>;
  const stop = lazyFeature({
    id: "arrivals",
    actions: ({ actions, config }) => [
      ...actions.list().filter(unprovided),
      ...bundledActions(config.get().keys).filter((meta) => actions.get(meta.id) === undefined),
    ],
    build: async () => {
      const features = await load();
      return { id: "arrivals", install: (into) => installFeatures(into, features) };
    },
    early(_context, put) {
      install = put;
      return () => undefined;
    },
  }).install(context);
  const now = async (): Promise<void> => await install();
  const done = painted.then(now);
  // A slash name only a late feature knows is looked up again once they are in.
  context.actions.hold(done);
  return { done, now, stop };
}

/** tmux, zellij and the rest: it installs at once inside one, because the title follows the session. */
export const lazyMultiplexers = (): Feature =>
  lazyFeature({
    id: "multiplexers",
    actions: [
      {
        id: "multiplexers.layout",
        title: "Workspace layout (agent, editor, git)",
        slash: ["workspace-layout"],
      },
      { id: "multiplexers.shell", title: "Open a shell pane", slash: ["shell-pane"] },
    ],
    build: async () => (await import("./multiplexers/index.ts")).multiplexersFeature(),
    early(_context, install) {
      if (detectEnvironment({ environment: process.env }).multiplexer.value !== undefined)
        void install();
      return () => undefined;
    },
  });

export const lazyReplay = (): Feature =>
  lazyFeature({
    id: "session-replay",
    actions: [
      { id: "session.timeline", title: "Session timeline", slash: ["timeline"], owner: "core" },
    ],
    build: async () => (await import("./session-replay/index.tsx")).sessionReplay,
  });

export const lazyOriginals = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "originals",
    actions: [{ id: "originals.open", title: "Original output", palette: false }],
    build: async () => (await import("./originals/index.tsx")).originalsFeature(deps),
  });

export const lazyHandoff = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "handoff",
    actions: [{ id: SESSION_HANDOFF, title: "Hand off to a fresh session", slash: ["handoff"] }],
    build: async () => (await import("./handoff/index.tsx")).handoffFeature(deps),
  });

export const lazyAddresses = (deps: { readonly control: RuntimeControl }): Feature =>
  lazyFeature({
    id: "addresses",
    actions: [{ id: ADDRESS_VIEW, title: "View address", palette: false }],
    build: async () => (await import("./addresses/index.tsx")).addressesFeature(deps),
  });

/** The page loads on first use; inheritance and the active profile are followed from the start. */
export function lazyProfiles(deps: {
  readonly settings: Settings;
  readonly home: string;
  readonly admin: ProfileAdmin;
  readonly onAttach?: (listener: () => void) => () => void;
}): Feature {
  let followed: FollowedProfiles;
  return lazyFeature({
    id: "profiles",
    actions: [{ id: "profile.pick" }],
    build: async () =>
      (await import("./profiles/index.tsx")).profilesFeature({ ...deps, followed }),
    early(context) {
      followed = followProfiles(context, deps);
      return followed.stop;
    },
  });
}

/** For every start after the first run, which `client.ts` installs outright. */
export const lazyOnboarding = (deps: {
  readonly settings: Settings;
  readonly themes: () => readonly ThemeChoice[];
  readonly admin: ProfileAdmin;
  readonly extensions: ExtensionsSource;
  readonly models: ModelsSource;
}): Feature =>
  lazyFeature({
    id: "onboarding",
    actions: ({ config }) => [
      {
        id: "onboarding.run",
        title: config.get().onboarding.text["runTitle"] ?? "Run onboarding",
        slash: ["onboarding"],
      },
    ],
    build: async () =>
      (await import("./onboarding/index.tsx")).onboardingFeature({ ...deps, auto: false }),
  });

interface SetupSources {
  readonly destinations: DestinationsSource;
  readonly editor: ProfileEditorSource;
  readonly extensions: ExtensionsSource;
}

export const lazyForgeSetup = (deps: SetupSources): Feature =>
  lazyFeature({
    id: "forge-setup",
    actions: [
      { id: "forge-setup.open", title: "Connect a Git host" },
      { id: "forge-setup.open-api", title: "Connect a Git API" },
    ],
    build: async () => (await import("./forge-setup/index.tsx")).forgeSetupFeature(deps),
  });

export const lazyTrackerSetup = (deps: SetupSources): Feature =>
  lazyFeature({
    id: "tracker-setup",
    actions: [{ id: "tracker-setup.open", title: "Connect a work tracker" }],
    build: async () => (await import("./tracker-setup/index.tsx")).trackerSetupFeature(deps),
  });

export const lazyHttpSetup = (deps: SetupSources): Feature =>
  lazyFeature({
    id: "http-setup",
    actions: [{ id: "http-setup.open", title: "Connect an HTTP API" }],
    build: async () => (await import("./http-setup/index.tsx")).httpSetupFeature(deps),
  });

export const lazyMemory = (deps: { readonly source: MemorySource }): Feature =>
  lazyFeature({
    id: "memory",
    actions: [{ id: "memory.open", title: "Memory", slash: ["memory"] }],
    build: async () => (await import("./memory/index.ts")).memoryFeature(deps),
  });

export const lazyInstructions = (deps: {
  readonly control: RuntimeControl;
  readonly admin: ProfileAdmin;
}): Feature =>
  lazyFeature({
    id: "instructions",
    actions: [
      {
        id: INSTRUCTIONS_PREVIEW,
        title: "Preview next-request instructions",
        slash: ["instructions"],
      },
      { id: INSTRUCTIONS_RELOAD, title: "Reload rule files", palette: false },
    ],
    build: async () => (await import("./instructions/index.tsx")).instructionsFeature(deps),
  });

export const lazyUsage = (deps: Parameters<typeof usageFeature>[0]): Feature =>
  lazyFeature({
    id: "usage",
    actions: [
      { id: "usage.receipts.open", title: "Saved requests and receipts", slash: ["receipts"] },
      { id: "usage.open", title: "Usage and context", slash: ["usage"] },
      { id: "usage.resetSpend", title: "Spend a saved rate-limit reset" },
    ],
    build: async () => (await import("./usage/index.tsx")).usageFeature(deps),
  });

export const lazyFindBar = (): Feature =>
  lazyFeature({
    id: "find-bar",
    actions: [{ id: FIND_OPEN }],
    build: async () => (await import("./find-bar/index.tsx")).findBarFeature,
  });

export const lazyChangesReview = (deps: { readonly home: string }): Feature =>
  lazyFeature({
    id: "changes-review",
    actions: [{ id: CHANGES_REVIEW_OPEN, title: "Review changes", slash: ["changes"] }],
    build: async () => (await import("./changes-review/index.tsx")).changesReviewFeature(deps),
  });
