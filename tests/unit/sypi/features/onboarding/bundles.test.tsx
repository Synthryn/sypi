import { firstRunBundles } from "../../../../../apps/sypi/src/features/extensions/bundles.ts";
import { describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { bundleSource, freshRoot, gate, mountOnboarding, pkg, type Mounted } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";
import { SPINNER, cellAt } from "../testing.tsx";

const press = (m: Mounted, text: RegExp) => m.view.user.press(m.view.getByText(text));
// The cursor starts on None; this lands on the first real bundle.
const toBundles = async (m: Mounted) => {
  await m.keys("{ArrowRight}".repeat(5));
  await m.keys("{ArrowDown}");
};
const installedIds = async (source: ExtensionsSource): Promise<string[]> => {
  const listing = await source.list();
  return listing.ok
    ? listing.installed.map(({ id }) => id).toSorted((a, b) => a.localeCompare(b))
    : [];
};
/** The source with one package refusing, at its review or at its install. */
const refusing = (
  source: ExtensionsSource,
  on: "review" | "install",
  id: string,
  reason: string,
): ExtensionsSource => {
  const owner = new Map<string, string>();
  return {
    ...source,
    review: async (target) => {
      if (on === "review" && target.kind === "catalog" && target.id === id)
        return { ok: false, reason };
      const result = await source.review(target);
      if (result.ok) owner.set(result.review.token, result.review.details.id);
      return result;
    },
    install: async (token) =>
      on === "install" && owner.get(token) === id ? { ok: false, reason } : source.install(token),
  };
};
// A tall card, so the review's whole list is on screen: the card's own height is tested apart.
const mount = (source: ExtensionsSource = bundleSource(), config = "[onboarding]\n") =>
  mountOnboarding(freshRoot(`${config}cardRows = 100\n`), undefined, undefined, source, {
    columns: 100,
    rows: 120,
  });

/** SyTUI draws this mark on a button whose action is still running. */
/** The step's button row: Skip sits in it on the bundles step. */
const footerRow = (frame: string): string =>
  frame.split("\n").findLast((row) => row.includes("Skip")) ?? "";

/** The nth place a word is drawn, as a press target: each card has its own Review button. */
const drawnAt = (frame: string, word: string, nth: number) => {
  const spots = frame.split("\n").flatMap((line, row) =>
    [...line.matchAll(new RegExp(word, "gu"))].map((hit) => ({
      row,
      column: hit.index,
    })),
  );
  const spot = spots[nth];
  if (spot === undefined) throw new Error(`no ${word} #${nth} in\n${frame}`);
  return cellAt(spot.column, spot.row, word);
};

const STARTERS = ["minimal", "developer", "agent", "writer", "reviewer"];

describe("onboarding bundles step", () => {
  it("offers each bundle as a card with one line and a plugin count, and several can be picked", async () => {
    const m = await mount();
    await toBundles(m);
    const frame = m.frame();
    expect(frame).toContain("Quick start");
    expect(frame).toContain("Minimal");
    expect(frame).toContain("Everyday software work");
    expect(frame).toContain("Developer");
    expect(frame.match(/2 plugins/gu)?.length).toBeGreaterThanOrEqual(2);
    expect(frame).not.toContain("alpha, beta");
    await press(m, /Everyday software work/u);
    await press(m, /Search and fetch/u);
    expect(m.view.frame().match(/\u25cf/gu)?.length).toBeGreaterThanOrEqual(2);
  });

  it("lists one bundle's plugins under its Review button without picking it, and hides them again", async () => {
    const m = await mount();
    await toBundles(m);
    // The second card's button: Developer.
    await m.view.user.press(drawnAt(m.view.frame(), "Review", 2));
    expect(m.frame()).toContain("beta, gamma");
    expect(m.frame()).not.toContain("alpha, beta");
    expect(m.frame()).not.toMatch(/Review \d+ plugins/u);
    await m.view.user.press(drawnAt(m.view.frame(), "Hide", 0));
    expect(m.frame()).not.toContain("beta, gamma");
  });

  it("lists every plugin of every picked bundle once in one review, then installs them all", async () => {
    const source = bundleSource();
    const m = await mount(source);
    await toBundles(m);
    await press(m, /Everyday software work/u);
    await press(m, /Search and fetch/u);
    await m.keys("{Enter}");
    const review = m.frame();
    expect(review).toContain("Review 3 plugins");
    for (const name of ["Alpha tools", "Beta tools", "Gamma tools"]) expect(review).toContain(name);
    expect(review).toContain("Use alpha");
    expect(review).not.toContain("alpha.use");
    expect(await installedIds(source)).toEqual([]);
    await m.keys("{Enter}");
    expect(await installedIds(source)).toEqual(["alpha", "beta", "gamma"]);
    expect(m.frame()).toContain("Choose a theme");
    expect(m.frame()).toContain("Installed 3 of 3 plugins");
  });

  it("reports a plugin that failed to install, keeps the rest and lets the flow go on", async () => {
    const source = refusing(bundleSource(), "install", "beta", "disk is full");
    const m = await mount(source);
    await toBundles(m);
    await press(m, /Everyday software work/u);
    await m.keys("{Enter}");
    await m.keys("{Enter}");
    expect(await installedIds(source)).toEqual(["alpha"]);
    const frame = m.frame();
    expect(frame).toContain("Installed 1 of 2 plugins");
    expect(frame).toContain("beta: disk is full");
    expect(frame).toContain("Quick start");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Choose a theme");
  });

  it("shows a package that could not be read in the review and installs the others", async () => {
    const source = refusing(bundleSource(), "review", "gamma", "archive missing");
    const m = await mount(source);
    await toBundles(m);
    await press(m, /Search and fetch/u);
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Review 1 plugins");
    expect(m.frame()).toContain("gamma: archive missing");
    await m.keys("{Enter}");
    expect(await installedIds(source)).toEqual(["beta"]);
    expect(m.frame()).toContain("gamma: archive missing");
  });

  it("goes back from the review to the cards without installing, and Skip installs nothing", async () => {
    const source = bundleSource();
    const m = await mount(source);
    await toBundles(m);
    await press(m, /Everyday software work/u);
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Review 2 plugins");
    await m.keys("{ArrowRight}s");
    expect(m.frame()).toContain("Review 2 plugins");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Quick start");
    expect(m.frame()).not.toContain("Nothing installs until you approve");
    await m.keys("s");
    expect(m.frame()).toContain("Choose a theme");
    expect(await installedIds(source)).toEqual([]);
  });

  it("Next on picked bundles shows it is working while the plugins are read, then shows the review", async () => {
    const base = bundleSource();
    const read = gate();
    const m = await mount({
      ...base,
      review: async (target) => {
        await read.promise;
        return base.review(target);
      },
    });
    await toBundles(m);
    await press(m, /Everyday software work/u);
    expect(footerRow(m.frame())).not.toMatch(SPINNER);
    await m.keys("{Enter}");
    expect(m.frame()).not.toContain("Review 2 plugins");
    expect(footerRow(m.frame())).toMatch(SPINNER);
    read.resolve();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Review 2 plugins");
    });
    expect(footerRow(m.frame())).not.toMatch(SPINNER);
  });

  it("Next with nothing picked just goes on", async () => {
    const m = await mount();
    await toBundles(m);
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Choose a theme");
  });

  it("moves with the arrows and picks with space", async () => {
    const source = bundleSource();
    const m = await mount(source);
    await toBundles(m);
    await m.keys("{ArrowDown} {Enter}");
    expect(m.frame()).toContain("Review 2 plugins");
    expect(m.frame()).toContain("Gamma tools");
    expect(m.frame()).not.toContain("Alpha tools");
  });

  it("draws the icon glyph and the wording the settings name", async () => {
    const m = await mount(
      bundleSource(),
      '[onboarding]\nbundleIconCode = "Q"\nbundlesTitle = "Pick kits"\nbundleCount = "{count} kits"\n',
    );
    await toBundles(m);
    expect(m.frame()).toContain("Pick kits");
    expect(m.frame()).toContain("2 kits");
    expect(m.frame()).toContain("Q");
  });

  it("reads the bundles again once the runtime attaches, instead of staying on its stand-in's answer", async () => {
    const real = bundleSource();
    const listeners = new Set<() => void>();
    let attached = false;
    const standIn: ExtensionsSource = {
      ...real,
      // Until the runtime is there the source says it has no extensions (the stand-in session).
      list: () =>
        attached
          ? real.list()
          : Promise.resolve({
              ok: false,
              reason: "this runtime does not expose its extensions",
            }),
      onChanged: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
    const m = await mount(standIn);
    await toBundles(m);
    expect(m.frame()).not.toContain("Minimal");
    attached = true;
    for (const listener of listeners) listener();
    await m.settle();
    await m.settle();
    expect(m.frame()).toContain("Minimal");
    expect(m.frame()).toContain("Developer");
  });

  it("shows why the bundles could not be read when the source throws, never loading for good", async () => {
    const m = await mount({
      ...bundleSource(),
      list: () => Promise.reject(new Error("connection lost")),
    });
    await toBundles(m);
    await m.settle();
    expect(m.frame()).not.toContain("Loading bundles");
    expect(m.frame()).toContain("connection lost");
  });

  it("opens a grid taller than the card at its first bundle, with a More below cue until the end", async () => {
    const many = Array.from({ length: 5 }, (_, n) => ({
      id: STARTERS[n] ?? `b${n}`,
      title: `Bundle ${n}`,
      icon: "code",
      description: "Everyday software work",
      plugins: ["alpha"],
    }));
    const source = inMemoryExtensions(
      Object.fromEntries(["alpha", "beta", "gamma"].map((id) => [`catalog:${id}`, pkg(id)])),
      [],
      many,
    );
    const m = await mountOnboarding(freshRoot("[onboarding]\n"), undefined, undefined, source, {
      columns: 120,
      rows: 18,
    });
    await toBundles(m);
    expect(m.frame()).toContain("Bundle 0 ");
    expect(m.frame()).toContain("More below");
    await m.keys("{ArrowDown}".repeat(6));
    expect(m.frame()).toContain("Create your own");
    expect(m.frame()).not.toContain("More below");
  });

  it("wraps a long description to two lines ending in …, and shows all of it on the focused card", async () => {
    const source = inMemoryExtensions(
      { "catalog:alpha": pkg("alpha") },
      [],
      [0, 1].map((n) => ({
        id: STARTERS[n] ?? `b${n}`,
        title: `Bundle ${n}`,
        icon: "code",
        description: `Bundle ${n} work: git, editing, tests, review, refactors, docs and many more words that keep going to the zenith`,
        plugins: ["alpha"],
      })),
    );
    const m = await mountOnboarding(freshRoot("[onboarding]\n"), undefined, undefined, source, {
      columns: 120,
      rows: 40,
    });
    await toBundles(m);
    const rows = m.frame().split("\n");
    const second = rows.findIndex((row) => row.includes("Bundle 1 work"));
    expect(rows[second + 1]).toMatch(/\S.*…/u);
    expect(m.frame()).toContain("Bundle 0 work");
    expect(rows.filter((row) => row.includes("zenith"))).toHaveLength(1);
    await m.keys("{ArrowDown}");
    expect(
      m
        .frame()
        .split("\n")
        .filter((row) => row.includes("zenith")),
    ).toHaveLength(1);
    expect(m.frame()).toMatch(/Bundle 0 work[^\n]*\n[^\n]*…/u);
  });

  it("picks a clicked card without taking focus from the keys, so the card keeps its shape under the pointer", async () => {
    const source = inMemoryExtensions(
      { "catalog:alpha": pkg("alpha") },
      [],
      [0, 1].map((n) => ({
        id: STARTERS[n] ?? `b${n}`,
        title: `Bundle ${n}`,
        icon: "code",
        description: `Bundle ${n} work: git, editing, tests, review, refactors, docs and many more words that keep going to the zenith`,
        plugins: ["alpha"],
      })),
    );
    const m = await mountOnboarding(freshRoot("[onboarding]\n"), undefined, undefined, source, {
      columns: 120,
      rows: 40,
    });
    await toBundles(m);
    // The cursor card shows its whole description; a press that moved focus onto the card would
    // drop that cue and fold the card while the button was still down, so the release missed it.
    await m.view.user.press(drawnAt(m.frame(), "zenith", 0));
    expect(m.frame().match(/^.*zenith.*$/gmu) ?? []).toHaveLength(1);
    expect(m.frame()).toMatch(/Bundle 0[^\n]*●/u);
    await m.keys("{ArrowDown} ");
    expect(m.frame()).toMatch(/Bundle 1[^\n]*●/u);
  });

  it("keeps its keys from a Tab-focused button, and draws no card cursor while a button holds focus", async () => {
    const source = inMemoryExtensions(
      { "catalog:alpha": pkg("alpha") },
      [],
      [0, 1].map((n) => ({
        id: STARTERS[n] ?? `b${n}`,
        title: `Bundle ${n}`,
        icon: "code",
        description: `Bundle ${n} work: git, editing, tests, review, refactors, docs and many more words that keep going to the zenith`,
        plugins: ["alpha"],
      })),
    );
    const m = await mountOnboarding(freshRoot("[onboarding]\n"), undefined, undefined, source, {
      columns: 120,
      rows: 40,
    });
    await toBundles(m);
    const zenith = () => m.frame().match(/^.*zenith.*$/gmu) ?? [];
    expect(zenith()).toHaveLength(1);
    // Tab puts focus on a footer button: the card under the cursor stops looking focused.
    await m.keys("{Tab}");
    expect(zenith()).toEqual([]);
    // Down from the button still moves the cursor, and the cursor shows again on the next card.
    await m.keys("{ArrowDown}");
    expect(m.frame()).toMatch(/Bundle 0 work[^\n]*\n[^\n]*…/u);
    expect(zenith()).toHaveLength(1);
    // S from a button skips the step as it does from the cards.
    await m.keys("{Tab}s");
    expect(m.frame()).not.toContain("Bundle 1 work");
  });
});

describe("first-run bundles", () => {
  it("offers None, the starters in order, Everything over the whole catalog, then Create your own", () => {
    const all = ["reviewer", "coding", "minimal", "agent"].map((id) => ({
      id,
      title: id,
      icon: "code",
      description: id,
      plugins: ["alpha"],
    }));
    const offers = ["alpha", "beta"].map((id) => ({
      id,
      version: "1.0.0",
      description: id,
    }));
    const cards = firstRunBundles(all, offers);
    expect(cards.map(({ id }) => id)).toEqual([
      "none",
      "minimal",
      "agent",
      "reviewer",
      "everything",
      "own",
    ]);
    expect(cards.find(({ id }) => id === "everything")?.plugins).toEqual(["alpha", "beta"]);
    expect(
      cards.filter(({ id }) => id === "none" || id === "own").flatMap((c) => c.plugins),
    ).toEqual([]);
  });
});
