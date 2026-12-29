import { useMemo, type ReactElement } from "react";
import {
  type FocusManager,
  type StyleEnvironment,
  ThemeProvider,
  useFocusManager,
} from "@synthryn/sytui";
import { render, type TestHandle } from "@synthryn/sytui/testing";
import type { ActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import type { SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import {
  createSlotRegistry,
  drawnAs,
  type SlotRegistry,
} from "../../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider, UiModeProvider } from "../../../../apps/sypi/src/slots/slot.tsx";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { useStore } from "../../../../apps/sypi/src/state/store.ts";
import { createStore, type Store } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../../../apps/sypi/src/theme/css.ts";
import { applyOverrides, buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { UiEvent } from "../../../../apps/sypi/src/state/events.ts";
import type { Feature } from "../../../../apps/sypi/src/features/feature.ts";

/** A loading spinner's glyph: a quarter arc on the published SyTUI, braille on the newer one. */
export const SPINNER = /[\u25DC\u2800-\u28FF]/u;

/** One cell as a press or wheel target, for a spot no query names. */
export const cellAt = (column: number, row: number, text = "") => ({
  nodeId: null,
  role: null,
  name: null,
  text,
  column,
  row,
  bounds: { column, row, width: 1, height: 1 },
});

type Wheel = { scroll(over: TestHandle, rows: number): Promise<void> };

/**
 * The newer SyTUI puts a list back on its focused row at the first wheel report after a re-render,
 * so one spare report goes first; on the published version it is one row of the same scroll.
 */
export async function wheel(user: Wheel, over: TestHandle, rows: number): Promise<void> {
  await user.scroll(over, 1);
  await user.scroll(over, rows);
}

type Values = Record<string, Record<string, unknown>>;

const catalog = buildCatalog(builtinThemes());

/** Installs one feature into fresh stores and draws the named slots, top to bottom. */
export async function mountFeature(
  feature: Feature,
  slotIds: readonly string[],
  options: {
    readonly settings?: Values;
    readonly columns?: number;
    readonly rows?: number;
    /** Keeps a header row above and a status row below the slots, as the shell does. */
    readonly shellRows?: boolean;
    /** The directory the runtime serves; default a made-up path. */
    readonly workspace?: string;
    /** Draw as a graphics terminal does (pictures as pixels); default false. */
    readonly graphics?: boolean;
    /** Use this store (kept in step with real settings by the test) instead of a fresh one. */
    readonly config?: Store<SypiConfig>;
    /** Run as the Zen app does: an inline footer that fits its content, under the terminal's scrollback. */
    readonly inline?: boolean;
    /** The terminal's style as it reports it (`noColor` for NO_COLOR); default full colour. */
    readonly style?: StyleEnvironment;
    /** Runs before the feature installs, to declare other surfaces. */
    readonly before?: (context: {
      readonly slots: SlotRegistry;
      readonly actions: ActionRegistry;
    }) => void;
  } = {},
) {
  const config = options.config ?? createStore<SypiConfig>(testConfig(options.settings));
  const slots = createSlotRegistry();
  const client = createClientStore({ schedule: () => () => undefined });
  const app = createAppStore({
    themeId: config.get().theme.id,
    runtime: { profile: "Default", workspace: options.workspace ?? "/work/project" },
  });
  const actions = shippedActionRegistry();
  options.before?.({ slots, actions });
  const uninstall = feature.install({ slots, client, app, config, actions });
  const base = catalog.get(config.get().theme.id);
  if (base === undefined) throw new Error("theme missing");
  const theme = applyOverrides(base, {});

  let focus: FocusManager | undefined;
  function FocusProbe(): null {
    focus = useFocusManager();
    return null;
  }

  function Harness(): ReactElement {
    const current = useStore(config, (value) => value);
    // Stable like the app's own: a fresh object per render would redraw every consumer of the context.
    const environment = useMemo(
      () => ({ theme, config: current, actions, graphics: options.graphics ?? false }),
      [current],
    );
    return (
      <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
        <SlotsProvider value={slots}>
          <UiModeProvider value={drawnAs(current.ui.mode)}>
            <EnvironmentProvider value={environment}>
              <div
                data-route={options.graphics === true ? "pixel" : "cell"}
                className="flex flex-col h-full w-full bg-canvas text-ink"
              >
                {options.shellRows === true && <span>HEADER</span>}
                {slotIds.map((id) => (
                  <Slot key={id} id={id} />
                ))}
                {options.shellRows === true && <span>STATUS</span>}
                <FocusProbe />
              </div>
            </EnvironmentProvider>
          </UiModeProvider>
        </SlotsProvider>
      </ThemeProvider>
    );
  }
  const view = await render(<Harness />, {
    columns: options.columns ?? 100,
    rows: options.rows ?? 24,
    tailwind: { theme: tailwindThemeCss(theme) },
    ...(options.style === undefined ? {} : { styleEnvironment: options.style }),
    ...(options.inline === true
      ? ({ screenMode: "split-footer", footerHeight: "auto" } as const)
      : {}),
  });
  /** Pushes events and applies them now. */
  const emit = (...events: UiEvent[]) => {
    client.push(...events);
    client.flush();
  };
  /** Resolves once a render that sees every store update made so far has been drawn. */
  const settle = () => view.rerender(<Harness />);
  /** The cells of the element holding focus, null when nothing does. */
  const focused = () => focus?.getFocused()?.getRect() ?? null;
  return { view, slots, client, app, config, actions, emit, settle, focused, uninstall };
}

/** A session's attach hook: `fire` stands in for the runtime coming up behind a session that started without it. */
export function attachPoint() {
  const listeners = new Set<() => void>();
  return {
    onAttach: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    fire: () => {
      for (const listener of listeners) listener();
    },
  };
}

/**
 * Stands in for a session's source, which always forwards to the runtime attached now: `attach`
 * swaps the runtime behind it, and `reads` counts the lists asked of it.
 */
export function liveSource<T extends object>(initial: T) {
  let current = initial;
  let reads = 0;
  const source = new Proxy(initial, {
    get: (_target, key) => {
      const value = Reflect.get(current, key, current) as unknown;
      if (key !== "list" || typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        reads++;
        return Reflect.apply(value, current, args) as unknown;
      };
    },
  });
  return {
    source,
    reads: () => reads,
    attach: (next: T) => {
      current = next;
    },
  };
}

export const configWith = (values: Values): SypiConfig => testConfig(values);
