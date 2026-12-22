import type * as JsxRuntime from "@synthryn/sytui/jsx-dev-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountModels, seededSource } from "./features/models/harness.tsx";
import { freshRoot, mountOnboarding } from "./features/onboarding/harness.tsx";
import { mount as mountComposer } from "./features/composer/harness.tsx";
import { mountFeature } from "./features/testing.tsx";
import { PALETTE_OPEN, paletteFeature } from "../../../apps/sypi/src/features/palette/index.tsx";
import { SETTINGS } from "../../../apps/sypi/src/config/definitions.ts";
import { tabsOf } from "../../../apps/sypi/src/features/settings/model.ts";
import { mountSettings } from "./features/settings/harness.tsx";
import { COMMAND, mount as mountApprovals } from "./features/approvals/harness.tsx";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../apps/sypi/src/features/extensions/index.tsx";
import type { Feature } from "../../../apps/sypi/src/features/feature.ts";
import { statusline } from "../../../apps/sypi/src/features/statusline/index.tsx";
import { mountLibrary, unmountLibraries } from "./features/library/harness.tsx";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../apps/sypi/src/runtime/extensions.ts";

type RealRuntime = typeof JsxRuntime;

const seen = vi.hoisted(() => ({ ids: [] as string[] }));

// Every `data-testid` a drawn element is created with; a render pass lists the frame's elements. An
// id counts where it reaches the screen, on a host element or a SyTUI primitive: an app component
// (a Capped tab) that hands its id on to its box would otherwise count the one element twice.
vi.mock("@synthryn/sytui/jsx-dev-runtime", async (original) => {
  const real = await original<RealRuntime>();
  const primitives = new Set<unknown>(Object.values(await import("@synthryn/sytui")));
  return {
    ...real,
    jsxDEV: (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
      const id = props["data-testid"];
      if (typeof id === "string" && (typeof type === "string" || primitives.has(type)))
        seen.ids.push(id);
      return (real.jsxDEV as (...args: unknown[]) => unknown)(type, props, ...rest);
    },
  };
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
  await unmountLibraries();
});

/** The test ids of one full render of the surface; each must name exactly one element. */
async function frameIds(redraw: () => Promise<void>): Promise<string[]> {
  seen.ids.length = 0;
  await redraw();
  return [...seen.ids];
}

/**
 * `frameIds` of a redraw that can be repeated, once two in a row draw the same list. A window
 * also takes in any render an async load (onboarding's import scan) lands in, listing every element
 * twice; the next window draws the surface once.
 */
async function steadyIds(redraw: () => Promise<void>): Promise<string[]> {
  let ids = await frameIds(redraw);
  for (let tries = 0; tries < 10; tries += 1) {
    const next = await frameIds(redraw);
    if (next.join("\n") === ids.join("\n")) return ids;
    ids = next;
  }
  throw new Error(`no two renders in a row drew the same test ids: ${ids.join(", ")}`);
}

const duplicates = (ids: readonly string[]): string[] =>
  ids.filter((id, at) => ids.indexOf(id) !== at);

describe("data-testid", () => {
  it("is unique per frame on the settings page, on every tab", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 40, still: true });
    cleanups.push(() => m.view.unmount());
    await m.open();
    const first = await frameIds(m.settle);
    expect(first).toContain("settings-tab-keys");
    // The sidebar scrolls, so reach each tab with the Tab key, which steps through them in order.
    const order = tabsOf(SETTINGS.definitions);
    const at = (tab: string): number => order.indexOf(tab);
    let on = 0;
    for (const tab of ["Keys", "Theme", "Interface"].toSorted((a, b) => at(a) - at(b))) {
      await m.keys("{Tab}".repeat(at(tab) - on));
      on = at(tab);
      await m.settle();
      const ids = await frameIds(m.settle);
      expect(duplicates(ids), tab).toEqual([]);
    }
    expect(duplicates(first)).toEqual([]);
  });

  it("is unique per frame on onboarding, step by step", async () => {
    const m = await mountOnboarding(freshRoot(), seededSource());
    for (let step = 0; step < 9; step += 1) {
      const ids = await steadyIds(m.settle);
      expect(ids, `step ${step}`).toContain("onboarding-next");
      expect(duplicates(ids), `step ${step}`).toEqual([]);
      await m.keys("{ArrowRight}");
    }
  });

  it("is unique per frame in the model picker, with provider and model rows", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.pick");
    await m.settle();
    const ids = await frameIds(m.settle);
    expect(ids).toContain("modal-close");
    expect(ids.some((id) => id.startsWith("model-row-"))).toBe(true);
    expect(duplicates(ids)).toEqual([]);
  });

  it("is unique per frame in the composer, with its input, context gauge and send", async () => {
    const m = await mountComposer({}, { columns: 120 });
    cleanups.push(() => m.view.unmount());
    // The meter belongs to a conversation with a measured context, on a row wide enough for it.
    m.context.app.set((s) => ({ ...s, context: { percent: 42, certainty: "known" } }));
    const ids = await frameIds(async () => {
      m.configStore.set((current) => ({ ...current }));
      await m.settle();
    });
    expect(ids).toEqual(
      expect.arrayContaining(["composer-input", "context-gauge", "composer-send"]),
    );
    expect(duplicates(ids)).toEqual([]);
  });

  it("is unique per frame in the command palette, with its search and item rows", async () => {
    const m = await mountFeature(paletteFeature, ["palette"]);
    cleanups.push(() => m.view.unmount());
    m.actions.register({ id: "model.pick", title: "Pick model", run: () => {} });
    m.actions.register({ id: "theme.next", title: "Next theme", run: () => {} });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const ids = await frameIds(m.settle);
    expect(ids).toEqual(expect.arrayContaining(["palette-search", "palette-item-model.pick"]));
    expect(duplicates(ids)).toEqual([]);
  });

  it("is unique per frame on an approval card and in its more menu", async () => {
    const m = await mountApprovals({}, 16, 70);
    cleanups.push(() => m.view.unmount());
    await m.ask("a1", COMMAND);
    const ids = await frameIds(() => m.ask("a1", COMMAND));
    expect(ids).toEqual(
      expect.arrayContaining(["approval-once", "approval-deny", "approval-more"]),
    );
    expect(ids).not.toContain("approval-always");
    expect(duplicates(ids)).toEqual([]);
    // The answers sit inline only where their labels and keys fit the row.
    const roomy = await mountApprovals({ approvals: { inlineColumns: 60 } }, 16, 160);
    cleanups.push(() => roomy.view.unmount());
    await roomy.ask("a2", COMMAND);
    const inline = await frameIds(() => roomy.ask("a2", COMMAND));
    expect(inline).toEqual(expect.arrayContaining(["approval-session", "approval-always"]));
    expect(duplicates(inline)).toEqual([]);
  });

  it("is unique per frame in the extension manager, its review and its installed row", async () => {
    const clock: ExtensionDetails = {
      id: "clock",
      name: "Clock",
      version: "1.0.0",
      description: "Shows the time",
      permissions: { mode: "required", capabilities: ["files.read"] },
      program: "node dist/main.js",
      files: ["dist/main.js"],
      commands: [],
      tools: [],
      surfaces: { statusSegments: [], actions: [] },
    };
    const source = inMemoryExtensions({ "/ext/clock": clock }, [
      { id: "clock", version: "1.0.0", description: "Shows the time" },
    ]);
    const manager = extensionsFeature({ source });
    const both: Feature = {
      id: "both",
      install: (context) => {
        const undoLine = statusline.install(context);
        const undoManager = manager.install(context);
        return () => {
          undoManager();
          undoLine();
        };
      },
    };
    const m = await mountFeature(both, ["statusline", "palette"], {
      settings: { statusline: { right: "run" }, progress: { reduceMotion: true } },
      columns: 110,
      rows: 50,
    });
    cleanups.push(() => m.view.unmount());
    await m.actions.run(EXTENSIONS_OPEN);
    await m.settle();
    const opened = await frameIds(m.settle);
    expect(opened).toEqual(
      expect.arrayContaining(["extensions-path-disclosure", "extensions-search"]),
    );
    expect(duplicates(opened)).toEqual([]);
    await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
    await m.settle();
    await m.view.user.keyboard("/ext/clock{Enter}");
    await m.settle();
    const review = await frameIds(m.settle);
    expect(review).toContain("extension-review-confirm");
    expect(duplicates(review)).toEqual([]);
    await m.view.user.press(m.view.getByRole("button", { name: /^Install and enable$/u }));
    await m.settle();
    const installed = await frameIds(m.settle);
    expect(installed.some((id) => id.startsWith("extension-toggle-"))).toBe(true);
    expect(duplicates(installed)).toEqual([]);
  });

  it("is unique per frame in the sign-in sheet, from the provider list to the form", async () => {
    const m = await mountModels(
      seededSource(),
      { models: { signInModels: "copilot=gpt-demo" } },
      { rows: 60 },
    );
    await m.actions.run("provider.login");
    await m.settle();
    const list = await frameIds(m.settle);
    expect(list.some((id) => id.startsWith("provider-row-"))).toBe(true);
    expect(duplicates(list)).toEqual([]);
    await m.keys("Copilot{Enter}");
    const form = await frameIds(m.settle);
    expect(form).toEqual(expect.arrayContaining(["login-start", "login-cancel"]));
    expect(duplicates(form)).toEqual([]);
    await m.press(/Start sign-in/u);
    const challenge = await frameIds(m.settle);
    expect(challenge).toEqual(expect.arrayContaining(["login-address", "login-user-code"]));
    expect(duplicates(challenge)).toEqual([]);
  });

  it("is unique per frame in the session library, with row positions in the ids", async () => {
    const m = await mountLibrary();
    const ids = await frameIds(m.open);
    expect(ids).toEqual(
      expect.arrayContaining(["library-search", "library-row-0", "library-close"]),
    );
    // Opening draws the memoized rows once and the chrome twice: the rows are what must differ.
    expect(duplicates(ids.filter((id) => id.startsWith("library-row-")))).toEqual([]);
  });
});
