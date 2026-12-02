import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "vitest";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { freshRoot } from "../onboarding/harness.tsx";
import { mountFeature } from "../testing.tsx";
import { tourFeature } from "../../../../../apps/sypi/src/features/tour/index.tsx";

export { freshRoot };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** A frame's rows as text lines; `rowOf`/`colOf` find where a text starts. */
export const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));
export const colOf = (frame: string, text: string): number =>
  frame
    .split("\n")
    .map((line) => line.indexOf(text))
    .find((at) => at >= 0) ?? -1;

/** The tour feature over real settings in `root`; a second mount over the same root is a restart. */
export async function mountTour(
  root: string,
  options: {
    readonly columns?: number;
    readonly rows?: number;
    readonly now?: () => number;
    readonly seed?: number;
    readonly slots?: readonly string[];
    /** Surfaces something draws in, such as the sidebars. */
    readonly drawn?: readonly string[];
    /** Declares more surfaces or actions before the feature installs. */
    readonly before?: NonNullable<Parameters<typeof mountFeature>[2]>["before"];
  } = {},
) {
  const home = join(root, "home");
  const settings = new Settings({ registry: SETTINGS, home });
  const config = createStore(configFrom(settings, home));
  const mounted = await mountFeature(
    tourFeature({
      settings,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.seed === undefined ? {} : { seed: options.seed }),
    }),
    options.slots ?? ["palette", "empty.tip"],
    {
      config,
      before: ({ slots, actions }) => {
        for (const id of options.drawn ?? []) slots.declare(id, () => <span>{id}</span>);
        options.before?.({ slots, actions });
      },
      ...(options.columns === undefined ? {} : { columns: options.columns }),
      ...(options.rows === undefined ? {} : { rows: options.rows }),
    },
  );
  const unbind = bindSettings(settings, home, { config, app: mounted.app });
  cleanups.push(async () => {
    unbind();
    settings.close();
    await mounted.view.unmount();
  });
  const file = join(home, "config", "settings.toml");
  return {
    ...mounted,
    settings,
    frame: () => mounted.view.frame(),
    keys: async (text: string): Promise<void> => {
      await mounted.view.user.keyboard(text);
      await mounted.settle();
    },
    /** Change a setting as the user would and let the screen catch up. */
    set: async (id: string, value: unknown): Promise<void> => {
      const definition = SETTINGS.get(id);
      if (definition === undefined) throw new Error(`unknown setting ${id}`);
      settings.set(definition, value);
      await mounted.settle();
    },
    written: () => (existsSync(file) ? readFileSync(file, "utf8") : ""),
  };
}
