import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyOverrides, buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { loadUserThemes } from "../../../../apps/sypi/src/theme/spec.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import type { ThemeSpec } from "../../../../apps/sypi/src/theme/tokens.ts";

describe("theme catalog", () => {
  it("a child theme inherits its parent's tokens and overrides what it states", () => {
    const child: ThemeSpec = {
      id: "synthryn-large",
      name: "Synthryn Large",
      extends: "synthryn",
      typography: { body: "text-lg" },
      icons: { gem: "G" },
    };
    const catalog = buildCatalog(builtinThemes(), [child]);
    const theme = catalog.get("synthryn-large");
    expect(theme?.typography.body).toBe("text-lg");
    expect(theme?.typography.title).toBe("text-xl");
    expect(theme?.colors.accent).toBe("#f16a46");
    expect(theme?.icons.gem).toBe("G");
  });

  it("leaves out a theme that extends itself or a missing theme and keeps the rest", () => {
    const loop: ThemeSpec = { id: "loop", name: "Loop", extends: "loop" };
    const orphan: ThemeSpec = { id: "orphan", name: "Orphan", extends: "nowhere" };
    const catalog = buildCatalog(builtinThemes(), [loop, orphan]);
    expect(catalog.get("loop")).toBeUndefined();
    expect(catalog.get("orphan")).toBeUndefined();
    expect(catalog.get("synthryn")).toBeDefined();
    expect(catalog.problems.join("\n")).toMatch(/loop.*extends itself/u);
    expect(catalog.problems.join("\n")).toMatch(/orphan.*unknown theme "nowhere"/u);
  });

  it("hands out one theme object per id and reports a user theme's contrast misses", () => {
    const faint: ThemeSpec = {
      id: "faint",
      name: "Faint",
      extends: "synthryn",
      colors: { subtle: "#2a2a2a" },
    };
    const catalog = buildCatalog(builtinThemes(), [faint]);
    expect(catalog.get("faint")).toBe(catalog.get("faint"));
    expect(catalog.themes).toContain(catalog.get("faint"));
    expect(catalog.themes.map((theme) => theme.id)).toEqual(
      [...builtinThemes(), faint].map((spec) => spec.id),
    );
    expect(catalog.problems.join("\n")).toMatch(/theme faint:/u);
    expect(catalog.get("nowhere")).toBeUndefined();
  });

  it("a user theme that extends its own id lays its tokens over the built-in instead of looping", () => {
    const edit: ThemeSpec = {
      id: "midnight",
      name: "Midnight",
      extends: "midnight",
      colors: { accent: "#ff8800" },
    };
    const catalog = buildCatalog(builtinThemes(), [edit]);
    const base = buildCatalog(builtinThemes()).get("midnight");
    expect(catalog.get("midnight")?.colors.accent).toBe("#ff8800");
    expect(catalog.get("midnight")?.colors.canvas).toBe(base?.colors.canvas);
    expect(catalog.userIds.has("midnight")).toBe(true);
    expect(catalog.themes.map((theme) => theme.id)).toEqual(builtinThemes().map((spec) => spec.id));
    expect(catalog.problems).toEqual([]);
  });

  it("applies the user's token overrides over the active theme", () => {
    const base = buildCatalog(builtinThemes()).get("midnight");
    if (base === undefined) throw new Error("midnight missing");
    const themed = applyOverrides(base, {
      typography: { title: "text-2xl" },
      spacing: { compact: { pad: "p-0" } },
    });
    expect(themed.id).toBe("midnight");
    expect(themed.typography.title).toBe("text-2xl");
    expect(themed.spacing.compact.pad).toBe("p-0");
    expect(themed.spacing.compact.gap).toBe(base.spacing.compact.gap);
    expect(themed.colors.canvas).toBe(base.colors.canvas);
  });
});

describe("user themes directory", () => {
  it("loads valid themes, reports refused files, and tolerates a missing directory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sypi-themes-"));
    try {
      await writeFile(
        join(directory, "dusk.json"),
        JSON.stringify({
          id: "dusk",
          name: "Dusk",
          extends: "midnight",
          colors: { accent: "#ff8800" },
        }),
      );
      await writeFile(
        join(directory, "bad.json"),
        JSON.stringify({ id: "Bad Id", colors: { ink: "red" } }),
      );
      await writeFile(join(directory, "broken.json"), "{");
      await writeFile(join(directory, "notes.txt"), "ignored");
      const loaded = await loadUserThemes(directory);
      expect(loaded.specs.map((spec) => spec.id)).toEqual(["dusk"]);
      expect(loaded.problems.filter((line) => line.startsWith("bad.json")).length).toBeGreaterThan(
        1,
      );
      expect(loaded.problems.some((line) => line.startsWith("broken.json"))).toBe(true);
      const catalog = buildCatalog(builtinThemes(), loaded.specs, loaded.problems);
      expect(catalog.get("dusk")?.colors.accent).toBe("#ff8800");
      expect(catalog.get("dusk")?.colors.canvas).toBe("#191b22");
      expect((await loadUserThemes(join(directory, "absent"))).problems).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
