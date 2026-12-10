import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionsSource,
  type ExtensionTarget,
  type InstalledExtension,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { framesWhileScrolling } from "./harness.ts";
import { textOf } from "../../../../helpers/edge-text.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const CLOCK: ExtensionDetails = {
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  description: "Shows the time",
  permissions: { mode: "required", capabilities: ["network.fetch", "files.read"] },
  program: "node dist/main.js",
  files: ["dist/main.js", "plugin-manifest.json"],
  commands: [{ name: "time", description: "Print the time" }],
  tools: [{ name: "clock-now", description: "Read the clock" }],
  surfaces: {
    statusSegments: [{ id: "time", text: "12:34 tick" }],
    actions: [{ id: "show", title: "Show the time", command: "time" }],
  },
};
const CLOCK_2: ExtensionDetails = { ...CLOCK, version: "1.1.0" };

/** Status line and extension manager together, so contributions can be seen where they land. */
function both(source: ExtensionsSource): Feature {
  const manager = extensionsFeature({ source });
  return {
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
}

async function mount(
  source: ExtensionsSource,
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(both(source), ["statusline", "palette"], {
    // Reduced motion: the sheet rises in over real time, and a click aimed during the rise misses.
    settings: { statusline: { right: "run" }, progress: { reduceMotion: true }, ...settings },
    columns: 110,
    rows: 50,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  return m;
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
/** The screen with the sheet closed, so the status line shows; the sheet reopens afterwards. */
const behindSheet = async (m: Mounted): Promise<string> => {
  await press(m, /^Close$/u);
  const frame = m.view.frame();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  return frame;
};
const typePath = async (m: Mounted, path: string) => {
  await m.view.user.keyboard(path);
  await m.settle();
};
const source = () =>
  inMemoryExtensions({ "/ext/clock": CLOCK, "/ext/clock2": CLOCK_2, "catalog:clock": CLOCK }, [
    { id: "clock", version: "1.0.0", description: "Shows the time" },
    { id: "weather", version: "2.0.0", description: "Shows the weather" },
  ]);

describe("extension manager", () => {
  it("review lists exactly what the package asks for before anything is installed", async () => {
    const m = await mount(source());
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    const frame = await framesWhileScrolling(m.view, m.settle, textOf("Permissions"));
    expect(frame).toContain("Review before installing");
    for (const text of [
      "network.fetch",
      "files.read",
      "Runs node dist/main.js with full access to your account",
      "/time",
      "clock-now",
      "12:34 tick",
      "Show the time",
      "dist/main.js",
    ]) {
      expect(frame).toContain(text);
    }
    // Reviewing installed nothing: no segment yet.
    expect(frame).not.toContain("Clock v1.0.0 enabled");
  });

  it("a long review scrolls with the page keys while Install has the focus, down to its last tool", async () => {
    const many: ExtensionDetails = {
      ...CLOCK,
      tools: Array.from({ length: 60 }, (_, i) => ({
        name: `tool-${i}`,
        description: `Does ${i}`,
      })),
    };
    const m = await mount(inMemoryExtensions({ "/ext/many": many }, []));
    await typePath(m, "/ext/many{Enter}");
    expect(m.view.frame()).not.toContain("tool-59");
    for (let page = 0; page < 12; page += 1) {
      await m.view.user.keyboard("{PageDown}");
      await m.settle();
    }
    expect(m.view.frame()).toContain("tool-59");
    expect(m.view.frame()).toContain("Install");
  });

  it("review lists the host values a package will receive, and none for a package without", async () => {
    const withValues: ExtensionDetails = {
      ...CLOCK,
      hostValues: ["userThemesDirectory", "sshAgentSocket"],
    };
    const m = await mount(inMemoryExtensions({ "/ext/a": withValues }, []));
    await typePath(m, "/ext/a");
    await press(m, /^Review$/u);
    const frame = await framesWhileScrolling(m.view, m.settle, textOf("Permissions"));
    for (const text of ["Receives from SyPi", "Your themes folder", "Your SSH agent"])
      expect(frame).toContain(text);
    expect(frame).not.toContain("settings file");
  });

  it("review shows no host values section for a package that declares none", async () => {
    const m = await mount(source());
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    expect(await framesWhileScrolling(m.view, m.settle, textOf("Permissions"))).not.toContain(
      "Receives from SyPi",
    );
  });

  it("review marks a tool whose every call needs approval, with the user's wording", async () => {
    const marked: ExtensionDetails = {
      ...CLOCK,
      tools: [{ name: "clock-now", description: "Read the clock", everyCall: true }],
    };
    const m = await mount(inMemoryExtensions({ "/ext/a": marked }, []), {
      extensions: { everyCallLabel: "Approve each time" },
    });
    await typePath(m, "/ext/a");
    await press(m, /^Review$/u);
    expect(await framesWhileScrolling(m.view, m.settle, textOf("Permissions"))).toContain(
      "Approve each time",
    );
  });

  it("review marks no tool when none asks every call", async () => {
    const m = await mount(source(), { extensions: { everyCallLabel: "Approve each time" } });
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    expect(await framesWhileScrolling(m.view, m.settle, textOf("Permissions"))).not.toContain(
      "Approve each time",
    );
  });

  it("installing after review makes the segment appear live, and removing hides it", async () => {
    const m = await mount(source());
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    await press(m, /^Install$/u);
    expect(await behindSheet(m)).toContain("12:34 tick");
    // Its command is the package command's one palette entry, not a second one from here.
    expect(m.actions.list().filter((a) => a.id.startsWith("extension.clock."))).toEqual([]);

    await press(m, /^Remove$/u);
    expect(m.view.frame()).toContain("Remove Clock for good?");
    await press(m, /Yes, remove/u);
    expect(await behindSheet(m)).not.toContain("12:34 tick");
  });

  it("shows a pending state while the runtime switches an extension, and one press is enough", async () => {
    const inner = source();
    const waiting: (() => void)[] = [];
    let calls = 0;
    const gated: ExtensionsSource = {
      ...inner,
      async setEnabled(id, enabled) {
        calls++;
        await new Promise<void>((resolve) => waiting.push(resolve));
        return inner.setEnabled(id, enabled);
      },
    };
    const m = await mount(gated);
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    await press(m, /^Install$/u);
    await press(m, /^Disable$/u);
    expect(m.view.frame()).toContain("Working…");
    await press(m, /^Working…$/u);
    expect(calls).toBe(1);
    for (const resume of waiting) resume();
    await m.settle();
    expect(m.view.frame()).toContain("Enable");
    expect(m.view.frame()).not.toContain("Working…");
  });

  it("disabling takes the contributions away and enabling brings them back", async () => {
    const m = await mount(source());
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    await press(m, /^Install$/u);
    await press(m, /^Disable$/u);
    expect(await behindSheet(m)).not.toContain("12:34 tick");
    await press(m, /^Enable$/u);
    expect(await behindSheet(m)).toContain("12:34 tick");
  });

  it("an update is reviewed first and replaces the installed version", async () => {
    const m = await mount(
      inMemoryExtensions({ "catalog:clock": CLOCK }, [
        { id: "clock", version: "1.0.0", description: "Shows the time" },
      ]),
    );
    await press(m, /^Show details$/u);
    await press(m, /^Install$/u);
    expect(m.view.frame()).toContain("v1.0.0");
    await press(m, /^Update$/u);
    expect(m.view.frame()).toContain("Review before installing");
    expect(m.view.frame()).toContain("v1.0.0 -> v1.0.0");
  });

  it("leads the Plugins tab of Settings", async () => {
    // The catalog cards (standard Card empty state, hint footer) are taller than the default 24 rows.
    const m = await mountFeature(
      extensionsFeature({ source: source() }),
      ["settings.section.plugins"],
      { rows: 50 },
    );
    unmount = () => m.view.unmount();
    await m.settle();
    expect(m.view.frame()).toContain("Shows the weather");
    expect(m.view.frame()).toContain("No extensions installed.");
  });

  it("follows its settings", async () => {
    const m = await mount(source(), { extensions: { showCatalog: false, reviewLabel: "Inspect" } });
    expect(m.view.frame()).not.toContain("Shows the weather");
    expect(m.view.frame()).toContain("Inspect");
    m.config.set(configWith({ extensions: { title: "Add-ons", showCatalog: true } }));
    await m.settle();
    expect(m.view.frame()).toContain("Add-ons");
    expect(m.view.frame()).toContain("Shows the weather");
  });

  it("shows the runtime's reason when the list cannot be read", async () => {
    const m = await mount({
      ...source(),
      list: () => Promise.resolve({ ok: false, reason: "extensions are off" }),
    });
    expect(m.view.frame()).toContain("extensions are off");
  });

  it("review says where the archive is read from, its digest and what else would be downloaded", async () => {
    const reviewed: ExtensionDetails = { ...CLOCK, trust: "Full user access, unsigned" };
    const withFetch = {
      ...inMemoryExtensions({}),
      review: (target: ExtensionTarget) =>
        Promise.resolve({
          ok: true as const,
          review: {
            token: "t",
            target,
            details: reviewed,
            installedVersion: undefined,
            fetch: {
              from: "/checkout/.cache/catalog/sypi-clock-1.0.0.tgz",
              sha256: "sha256:abc",
              pinned: "sha256:abc",
              downloads: ["node 22 from nodejs.org"],
            },
          },
        }),
    };
    const m = await mount(withFetch, { extensions: { sourceLabel: "Fetched from" } });
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    const frame = await framesWhileScrolling(m.view, m.settle, textOf("Permissions"));
    for (const text of [
      "Full user access, unsigned",
      "Fetched from",
      "/checkout/.cache/catalog/sypi-clock-1.0.0.tgz",
      "digest sha256:abc",
      "matches the catalog's pinned digest",
      "Would also download",
      "node 22 from nodejs.org",
    ]) {
      expect(frame).toContain(text);
    }
  });

  it("an installed extension with no known source says how to update it", async () => {
    const orphan: InstalledExtension = { ...CLOCK, enabled: true };
    const m = await mount({
      ...inMemoryExtensions({}),
      list: () => Promise.resolve({ ok: true, installed: [orphan], offers: [] }),
    });
    await press(m, /^Update$/u);
    expect(m.view.frame()).toContain("Type the path of the new version");
  });

  it("refreshes when the runtime reports a change by itself", async () => {
    const hook = { notify: () => undefined as void };
    let installed: InstalledExtension[] = [];
    const m = await mount({
      ...inMemoryExtensions({}),
      list: () => Promise.resolve({ ok: true, installed, offers: [] }),
      onChanged: (next) => {
        hook.notify = next;
        return () => undefined;
      },
    });
    expect(await behindSheet(m)).not.toContain("12:34 tick");
    installed = [{ ...CLOCK, enabled: true }];
    hook.notify();
    await m.settle();
    expect(await behindSheet(m)).toContain("12:34 tick");
  });

  it("is operable by keyboard alone: the path field has focus, Tab reaches Review, Escape leaves the review", async () => {
    const m = await mount(source());
    await typePath(m, "/ext/clock");
    await m.view.user.keyboard("{Tab}{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Review before installing");
    // The sheet takes the focus: Install is the first stop.
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Installed Clock 1.0.0");
    // Focus came back to Review; Shift+Tab goes to the path field.
    await m.view.user.keyboard("{Shift>}{Tab}{/Shift}");
    await typePath(m, "/ext/clock2");
    await m.view.user.keyboard("{Tab}{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Review before installing");
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).not.toContain("Review before installing");
  });

  it("Enter in the path field starts the review, and an install leaves the field empty", async () => {
    const m = await mount(source());
    await typePath(m, "/ext/clock");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Review before installing");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Installed Clock 1.0.0");
    expect(m.view.frame()).not.toContain("/ext/clock");
  });

  it("says Profile refreshed, not the runtime's wording, when a profile reply was superseded", async () => {
    const stale = {
      ...source(),
      install: () =>
        Promise.resolve({
          ok: false as const,
          reason: "profile reply superseded; explicit readback required",
        }),
    };
    const m = await mount(stale);
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    await press(m, /^Install$/u);
    expect(m.view.frame()).toContain("Profile refreshed");
    expect(m.view.frame()).not.toContain("superseded");
    expect(m.view.frame()).not.toContain("readback");
  });
});
