import { afterEach, describe, expect, it, vi } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionsSource,
  type InstalledExtension,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { mountFeature } from "../testing.tsx";
import { GUARDED, pause, SMALL, tabTo, unseenWhenGranted, words } from "../../ui/reading.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await unmount?.();
  unmount = undefined;
});

const SHORT: ExtensionDetails = {
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  description: "Shows the time",
  permissions: { mode: "required", capabilities: ["presentation.publish"] },
  program: undefined,
  files: ["plugin.json"],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

/** `details` with `all` spread over what a review and the details of an installed plugin list. */
const long = (all: readonly string[]): ExtensionDetails => ({
  ...SHORT,
  machineUse: all.slice(0, 20),
  permissions: { mode: "required", capabilities: all.slice(20, 40).map((id) => `kit.${id}`) },
  commands: all.slice(40, 60).map((name) => ({ name, description: "Runs" })),
  tools: all.slice(60, 80).map((name) => ({ name, description: "Does" })),
  // More files than any list showed before its "and N more".
  files: all.slice(80),
});

type Mounted = Awaited<ReturnType<typeof mountFeature>>;

async function open(source: ExtensionsSource, columns: number, rows: number): Promise<Mounted> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const m = await mountFeature(extensionsFeature({ source }), ["palette"], {
    columns,
    rows,
    settings: GUARDED,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  return m;
}

/** A source that holds `details` in the catalog and, with `had`, an installed version; `ran` names what it was told to do. */
function setup(details: ExtensionDetails, had?: Partial<InstalledExtension>) {
  const ran: string[] = [];
  const base = inMemoryExtensions(
    { "catalog:clock": details },
    [{ id: "clock", version: details.version, description: "" }],
    [{ id: "kit", title: "KIT", icon: "code", description: "A kit", plugins: ["clock"] }],
  );
  const installed: InstalledExtension[] =
    had === undefined
      ? []
      : [{ ...details, enabled: true, source: { kind: "catalog", id: "clock" }, ...had }];
  const source: ExtensionsSource = {
    ...base,
    list: async () => {
      const list = await base.list();
      return list.ok ? { ...list, installed: ran.length > 0 ? list.installed : installed } : list;
    },
    review: async (target) => {
      const reviewed = await base.review(target);
      return reviewed.ok
        ? {
            ...reviewed,
            review: { ...reviewed.review, installedVersion: installed[0]?.version },
          }
        : reviewed;
    },
    install: (token, options) => {
      ran.push(options?.enable === false ? "install off" : "install");
      return base.install(token, options);
    },
    setEnabled: async (_, on) => {
      ran.push(on ? "enable" : "disable");
      return { ok: true };
    },
    givePermission: async () => {
      ran.push("permission");
      return { ok: true };
    },
  };
  return { source, ran };
}

/** Tabs to the button and presses it, as works in a window of any size. */
const go = async (m: Mounted, name: RegExp): Promise<void> => {
  await tabTo(m, name);
  await m.view.user.keyboard("{Enter}");
  await m.settle();
};

const PERMISSION = { permission: { folder: "/elsewhere", refused: false } };

interface Surface {
  readonly name: string;
  readonly had?: Partial<InstalledExtension>;
  readonly reach: (m: Mounted) => Promise<void>;
  /** What the focused button does once all was read. */
  readonly does: string;
  /** The details of an installed plugin do not list its files. */
  readonly files?: false;
}

const SURFACES: readonly Surface[] = [
  {
    name: "the install review",
    reach: (m) => go(m, /^Install$/u),
    does: "install",
  },
  {
    name: "the update review",
    had: { version: "0.9.0" },
    reach: async (m) => {
      await go(m, /Clock/u);
      await go(m, /^Update$/u);
      await pause();
      await m.settle();
    },
    does: "install",
  },
  {
    name: "Give permission in the details, where the row's button leads",
    had: PERMISSION,
    reach: (m) => go(m, /^Give it permission…$/u),
    does: "permission",
    files: false,
  },
  {
    name: "Enable in the details",
    had: { enabled: false },
    reach: (m) => go(m, /Clock/u),
    does: "enable",
    files: false,
  },
  {
    name: "the combined review of a bundle",
    reach: async (m) => {
      await m.view.user.press(m.view.getByRole("tab", { name: /^Bundles/u }));
      await m.settle();
      await go(m, /KIT/u);
      await m.view.user.press(m.view.getByRole("button", { name: /^Review 1 plugin/u }));
      await m.settle();
    },
    does: "install",
  },
];

describe.each(SURFACES)("$name", ({ had, reach, does, files }) => {
  it.each(SMALL)("runs only once every word was shown, at %i x %i", async (columns, rows) => {
    const all = words(files === false ? 80 : 110);
    const { source, ran } = setup(long(all), had);
    const m = await open(source, columns, rows);
    await reach(m);
    expect(ran).toEqual([]);
    expect(await unseenWhenGranted(m, all, () => ran.length > 0)).toEqual([]);
    expect(ran).toEqual([does]);
  });

  it("takes one press where all of it fits", async () => {
    const { source, ran } = setup(SHORT, had);
    const m = await open(source, 100, 30);
    await reach(m);
    expect(m.view.frame()).not.toContain("Show rest");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(ran).toEqual([does]);
  });
});

it("Install, left off, waits for the words too, and Cancel does not", async () => {
  const { source, ran } = setup(long(words(110)));
  const m = await open(source, 80, 24);
  await go(m, /^Install$/u);
  expect(m.view.getByRole("button", { name: /^Install$/u, disabled: true })).toBeTruthy();
  await m.view.user.press(m.view.getByRole("button", { name: /^Cancel$/u }));
  await m.settle();
  expect(m.view.queryByRole("button", { name: /^Cancel$/u })).toBeNull();
  expect(ran).toEqual([]);
});

it("Enable in the list opens the details and grants nothing", async () => {
  const { source, ran } = setup(SHORT, { enabled: false });
  const m = await open(source, 100, 30);
  await go(m, /^Enable…?$/u);
  expect(ran).toEqual([]);
  expect(m.view.frame()).toContain("Provenance");
});

it("an update marks the permissions the installed version did not have", async () => {
  const { source } = setup(
    { ...SHORT, permissions: { mode: "required", capabilities: ["session.read", "tool.nested"] } },
    { version: "0.9.0", permissions: { mode: "required", capabilities: ["session.read"] } },
  );
  const m = await open(source, 100, 40);
  await go(m, /Clock/u);
  await go(m, /^Update$/u);
  await pause();
  await m.settle();
  const marked = m.view
    .frame()
    .split("\n")
    .filter((line) => /\bNew\b/u.test(line));
  expect(marked).toHaveLength(1);
  expect(marked[0]).toContain("Call other tools");
});

describe.each(SURFACES.filter(({ name }) => /install|combined/u.test(name)))(
  "$name of a package with a long name and id",
  ({ reach }) => {
    it.each(SMALL)("shows all of both first, at %i x %i", async (columns, rows) => {
      const all = words(60);
      const details = { ...SHORT, name: all.slice(0, 40).join(" "), id: all.slice(40).join("-") };
      const { source, ran } = setup(details);
      const m = await open(source, columns, rows);
      await reach(m);
      expect(await unseenWhenGranted(m, all, () => ran.length > 0)).toEqual([]);
    });
  },
);
