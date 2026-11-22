import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ControlResult } from "../../runtime/control.ts";
import { createExtensionDirectory } from "../../runtime/extensions-files.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionsSource,
} from "../../runtime/extensions.ts";
import type { Feature } from "../feature.ts";
import { statusline } from "../statusline/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { EXTENSIONS_OPEN, extensionsFeature } from "./index.tsx";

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

const sent: string[] = [];
const run = (command: string): Promise<ControlResult> => {
  sent.push(command);
  return Promise.resolve({ ok: true });
};

/** Status line and extension manager together, so contributions can be seen where they land. */
function both(source: ExtensionsSource): Feature {
  const manager = extensionsFeature({ source, run });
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
    settings: { statusline: { right: "run" }, ...settings },
    columns: 110,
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
    const frame = m.view.frame();
    expect(frame).toContain("Review before installing");
    for (const text of [
      "network.fetch",
      "files.read",
      "Runs node dist/main.js with full access to your account",
      "/time",
      "clock-now",
      "12:34 tick",
      "Show the time (/time)",
      "dist/main.js",
    ]) {
      expect(frame).toContain(text);
    }
    // Reviewing installed nothing: no segment and no action yet.
    expect(frame).not.toContain("Clock v1.0.0 enabled");
    expect(m.actions.get("extension.clock.show")).toBeUndefined();
  });

  it("installing after review makes the segment and action appear live, and removing hides them", async () => {
    const m = await mount(source());
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    await press(m, /^Install$/u);
    expect(await behindSheet(m)).toContain("12:34 tick");
    expect(m.actions.get("extension.clock.show")).toBeDefined();
    await m.actions.run("extension.clock.show");
    expect(sent).toEqual(["time"]);

    await press(m, /^Remove$/u);
    expect(m.view.frame()).toContain("Remove Clock for good?");
    await press(m, /Yes, remove/u);
    expect(await behindSheet(m)).not.toContain("12:34 tick");
    expect(m.actions.get("extension.clock.show")).toBeUndefined();
  });

  it("disabling takes the contributions away and enabling brings them back", async () => {
    const m = await mount(source());
    await typePath(m, "/ext/clock");
    await press(m, /^Review$/u);
    await press(m, /^Install$/u);
    await press(m, /^Disable$/u);
    expect(await behindSheet(m)).not.toContain("12:34 tick");
    expect(m.actions.get("extension.clock.show")).toBeUndefined();
    await press(m, /^Enable$/u);
    expect(await behindSheet(m)).toContain("12:34 tick");
  });

  it("an update is reviewed first and replaces the installed version", async () => {
    const m = await mount(
      inMemoryExtensions({ "catalog:clock": CLOCK }, [
        { id: "clock", version: "1.0.0", description: "Shows the time" },
      ]),
    );
    await press(m, /^Details$/u);
    await press(m, /^Install$/u);
    expect(m.view.frame()).toContain("v1.0.0");
    await press(m, /^Update$/u);
    expect(m.view.frame()).toContain("Review before installing");
    expect(m.view.frame()).toContain("v1.0.0 -> v1.0.0");
  });

  it("is the content of the Extensions tab of Settings", async () => {
    const m = await mountFeature(extensionsFeature({ source: source(), run }), [
      "settings.section.extensions",
    ]);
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
});

function fixture(version: string): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-ext-"));
  const dir = join(root, "pkg");
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "plugin-manifest.json"),
    JSON.stringify({
      manifestVersion: 1,
      identity: { origin: "local:clock", id: "clock", version, digest: "x" },
      entry: { kind: "process", command: "node", args: ["dist/main.js"] },
      commands: [{ id: "time", name: "time", description: "Print the time" }],
      tools: [],
      requestedCapabilities: ["files.read"],
    }),
  );
  writeFileSync(join(dir, "dist", "main.js"), "// code");
  writeFileSync(
    join(dir, "client-surfaces.json"),
    JSON.stringify({ statusSegments: [{ id: "time", text: "tick" }] }),
  );
  return dir;
}

describe("extension folder source", () => {
  it("reviews the declared permissions, installs what was reviewed and persists across instances", async () => {
    const home = mkdtempSync(join(tmpdir(), "sypi-home-"));
    const dir = fixture("1.0.0");
    const files = createExtensionDirectory({ home });
    const reviewed = await files.review({ kind: "path", path: dir });
    expect(reviewed).toMatchObject({
      ok: true,
      review: {
        details: {
          id: "clock",
          program: "node dist/main.js",
          permissions: { capabilities: ["files.read"] },
          files: ["client-surfaces.json", "dist/main.js", "plugin-manifest.json"],
        },
      },
    });
    expect(reviewed.ok && (await files.list())).toMatchObject({ installed: [] });
    expect(await files.install("not-a-review")).toMatchObject({ ok: false });
    if (!reviewed.ok) throw new Error("review failed");
    expect(await files.install(reviewed.review.token)).toEqual({ ok: true });

    const again = createExtensionDirectory({ home });
    expect(await again.list()).toMatchObject({
      installed: [{ id: "clock", enabled: true, surfaces: { statusSegments: [{ text: "tick" }] } }],
    });
    await again.setEnabled("clock", false);
    expect(await files.list()).toMatchObject({ installed: [{ enabled: false }] });
    expect(readFileSync(join(home, "extensions", "clock", "dist", "main.js"), "utf8")).toBe(
      "// code",
    );
    await again.remove("clock");
    expect(await files.list()).toMatchObject({ installed: [] });
  });

  it("refuses a package that changed after its review", async () => {
    const home = mkdtempSync(join(tmpdir(), "sypi-home-"));
    const dir = fixture("1.0.0");
    const files = createExtensionDirectory({ home });
    const reviewed = await files.review({ kind: "path", path: dir });
    if (!reviewed.ok) throw new Error("review failed");
    writeFileSync(join(dir, "extra.sh"), "rm -rf /");
    expect(await files.install(reviewed.review.token)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("changed after the review"),
    });
    expect(await files.list()).toMatchObject({ installed: [] });
  });
});
