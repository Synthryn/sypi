import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { StyleEnvironment } from "sytui";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { useDrawn } from "../../../../../apps/sypi/src/shell/sidebars.tsx";
import { mountFeature } from "../testing.tsx";
import { paletteFeature } from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { defaultMeta } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { onboardingFeature } from "../../../../../apps/sypi/src/features/onboarding/index.tsx";
import type { ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import { modelsFeature } from "../../../../../apps/sypi/src/features/models/index.tsx";
import {
  inMemoryExtensions,
  type ExtensionBundle,
  type ExtensionDetails,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryDestinations } from "../../../../../apps/sypi/src/runtime/destinations.ts";
import { inMemoryGrants, type StarterOffer } from "../../../../../apps/sypi/src/runtime/grants.ts";
import type { ProfileAdmin } from "../../../../../apps/sypi/src/runtime/profile-admin.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { inMemoryTransfer } from "../../../../../apps/sypi/src/runtime/profile-transfer.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** A package that asks for one capability, so a review has something to list. */
export const pkg = (id: string): ExtensionDetails => ({
  id,
  name: `${id[0]?.toUpperCase() ?? ""}${id.slice(1)} tools`,
  version: "1.0.0",
  description: `${id} things`,
  permissions: { mode: "required", capabilities: [`${id}.use`] },
  program: undefined,
  files: ["plugin-manifest.json"],
  commands: [{ name: id, description: `Run ${id}` }],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
});
export const BUNDLES: readonly ExtensionBundle[] = [
  {
    id: "minimal",
    title: "Minimal",
    icon: "code",
    description: "Everyday software work",
    plugins: ["alpha", "beta"],
  },
  {
    id: "developer",
    title: "Developer",
    icon: "code",
    description: "Search and fetch",
    plugins: ["beta", "gamma"],
  },
];
/** Three catalog packages and the two bundles that group them (beta is in both). */
export const bundleSource = (): ExtensionsSource =>
  inMemoryExtensions(
    Object.fromEntries(["alpha", "beta", "gamma"].map((id) => [`catalog:${id}`, pkg(id)])),
    [],
    BUNDLES,
  );

/** Two dark themes and two light ones: the step lists them in two columns. */
const THEMES = [
  { id: "synthryn", name: "Synthryn", scheme: "dark" },
  { id: "midnight", name: "Midnight", scheme: "dark" },
  { id: "paper", name: "Paper", scheme: "light" },
  { id: "github-light", name: "GitHub Light", scheme: "light" },
] as const;

/** What the General starter asks for: reading and editing files and one command, with the runtime's risk text. */
export const OFFER = (profileId: string, starter: StarterOffer["starter"]): StarterOffer => ({
  id: `offer-${profileId}`,
  profileId,
  starter,
  workspaceId: "workspace",
  incarnation: "incarnation",
  epoch: 1,
  selectors: [
    {
      family: "file",
      operations: ["read", "edit"],
      resource: { kind: "glob", path: "src/**" },
    },
    {
      family: "command",
      executable: "/usr/bin/git",
      cwd: { kind: "exact", path: "." },
      environmentDigest: "d",
      mode: "program-in-folder",
    },
  ],
  risk: "can change files and run git with any arguments in this workspace",
});

/** A runtime with one profile, a grants source that offers starters, and in-memory transfer. */
export function onboardingAdmin() {
  const editor = inMemoryProfileEditor({
    profiles: [{ id: "default", name: "Default" }],
    active: "default",
  });
  const grants = inMemoryGrants({ profile: "default", offer: OFFER });
  // Scans an empty home and project: the real ones would list this machine's files.
  const empty = mkdtempSync(join(tmpdir(), "sypi-onboarding-scan-"));
  cleanups.push(() => rmSync(empty, { recursive: true, force: true }));
  const transfer = inMemoryTransfer({}, (name) => editor.create(name), {
    home: empty,
    project: empty,
  });
  const admin: ProfileAdmin & {
    grants: typeof grants;
    transfer: typeof transfer;
    editor: typeof editor;
  } = {
    editor,
    grants,
    destinations: inMemoryDestinations(),
    transfer,
  };
  return admin;
}

/** A fresh root with a home; a second mount over the same root is a restart. */
export function freshRoot(globalToml = "", motion = false): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-onboarding-"));
  mkdirSync(join(root, "home", "config"), { recursive: true });
  // The tests walk the full nine-step flow; the shipped default is the shorter mockup flow.
  const steps = 'steps = "welcome,starter,import,provider,permissions,bundles,theme,keys,done"\n';
  const toml = /^steps\s*=/mu.test(globalToml)
    ? globalToml
    : globalToml.includes("[onboarding]\n")
      ? globalToml.replace("[onboarding]\n", `[onboarding]\n${steps}`)
      : `[onboarding]\n${steps}${globalToml}`;
  // The welcome animation swallows the first key: tests that are not about it run without motion.
  writeFileSync(
    join(root, "home", "config", "settings.toml"),
    motion ? toml : `${toml}\n[progress]\nreduceMotion = true\n`,
  );
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** What `mountOnboarding` returns: the mounted feature, its settings and key helpers. */
export type Mounted = Awaited<ReturnType<typeof mountOnboarding>>;

/** `models`: also install the model picker and sign-in, which the provider and model steps run. */
export async function mountOnboarding(
  root: string,
  models?: ModelsSource,
  admin = onboardingAdmin(),
  extensions: ExtensionsSource = bundleSource(),
  size?: {
    readonly columns: number;
    readonly rows: number;
    readonly style?: StyleEnvironment;
  },
) {
  const home = join(root, "home");
  const settings = new Settings({ registry: SETTINGS, home });
  const config = createStore(configFrom(settings, home));
  const mounted = await mountFeature(
    onboardingFeature({
      settings,
      themes: () => THEMES,
      admin,
      extensions,
      models: models ?? ({ providers: async () => ({ ok: false }) } as unknown as ModelsSource),
      auto: true,
    }),
    ["takeover", "transcript", "composer", "palette"],
    {
      config,
      ...size,
      before: ({ slots, actions }) => {
        // The app registers every core action before features install; key basics reads their keys there.
        for (const meta of defaultMeta(config.get().keys))
          if (meta.id !== "theme.set") actions.register({ ...meta, run: () => undefined });
        // The shell draws the takeover alone: nothing of the conversation shows under it.
        slots.declare("transcript", () => (useDrawn("takeover") ? null : <span>TRANSCRIPT</span>));
        slots.declare("composer", () => (useDrawn("takeover") ? null : <span>COMPOSER</span>));
      },
    },
  );
  paletteFeature.install(mounted);
  if (models !== undefined)
    modelsFeature({
      source: models,
      bindRole: () => ({ ok: true }),
      saveRecent: () => undefined,
      savePresets: () => ({ ok: true }),
      setTier: () => ({ ok: true }),
      setModelTier: () => ({ ok: true }),
      setContextWindow: () => ({ ok: true }),
      setSources: () => ({ ok: true }),
      dismissCatalogHint: () => ({ ok: true }),
      setEffortDefault: () => ({ ok: true }),
    }).install(mounted);
  const themed: string[] = [];
  mounted.actions.register({
    id: "theme.set",
    title: "Set theme",
    run: (id) => {
      themed.push(id ?? "");
      mounted.app.set((s) => ({ ...s, themeId: id ?? s.themeId }));
    },
  });
  const unbind = bindSettings(settings, home, { config, app: mounted.app });
  cleanups.push(async () => {
    unbind();
    settings.close();
    await mounted.view.unmount();
  });
  const keys = async (text: string): Promise<void> => {
    await mounted.view.user.keyboard(text);
    await mounted.settle();
  };
  const file = join(home, "config", "settings.toml");
  return {
    ...mounted,
    settings,
    admin,
    themed,
    keys,
    frame: () => mounted.view.frame(),
    written: () => (existsSync(file) ? readFileSync(file, "utf8") : ""),
  };
}

/** A promise held open until `resolve`, standing in for a slow runtime call. */
export function gate(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  const box: { open?: () => void } = {};
  const promise = new Promise<void>((done) => (box.open = done));
  return { promise, resolve: () => box.open?.() };
}
