import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { bindSettings } from "../../../../../apps/sypi/src/config/bind.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
import {
  settingsFeature,
  SETTINGS_OPEN,
} from "../../../../../apps/sypi/src/features/settings/index.tsx";

const cleanups: (() => Promise<void> | void)[] = [];
/** Renders a settle may take before the page counts as never settling. */
const SETTLE_LIMIT = 5;
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** A wide row's text: its title line and the lines under it, where the value sits beside the description. */
export const rowText = (frame: string, title: string, lines = 5): string => {
  const rows = frame.split("\n");
  const at = rows.findIndex((line) => line.includes(title));
  return at < 0 ? "" : rows.slice(at, at + lines).join("\n");
};

/** Opens the selected choice row's menu and picks the option `steps` below the current one, a key at a time. */
export async function pickOption(
  m: { keys(input: string): Promise<void> },
  steps: number,
): Promise<void> {
  await m.keys("{Enter}");
  for (let step = 0; step < steps; step++) await m.keys("{ArrowDown}");
  await m.keys("{Enter}");
  // The page scrolls the row back into view a tick after the menu hands the focus back.
  await new Promise((done) => setTimeout(done, 20));
  await m.keys("");
}

export const CTRL_S = "{Control>}s{/Control}";
export const CTRL_R = "{Control>}r{/Control}";
export const CTRL_L = "{Control>}l{/Control}";

const together = (first: Feature, rest: readonly Feature[]): Feature => ({
  id: first.id,
  install(context) {
    const undo = [first, ...rest].map((feature) => feature.install(context));
    return () => {
      for (const stop of undo.toReversed()) stop();
    };
  },
});

/** The page over real files in a throwaway home and workspace, bound to a live config store. */
export async function mountSettings(
  files: { global?: string; project?: string; other?: string; parent?: string } = {},
  /** Features that add a panel to a tab, installed after the page. */
  also: readonly Feature[] = [],
  size: { readonly columns?: number; readonly rows?: number; readonly still?: boolean } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "sypi-settings-"));
  const home = join(root, "home");
  const workspace = join(root, "work");
  mkdirSync(join(home, "config"), { recursive: true });
  mkdirSync(join(workspace, ".sypi"), { recursive: true });
  const fileOf = (scope: "global" | "project"): string =>
    scope === "global"
      ? join(home, "config", "settings.toml")
      : join(workspace, ".sypi", "settings.toml");
  if (files.global !== undefined) writeFileSync(fileOf("global"), files.global);
  if (files.project !== undefined) writeFileSync(fileOf("project"), files.project);
  if (files.other !== undefined) writeFileSync(join(home, "config", "other.toml"), files.other);
  // A repository root above the workspace, with its own project config.
  const parentFile = join(root, ".sypi", "settings.toml");
  if (files.parent !== undefined) {
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, ".sypi"));
    writeFileSync(parentFile, files.parent);
  }
  const settings = new Settings({ registry: SETTINGS, home, workspace, pollMs: 50 });
  // `still`: no opening animation, so a test never meets the page mid-move.
  const { still, ...viewport } = size;
  const motion = SETTINGS.get("progress.reduceMotion");
  if (still === true && motion !== undefined) settings.set(motion, true, "live");
  // The detail line and key hints are off by default (the design shows neither); most tests read them.
  const detail = SETTINGS.get("settingsUi.detail");
  const hints = SETTINGS.get("settingsUi.hints");
  if (detail !== undefined) settings.set(detail, true, "live");
  if (hints !== undefined)
    settings.set(
      hints,
      "Up/Down choose  PgUp/PgDn scroll  Tab next tab  Enter edit  Left/Right adjust",
      "live",
    );
  const config = createStore(configFrom(settings, home));
  const mounted = await mountFeature(
    together(settingsFeature({ settings, catalog: buildCatalog(builtinThemes()) }), also),
    ["transcript", "composer"],
    {
      config,
      ...viewport,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  const unbind = bindSettings(settings, home, { config, app: mounted.app });
  settings.start();
  cleanups.push(async () => {
    unbind();
    settings.close();
    await mounted.view.unmount();
    rmSync(root, { recursive: true, force: true });
  });
  /**
   * Renders until two in a row draw the same frame: rows are placed, then the selected one is
   * scrolled into view, which can take more than one pass on a page of wrapping rows. A page that
   * never stops changing is a fault, so it throws instead of handing a test a frame mid-move.
   */
  const settled = async (): Promise<void> => {
    await mounted.settle();
    let last = mounted.view.frame();
    for (let pass = 0; pass < SETTLE_LIMIT; pass++) {
      await mounted.settle();
      const now = mounted.view.frame();
      if (now === last) return;
      last = now;
    }
    throw new Error(`settings page still changing after ${SETTLE_LIMIT} renders`);
  };
  const open = async (id?: string): Promise<void> => {
    await mounted.actions.run(SETTINGS_OPEN, id);
    await settled();
  };
  const read = (scope: "global" | "project"): string =>
    existsSync(fileOf(scope)) ? readFileSync(fileOf(scope), "utf8") : "";
  const keys = async (text: string): Promise<void> => {
    await mounted.view.user.keyboard(text);
    await settled();
  };
  return {
    ...mounted,
    settings,
    open,
    read,
    keys,
    path: fileOf,
    parentFile,
    frame: () => mounted.view.frame(),
  };
}
