import { execFileSync } from "node:child_process";
import { eventually } from "../../../../helpers/eventually.ts";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThemeProvider } from "@synthryn/sytui";
import { expect, afterAll } from "vitest";
import { render } from "@synthryn/sytui/testing";
import { registerDefaultActions } from "../../../../../apps/sypi/src/actions/defaults.ts";
import {
  createActionRegistry,
  type ActionRegistry,
} from "../../../../../apps/sypi/src/actions/registry.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  createSlotRegistry,
  drawnAs,
  type SlotRegistry,
} from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider, UiModeProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { EnvironmentProvider } from "../../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createHarIntake, harFeature } from "../../../../../apps/sypi/src/features/har/index.tsx";
import {
  createImageIntake,
  imagesFeature,
  localImageSource,
} from "../../../../../apps/sypi/src/features/images/index.tsx";
import type { ImageSource } from "../../../../../apps/sypi/src/features/images/intake.ts";
import {
  COMPOSER_SEND,
  composerFeature,
  createComposerFeature,
  RUN_STOP,
  type ComposerSources,
} from "../../../../../apps/sypi/src/features/composer/index.ts";
import { contextMenuFeature } from "../../../../../apps/sypi/src/features/context-menu/index.tsx";
import { localSources } from "../../../../../apps/sypi/src/features/composer/sources.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const never = (): never => {
  throw new Error("no theme");
};

const theme = buildCatalog(builtinThemes()).themes[0] ?? never();

interface RootProps {
  readonly configStore: ReturnType<typeof createStore<SypiConfig>>;
  readonly slots: SlotRegistry;
  readonly actions: ActionRegistry;
  readonly graphics: boolean;
  readonly menus: boolean;
}

function Root({ configStore, slots, actions, graphics, menus }: RootProps) {
  const config = useStore(configStore, (c) => c);
  // The app remounts on an interface switch; the key stands in for that, so only the stores keep a draft.
  return (
    <ThemeProvider key={config.ui.mode} theme={themeVariables(theme)} mode={theme.scheme}>
      <SlotsProvider value={slots}>
        <UiModeProvider value={drawnAs(config.ui.mode)}>
          <EnvironmentProvider value={{ theme, config, actions, graphics }}>
            <div className="flex flex-col h-full w-full bg-canvas text-ink">
              <div className="flex-1" />
              <Slot id="composer" />
              {menus && <Slot id="palette" />}
            </div>
          </EnvironmentProvider>
        </UiModeProvider>
      </SlotsProvider>
    </ThemeProvider>
  );
}

interface MountOptions {
  readonly sources?: ComposerSources;
  /** Pasted image paths attach through an intake built over this source; also draws the chips. */
  readonly images?: {
    readonly source?: ImageSource;
    readonly remoteHost?: () => string | undefined;
  };
  /** Pasted `.har` paths attach through a HAR intake; also draws the chips. */
  readonly hars?: boolean;
  readonly graphics?: boolean;
  readonly workspace?: string;
  readonly columns?: number;
  readonly rows?: number;
  /** Installs the context menus before the composer is drawn, so right-clicks open them. */
  readonly contextMenu?: boolean;
}

export async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  options: MountOptions = {},
) {
  const configStore = createStore(testConfig(settings));
  const client = createClientStore({ schedule: () => () => undefined });
  const registry = createActionRegistry();
  const stops: number[] = [];
  // `run.stop` already ships as a placeholder; observe the call instead of re-registering it.
  const actions: ActionRegistry = {
    ...registry,
    run: (id, argument) =>
      id === RUN_STOP ? (stops.push(1), { ok: true }) : registry.run(id, argument),
  };
  registerDefaultActions(registry, {
    store: createAppStore({ themeId: theme.id, runtime: undefined }),
    catalog: buildCatalog(builtinThemes()),
    exit: () => undefined,
  });
  const sent: string[] = [];
  registry.provide({
    id: COMPOSER_SEND,
    title: "Send",
    run: (text) => {
      // An empty Enter asks to continue a stopped run; there is nothing to record.
      if (text !== undefined) sent.push(text);
    },
  });
  const slots = createSlotRegistry();
  const intake =
    options.images === undefined
      ? undefined
      : createImageIntake({
          config: configStore,
          source: options.images.source ?? localImageSource,
          ...(options.images.remoteHost === undefined
            ? {}
            : { remoteHost: options.images.remoteHost }),
        });
  const hars = options.hars === true ? createHarIntake({ config: configStore }) : undefined;
  const feature =
    options.sources === undefined && intake === undefined && hars === undefined
      ? composerFeature
      : createComposerFeature(options.sources ?? localSources(), intake, hars);
  const context = {
    slots,
    client,
    app: createAppStore({
      themeId: theme.id,
      runtime:
        options.workspace === undefined
          ? undefined
          : { profile: "test", workspace: options.workspace },
    }),
    config: configStore,
    actions,
  };
  if (options.contextMenu === true) contextMenuFeature.install(context);
  feature.install(context);
  if (intake !== undefined) imagesFeature(intake).install(context);
  if (hars !== undefined) harFeature(hars).install(context);
  const view = await render(
    <Root
      configStore={configStore}
      slots={slots}
      actions={actions}
      graphics={options.graphics ?? false}
      menus={options.contextMenu === true}
    />,
    {
      ...(options.graphics === true ? ({ renderer: "kitty" } as const) : {}),
      columns: options.columns ?? 50,
      rows: options.rows ?? 34,
      tailwind: { theme: tailwindThemeCss(theme) },
    },
  );
  const settle = () => view.user.advanceTime(0);
  return { view, client, actions, configStore, sent, stops, settle, intake, hars, context };
}

export type Mounted = Awaited<ReturnType<typeof mount>>;

/** Waits (real time: the listing runs git) until the frame shows `text`. */
export async function until(mounted: Mounted, text: string): Promise<void> {
  await eventually(async () => {
    await mounted.settle();
    expect(mounted.view.frame()).toContain(text);
  });
}

export function workspaceWithGit(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-composer-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "docs"));
  for (const file of ["src/main.ts", "src/model.ts", "src/debug.log", "docs/readme.md"]) {
    writeFileSync(join(root, file), "");
  }
  writeFileSync(join(root, ".gitignore"), "*.log\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}

interface Fake {
  readonly sources: ComposerSources;
  readonly commands: { readonly command: string; readonly addToContext: boolean }[];
  paths: number;
}

export function fakeSources(
  shell: (command: string) => ReturnType<ComposerSources["shell"]>,
): Fake {
  const fake: Fake = {
    commands: [],
    paths: 0,
    sources: {
      paths: () => {
        fake.paths += 1;
        return Promise.resolve(["src/main.ts"]);
      },
      skills: () =>
        Promise.resolve([
          { name: "release", description: "Ship the release" },
          { name: "review", description: "Review a change" },
        ]),
      shell: (command, options) => {
        fake.commands.push({ command, addToContext: options.addToContext });
        return shell(command);
      },
    },
  };
  return fake;
}

export const listed = { ok: true } as const;

export const textOf = (client: Mounted["client"]): string =>
  Object.values(client.get().entities.blocks)
    .map((block) => block.text)
    .join("\n");
