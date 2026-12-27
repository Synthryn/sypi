import { CHOICE_ROLE, RENAMED_SYTUI, showFocus } from "../../../../helpers/sytui-version.ts";
import { afterEach, describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import {
  inMemoryExtensions,
  type ExtensionBundle,
  type ExtensionDetails,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { mountFeature } from "../testing.tsx";
import { createBundles } from "../../../../../apps/sypi/src/features/extensions/bundles.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const pkg = (id: string): ExtensionDetails => ({
  id,
  name: `${id} tools`,
  version: "1.0.0",
  description: `${id} things`,
  permissions: { mode: "required", capabilities: [`${id}.use`] },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
});
const BUNDLES: readonly ExtensionBundle[] = [
  {
    id: "one",
    title: "One",
    icon: "code",
    description: "First kit",
    plugins: ["a", "b"],
  },
  {
    id: "two",
    title: "Two",
    icon: "web",
    description: "Second kit",
    plugins: ["b", "c"],
  },
];
const source = (bundles: readonly ExtensionBundle[] = BUNDLES): ExtensionsSource =>
  inMemoryExtensions(
    Object.fromEntries(["a", "b", "c"].map((id) => [`catalog:${id}`, pkg(id)])),
    [],
    bundles,
  );
const ids = async (from: ExtensionsSource): Promise<string[]> => {
  const listing = await from.list();
  return listing.ok
    ? listing.installed.map(({ id }) => id).toSorted((x, y) => x.localeCompare(y))
    : [];
};

async function mount(
  from: ExtensionsSource,
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(extensionsFeature({ source: from }), ["palette"], {
    settings,
    columns: 110,
    rows: 120,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  const press = async (name: RegExp, role: typeof CHOICE_ROLE = "button") => {
    await m.view.user.press(m.view.getByRole(role, { name }));
    await m.settle();
  };
  const tap = async (text: RegExp) => {
    await m.view.user.press(m.view.getByText(text));
    await m.settle();
  };
  await press(/^Bundles/u, CHOICE_ROLE);
  return { ...m, press, tap };
}

/** The nth place a word is drawn, as a press target: each card has its own Review button. */
const drawnAt = (frame: string, word: string, nth: number) => {
  const spots = frame
    .split("\n")
    .flatMap((line, row) =>
      [...line.matchAll(new RegExp(word, "gu"))].map((hit) => ({ row, column: hit.index })),
    );
  const spot = spots[nth];
  if (spot === undefined) throw new Error(`no ${word} #${nth} in\n${frame}`);
  return { nodeId: null, role: null, name: null, text: word, ...spot };
};

describe("extension manager bundles tab", () => {
  it("lists the bundles with their plugins, installs several through one review and then marks them installed", async () => {
    const from = source();
    const m = await mount(from);
    expect(m.view.frame()).toContain("First kit");
    expect(m.view.frame()).not.toContain("b, c");
    await m.view.user.press(drawnAt(m.view.frame(), "Review", 1));
    expect(m.view.frame()).toContain("b, c");
    await m.tap(/First kit/u);
    await m.tap(/Second kit/u);
    await m.press(/^Review 3 plugins$/u);
    const review = m.view.frame();
    for (const name of ["a tools", "b tools", "c tools"]) expect(review).toContain(name);
    expect(review).toContain("Use c");
    expect(review).not.toContain("c.use");
    expect(await ids(from)).toEqual([]);
    await m.press(/^Install 3 plugins$/u);
    expect(await ids(from)).toEqual(["a", "b", "c"]);
    expect(m.view.frame()).toContain("Installed 3 of 3 plugins");
    expect(m.view.frame()).toContain("Installed");
  });

  it("reports the plugins that failed and keeps the others installed", async () => {
    const base = source();
    const owner = new Map<string, string>();
    const failing: ExtensionsSource = {
      ...base,
      review: async (target) => {
        const result = await base.review(target);
        if (result.ok) owner.set(result.review.token, result.review.details.id);
        return result;
      },
      install: async (token) =>
        owner.get(token) === "b" ? { ok: false, reason: "no space" } : base.install(token),
    };
    const m = await mount(failing);
    await m.tap(/First kit/u);
    await m.press(/^Review 2 plugins$/u);
    await m.press(/^Install 2 plugins$/u);
    expect(m.view.frame()).toContain("Installed 1 of 2 plugins");
    expect(m.view.frame()).toContain("no space");
  });

  it("installs every reviewed plugin when each install voids the other open reviews", async () => {
    const base = source();
    const open = new Set<string>();
    // As the runtime does: any install changes the installed set, so no older review stays usable.
    const strict: ExtensionsSource = {
      ...base,
      review: async (target) => {
        const result = await base.review(target);
        if (result.ok) open.add(result.review.token);
        return result;
      },
      install: async (token) => {
        if (!open.has(token)) return { ok: false, reason: "installed graph changed; review again" };
        open.clear();
        return base.install(token);
      },
    };
    const bundles = createBundles(strict, { confirmRemove: () => false });
    await bundles.load();
    bundles.toggle("one");
    bundles.toggle("two");
    await bundles.reviewChosen();
    await bundles.installReviewed();
    expect(await ids(strict)).toEqual(["a", "b", "c"]);
    expect(bundles.state.get().outcome?.failed).toEqual([]);
  });

  it("does not install a plugin that changed after it was reviewed", async () => {
    const base = source();
    let reads = 0;
    const changing: ExtensionsSource = {
      ...base,
      review: async (target) => {
        const result = await base.review(target);
        if (!result.ok || result.review.details.id !== "b" || reads++ === 0) return result;
        const details = { ...result.review.details, version: "2.0.0" };
        return { ...result, review: { ...result.review, details } };
      },
    };
    const bundles = createBundles(changing, { confirmRemove: () => false });
    await bundles.load();
    bundles.toggle("one");
    await bundles.reviewChosen();
    await bundles.installReviewed();
    expect(await ids(changing)).toEqual(["a"]);
    expect(bundles.state.get().outcome?.failed.map(({ id }) => id)).toEqual(["b"]);
  });

  it("learns a plugin's permissions from its own manifest and flags one it cannot read", async () => {
    const base = source();
    const from: ExtensionsSource = {
      ...base,
      review: (target) =>
        target.kind === "catalog" && target.id === "c"
          ? Promise.resolve({ ok: false, reason: "offline" })
          : base.review(target),
    };
    const bundles = createBundles(from, { confirmRemove: () => false });
    await bundles.load();
    await bundles.learn(["a", "c"]);
    const { knownCapabilities, unreadable } = bundles.state.get();
    expect(knownCapabilities["a"]).toEqual(["a.use"]);
    expect(knownCapabilities["c"]).toBeUndefined();
    expect(unreadable).toEqual({ c: "offline" });
  });

  it("removes a bundle only after a yes", async () => {
    const from = source(BUNDLES.slice(0, 1));
    const m = await mount(from);
    await m.tap(/First kit/u);
    await m.press(/^Review 2 plugins$/u);
    await m.press(/^Install 2 plugins$/u);
    await m.press(/^Remove$/u);
    expect(await ids(from)).toEqual(["a", "b"]);
    expect(m.view.frame()).toContain("Remove the One bundle?");
    await m.press(/^Remove bundle$/u);
    expect(await ids(from)).toEqual([]);
    expect(m.view.frame()).toContain("Removed 2 of 2 plugins");
  });

  it("keeps a plugin that another fully installed bundle lists when a bundle is removed", async () => {
    const from = source();
    const bundles = createBundles(from, { confirmRemove: () => false });
    await bundles.load();
    bundles.toggle("one");
    bundles.toggle("two");
    await bundles.reviewChosen();
    await bundles.installReviewed();
    expect(await ids(from)).toEqual(["a", "b", "c"]);
    await bundles.remove("one");
    expect(await ids(from)).toEqual(["b", "c"]);
    expect(bundles.state.get().outcome?.done).toEqual(["a"]);
  });

  it("follows the wording settings", async () => {
    const m = await mount(source(), {
      onboarding: { bundleCount: "{count} kits" },
    });
    expect(m.view.frame()).toContain("2 kits");
  });
});

describe("extension manager bundles tab by keyboard", () => {
  it("is reached with Tab after the path field and Review, chosen with Enter, and moved with the arrows", async () => {
    const m = await mountFeature(extensionsFeature({ source: source() }), ["palette"], {
      columns: 110,
      rows: 120,
      settings: { progress: { reduceMotion: true } },
    });
    unmount = () => m.view.unmount();
    await m.actions.run(EXTENSIONS_OPEN);
    await m.settle();
    expect(m.view.frame()).not.toContain("First kit");
    // Focus starts in the search field and the tab strip follows it in focus order.
    // The renamed build makes the strip one Tab stop, entered at the selected tab.
    await showFocus(m.view.user);
    await m.view.user.keyboard(RENAMED_SYTUI ? "{Tab}{ArrowRight}" : "{Tab}{Tab}");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("First kit");
    await m.view.user.keyboard("{ArrowLeft}");
    await m.settle();
    expect(m.view.frame()).not.toContain("First kit");
    await m.view.user.keyboard("{ArrowRight}");
    await m.settle();
    expect(m.view.frame()).toContain("First kit");
    await m.view.user.keyboard("{ArrowLeft}");
    await m.settle();
    expect(m.view.frame()).not.toContain("First kit");
  });
});

describe("extension manager tab strip while the bundles load", () => {
  const open = async (from: ExtensionsSource) => {
    const m = await mountFeature(extensionsFeature({ source: from }), ["palette"], {
      columns: 110,
      rows: 120,
      settings: { progress: { reduceMotion: true } },
    });
    unmount = () => m.view.unmount();
    // Not awaited: opening waits for the first listing, which the test holds back.
    void m.actions.run(EXTENSIONS_OPEN);
    // A cold first render takes longer than one settle.
    await eventually(() => expect(m.view.frame()).toContain("Plugins"));
    return m;
  };

  it("is drawn before the list arrives, so it never pushes the path field down under a click", async () => {
    const base = source();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const m = await open({
      ...base,
      list: async () => {
        await gate;
        return base.list();
      },
    });
    expect(m.view.frame()).toContain("Bundles");
    release();
    await m.settle();
    expect(m.view.frame()).toContain("Bundles");
  });

  it("goes away once the runtime is known to offer no bundle", async () => {
    const m = await open(source([]));
    await m.settle();
    expect(m.view.frame()).not.toMatch(/Plugins {2,}Bundles/u);
  });
});

const KITS: readonly ExtensionBundle[] = [
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
].map((id, at) => ({
  id,
  title: id.toUpperCase(),
  icon: "code",
  description: `Kit ${at}`,
  plugins: [`p${at}`],
}));

describe("extension manager bundle review Back", () => {
  it("hands the focus back to the card the review came from, scrolled into view", async () => {
    const from = inMemoryExtensions(
      Object.fromEntries(KITS.map((_, at) => [`catalog:p${at}`, pkg(`p${at}`)])),
      [],
      KITS,
    );
    const m = await mountFeature(extensionsFeature({ source: from }), ["palette"], {
      columns: 100,
      rows: 30,
      settings: { progress: { reduceMotion: true } },
    });
    unmount = () => m.view.unmount();
    await m.actions.run(EXTENSIONS_OPEN);
    await m.settle();
    await m.view.user.press(m.view.getByRole(CHOICE_ROLE, { name: /^Bundles/u }));
    await m.settle();
    // Scrolled so the seventh card shows and the tab strip has gone off the top.
    await m.view.user.scroll(m.view.getByText(/Kit 1/u), 30);
    await m.settle();
    expect(m.view.frame()).not.toMatch(/Plugins {2,}Bundles/u);
    await m.view.user.press(m.view.getByText(/Kit 6/u));
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name: /^Review \d/u }));
    await m.settle();
    expect(m.view.frame()).toContain("p6 tools");
    await m.view.user.press(m.view.getByRole("button", { name: /^Back$/u }));
    await m.settle();
    const at = m.focused();
    expect(at).not.toBeNull();
    const held = m.view
      .frame()
      .split("\n")
      .slice(at?.row, (at?.row ?? 0) + (at?.height ?? 0))
      .map((line) => line.slice(at?.column, (at?.column ?? 0) + (at?.width ?? 0)))
      .join("\n");
    expect(held).toContain("SEVEN");
  });
});
