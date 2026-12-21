import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { watchThemes } from "../../../../../apps/sypi/src/theme/live.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { applyIconPack } from "../../../../../apps/sypi/src/theme/icons/apply.ts";
import { loadIconPacks, parseIconPack } from "../../../../../apps/sypi/src/theme/icons/load.ts";
import { BUILTIN_ICON_PACKS } from "../../../../../apps/sypi/src/theme/icons/packs.ts";
import {
  fileIconKey,
  ICON_KEYS,
  UNICODE_ICONS,
} from "../../../../../apps/sypi/src/theme/icons/table.ts";
import { ICON_IDS } from "../../../../../apps/sypi/src/theme/tokens.ts";

const theme = buildCatalog(builtinThemes()).themes[0];
if (theme === undefined) throw new Error("no theme");

const drawn = (settings: Record<string, Record<string, unknown>>, packs = BUILTIN_ICON_PACKS) =>
  applyIconPack(theme, testConfig(settings), packs);

describe("icon pack table", () => {
  it("states the value every glyph setting has by default, so a pack never overrides a chosen glyph by mistake", () => {
    const config = testConfig();
    expect(ICON_KEYS.length).toBeGreaterThan(0);
    for (const key of ICON_KEYS) {
      if (key in theme.icons) continue;
      if (!key.includes(".")) continue;
      const value = key.split(".").reduce<unknown>((node, part) => (node as never)?.[part], config);
      expect(value, key).toBe(UNICODE_ICONS[key]);
    }
    expect(Object.entries(theme.icons)).not.toHaveLength(0);
    for (const [key, glyph] of Object.entries(theme.icons)) expect(glyph).toBe(UNICODE_ICONS[key]);
  });

  it("only lets built-in packs set known glyphs", () => {
    const known = new Set<string>(ICON_KEYS);
    expect(
      BUILTIN_ICON_PACKS.flatMap((pack) =>
        Object.keys(pack.icons)
          .filter((key) => !known.has(key))
          .map((key) => `${pack.id} ${key}`),
      ),
    ).toEqual([]);
    expect(BUILTIN_ICON_PACKS.map((pack) => pack.id)).toEqual([
      "unicode",
      "nerd-font",
      "ascii",
      "emoji",
      "minimal",
      "outline",
      "heavy",
      "tags",
    ]);
  });

  it("ascii pack draws every IconId in printable ASCII with zero ? fallbacks", () => {
    const ascii = BUILTIN_ICON_PACKS.find((pack) => pack.id === "ascii");
    if (ascii === undefined) throw new Error("ascii pack missing");
    expect(ICON_IDS.length).toBeGreaterThan(0);
    for (const id of ICON_IDS) {
      const glyph = ascii.icons[id];
      expect(glyph, `ascii ${id}`).toMatch(/^[\x21-\x7e]+$/u);
      expect(glyph, `ascii ${id}`).not.toBe("?");
    }
    const entries = Object.entries(ascii.icons);
    expect(entries.length).toBeGreaterThan(0);
    for (const [key, glyph] of entries) {
      expect(glyph, `ascii ${key}`).toMatch(/^[\x20-\x7e]+$/u);
      expect(glyph, `ascii ${key}`).not.toBe("?");
    }
  });

  it("classes paths by extension", () => {
    expect(fileIconKey("src/")).toBe("folder");
    expect(fileIconKey("a/b.TS")).toBe("fileCode");
    expect(fileIconKey("logo.png")).toBe("fileImage");
    expect(fileIconKey("Makefile")).toBe("file");
  });
});

describe("applying a pack", () => {
  it("unicode changes nothing", () => {
    const base = testConfig();
    expect(applyIconPack(theme, base, BUILTIN_ICON_PACKS)).toEqual({ theme, config: base });
  });

  it("each pack draws its own theme, status, todo and tool glyphs", () => {
    const seen = new Set<string>();
    for (const id of ["nerd-font", "ascii", "emoji", "minimal"]) {
      const out = drawn({ appearance: { icons: id } });
      seen.add(
        `${out.theme.icons.success}${out.config.todos.glyphs.done}${out.config.jobs.glyphs.running}`,
      );
    }
    expect(seen.size).toBe(4);
    const nerd = drawn({ appearance: { icons: "nerd-font" } });
    expect(nerd.config.tools.icons.bash).not.toBe("");
    expect(nerd.config.icons["folder"]).toBe("\uf07b");
  });

  it("the outline, heavy and tags packs draw their own marks and leave the rest unicode", () => {
    const outline = drawn({ appearance: { icons: "outline" } });
    expect(outline.theme.icons.success).toBe("\u25cb");
    expect(outline.theme.icons.tool).toBe("\u25ab");
    expect(drawn({ appearance: { icons: "heavy" } }).theme.icons.success).toBe("\u2714");
    const tags = drawn({ appearance: { icons: "tags" } });
    expect(tags.config.icons["file"]).toBe("[f]");
    expect(tags.config.tools.icons.bash).toBe("[$]");
    expect(tags.theme.icons.success).toBe(UNICODE_ICONS["success"]);
  });

  it("a glyph the pack lacks stays unicode", () => {
    const minimal = drawn({ appearance: { icons: "minimal" } });
    expect(minimal.theme.icons.gem).toBe(UNICODE_ICONS["gem"]);
    expect(minimal.config.goal.bar.filled).toBe(UNICODE_ICONS["goal.bar.filled"]);
  });

  it("an unknown pack id falls back to unicode", () => {
    const out = drawn({ appearance: { icons: "no-such-pack" } });
    expect(out.theme.icons.success).toBe(UNICODE_ICONS["success"]);
  });

  it("keeps a glyph the user chose in its own setting, and an override beats everything", () => {
    const out = drawn({
      appearance: { icons: "emoji", iconOverrides: { "jobs.glyphs.done": "OK", file: "F" } },
      todos: { glyphDone: "DONE" },
    });
    expect(out.config.todos.glyphs.done).toBe("DONE");
    expect(out.config.jobs.glyphs.done).toBe("OK");
    expect(out.config.icons["file"]).toBe("F");
    expect(out.config.todos.glyphs.pending).toBe("\u2b1c");
  });

  it("a theme's own icon is kept unless overridden", () => {
    const themed = { ...theme, icons: { ...theme.icons, success: "S" } };
    const out = applyIconPack(
      themed,
      testConfig({ appearance: { icons: "emoji" } }),
      BUILTIN_ICON_PACKS,
    );
    expect(out.theme.icons.success).toBe("S");
    expect(out.theme.icons.danger).toBe("\u274c");
  });

  it("draws a pack that a package added", () => {
    const pack = { id: "dots", name: "Dots", icons: { success: "o", "todos.glyphs.done": "O" } };
    const out = drawn({ appearance: { icons: "dots" } }, [pack]);
    expect(out.theme.icons.success).toBe("o");
    expect(out.config.todos.glyphs.done).toBe("O");
  });

  it("uses the complete ASCII pack whenever appearance.ascii is enabled, regardless of selected pack", () => {
    const out = drawn({ appearance: { ascii: true, icons: "emoji" } });
    expect(ICON_IDS.length).toBeGreaterThan(0);
    for (const id of ICON_IDS) {
      const glyph = out.theme.icons[id];
      expect(glyph, id).toMatch(/^[\x21-\x7e]+$/u);
      expect(glyph, id).not.toBe("?");
    }
    expect(out.config.todos.glyphs.done).toBe("[x]");
    expect(out.config.jobs.glyphs.running).toBe("*");
  });
});

describe("icon settings", () => {
  it("refuse an override of an unknown icon", () => {
    expect(() => testConfig({ appearance: { iconOverrides: { nope: "x" } } })).toThrow(
      /not a known icon/u,
    );
  });
});

describe("icon pack files", () => {
  it("parse valid packs and name what is wrong with the rest", () => {
    expect(parseIconPack({ id: "a-b", name: "A", icons: { success: "!" } })).toHaveProperty("pack");
    const bad = parseIconPack({ id: "A B", name: "", icons: { nope: 1, success: 2 } });
    expect("problems" in bad && bad.problems).toHaveLength(4);
  });

  it("load from a folder, reporting the bad file and keeping the good one", async () => {
    const folder = mkdtempSync(join(tmpdir(), "sypi-icons-"));
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, "a.json"),
        JSON.stringify({ id: "a", name: "A", icons: { info: "?" } }),
      );
      writeFileSync(join(folder, "b.json"), "{");
      const loaded = await loadIconPacks(folder);
      expect(loaded.packs.map((pack) => pack.id)).toEqual(["a"]);
      expect(loaded.problems).toHaveLength(1);
      expect((await loadIconPacks(join(folder, "missing"))).packs).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe("icon pack folder", () => {
  it("is followed live: a pack file dropped into <themes>/icons shows up without a restart", async () => {
    const folder = mkdtempSync(join(tmpdir(), "sypi-icons-live-"));
    const initial = buildCatalog(builtinThemes());
    const watch = watchThemes({
      builtin: builtinThemes(),
      directory: () => folder,
      initial,
      pollMs: 20,
    });
    try {
      expect(watch.catalog.iconPacks).toEqual([]);
      const changed = new Promise<void>((resolve) => watch.catalog.subscribe(resolve));
      mkdirSync(join(folder, "icons"));
      writeFileSync(
        join(folder, "icons", "dots.json"),
        JSON.stringify({ id: "dots", name: "Dots", icons: { info: "?" } }),
      );
      await changed;
      expect(watch.catalog.iconPacks.map((pack) => pack.id)).toEqual(["dots"]);
    } finally {
      watch.stop();
      rmSync(folder, { recursive: true });
    }
  });
});
