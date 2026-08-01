import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initTheme, Theme } from "@synthryn/sypi-coding-agent";
import { describe, expect, it } from "vitest";
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import { createHarness } from "../../test/harness.ts";
import { writeProfile } from "../../core/profile.ts";
import { auditTheme, describeFindings, type ThemeSpec } from "./audit.ts";
import {
  ansiIndexToRgb,
  contrastRatio,
  deltaE,
  parseHex,
  quantizeTo256,
  simulate,
  toLch,
} from "./color.ts";
import brandData from "./brand.json" with { type: "json" };
import { SUCCESS_HUE_SHIFT } from "./derive.ts";
import theme, { themePickerNames } from "./index.ts";
import {
  bundledPath,
  BUILTIN_THEME_IDENTITY_COUNT,
  BUILTIN_THEME_PROVENANCE,
  builtinThemeIdentities,
  DEFAULT_THEME,
  detectDepth,
  detectFamily,
  libraryThemes,
  loadCollection,
  mirrorThemes,
  migrateThemePreference,
  resolveThemePreference,
  seedThemes,
  selectTheme,
  themeGalleryCatalog,
} from "./library.ts";
import { colorLiteralFindings, scanSource } from "./literals.ts";
import { buildLibrary, solveSuccessHueShift } from "./recipes.ts";
import { CRITICAL_PAIRS, ROLES } from "./roles.ts";
import { themeSchema } from "./schema.ts";
import { parseTheme, readTheme, ThemeError } from "./theme-file.ts";

const DOMAIN = dirname(fileURLToPath(import.meta.url));
const ROOT = join(DOMAIN, "..", "..");

function specs(): ThemeSpec[] {
  return libraryThemes();
}

/** ESC as data, so the SGR patterns below are built rather than written inline. */
const ESC = "\u001b";
const PALETTE_ESCAPE = new RegExp(`^${ESC}\\[38;5;\\d+m$`, "u");
const ANY_SGR = new RegExp(`${ESC}\\[[0-9;]*m`, "gu");

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "sypi-theme-"));
}

function tempThemesDir(): string {
  return join(tempDir(), "themes");
}

describe("shipped library", () => {
  it("ships a theme for every family and depth, with the brand default", () => {
    const names = specs().map((spec) => spec.name);
    expect(names).toContain(DEFAULT_THEME);
    expect(DEFAULT_THEME).toBe("synthryn");
    for (const depth of ["truecolor", "palette", "ansi16"] as const) {
      for (const family of ["dark", "light"] as const) {
        expect(
          specs().some((spec) => spec.depth === depth && spec.family === family),
          `no ${family} ${depth} theme ships`,
        ).toBe(true);
      }
    }
  });

  it("every theme loads with every role answered", () => {
    for (const spec of specs()) {
      const doc = readTheme(bundledPath(spec));
      expect(doc.name).toBe(spec.name);
      for (const role of ROLES) {
        expect(doc.colors[role], `${spec.name} leaves ${role} unanswered`).toBeDefined();
      }
    }
  });

  it("keeps every bundled theme on the local published schema", () => {
    for (const spec of specs()) {
      const raw = JSON.parse(readFileSync(bundledPath(spec), "utf8")) as { $schema?: unknown };
      expect(raw.$schema, `${spec.name} uses an external schema`).toBe("../theme.schema.json");
    }
  });

  it("every theme passes contrast, separation and depth against its own declaration", () => {
    const findings = specs().flatMap((spec) => auditTheme(readTheme(bundledPath(spec)), spec));
    expect(describeFindings(findings)).toBe("");
  });

  it("ships forty-eight selectable SyPi identities with paired appearances", () => {
    const identities = builtinThemeIdentities();
    expect(identities).toHaveLength(BUILTIN_THEME_IDENTITY_COUNT);
    expect(identities).toContain("maple");
    expect(identities).toContain("synthryn");
    expect(new Set(identities).size).toBe(BUILTIN_THEME_IDENTITY_COUNT);
    expect(BUILTIN_THEME_PROVENANCE).toEqual({
      owner: "SyPi",
      method: "semantic LCh recipe derivation and local accessibility audit",
      externalPaletteInput: false,
    });
    for (const identity of identities) {
      expect(specs().some((spec) => spec.name === identity && spec.family === "dark")).toBe(true);
      const lightName = identity.endsWith("-contrast")
        ? `${identity.slice(0, -"-contrast".length)}-light-contrast`
        : `${identity}-light`;
      expect(specs().some((spec) => spec.name === lightName && spec.family === "light")).toBe(true);
    }
  });

  it("ships generated palette appearances as measured dark and light pairs", () => {
    const owned = specs().filter((spec) => spec.name.startsWith("sypi-"));
    expect(owned).toHaveLength(88);
    expect(owned.filter((spec) => spec.family === "dark")).toHaveLength(44);
    expect(owned.filter((spec) => spec.family === "light")).toHaveLength(44);
    for (const spec of owned) {
      expect(spec.depth, spec.name).toBe("truecolor");
      expect(spec.accessibility, spec.name).toBeDefined();
      expect(spec.label, spec.name).toMatch(/^SyPi /u);
    }
  });

  it("generates gallery metadata and a snapshot fixture for every shipped theme", () => {
    const catalog = themeGalleryCatalog();
    const onDisk: unknown = JSON.parse(readFileSync(join(DOMAIN, "gallery.json"), "utf8"));
    expect(onDisk).toEqual(catalog);
    expect(catalog.themes).toHaveLength(specs().length);
    expect(catalog.previewFixtures).toHaveLength(specs().length);
    expect(new Set(catalog.themes.map((entry) => entry.name)).size).toBe(specs().length);
    for (const entry of catalog.themes) {
      expect(entry.accessibility.backgrounds).toHaveLength(2);
      expect(entry.accessibility.contrast).toContain("audited");
      expect(entry.accessibility.colorVision).toContain("audited");
      expect(catalog.previewFixtures.some((fixture) => fixture.id === entry.previewFixture)).toBe(
        true,
      );
    }
  });

  it("records a stated reason for every waived check rather than hiding it", () => {
    for (const spec of specs()) {
      if (spec.waives === undefined) continue;
      expect(spec.waives.length, `${spec.name} waives nothing but names the field`).toBeGreaterThan(
        0,
      );
      expect(
        (spec.waiver ?? "").length,
        `${spec.name} waives a check without saying why`,
      ).toBeGreaterThan(40);
    }
  });

  it("the derived themes on disk match their recipes", () => {
    for (const built of buildLibrary()) {
      const spec = specs().find((entry) => entry.name === built.name);
      expect(spec, `${built.name} is built but not in the library manifest`).toBeDefined();
      const onDisk: unknown = JSON.parse(readFileSync(bundledPath(spec as ThemeSpec), "utf8"));
      expect(onDisk, `${built.name} differs from its recipe - run npm run gen:themes`).toEqual(
        built,
      );
    }
  });

  it("the published schema matches the role vocabulary", () => {
    const onDisk: unknown = JSON.parse(readFileSync(join(DOMAIN, "theme.schema.json"), "utf8"));
    expect(onDisk).toEqual(themeSchema());
  });
});

describe("brand derivation", () => {
  const brandHues = Object.values(brandData.tokens).map((hex) => toLch(parseHex(hex)).h);

  function nearestBrandHue(hue: number): number {
    return brandHues.reduce((least, brand) => {
      const distance = Math.min(Math.abs(hue - brand), 360 - Math.abs(hue - brand));
      return Math.min(least, distance);
    }, 360);
  }

  it("keeps every brand-family stop on a brand hue", () => {
    const synthryn = specs().find((spec) => spec.name === "synthryn") as ThemeSpec;
    const raw = JSON.parse(readFileSync(bundledPath(synthryn), "utf8")) as {
      vars: Record<string, string>;
    };
    for (const [stop, hex] of Object.entries(raw.vars)) {
      // Four stops leave the brand by design: the success hue the brand does
      // not have, and the caution/danger rotations off the accent.
      if (["ok", "surfaceOk", "warn", "danger", "surfaceDanger"].includes(stop)) continue;
      const { h, c } = toLch(parseHex(hex));
      if (c < 5) continue; // a near-neutral has no hue to hold
      expect(nearestBrandHue(h), `${stop} drifted off every brand hue`).toBeLessThan(8);
    }
  });

  it("re-solves the success hue and gets the value the palette was built with", () => {
    expect(solveSuccessHueShift()).toBe(SUCCESS_HUE_SHIFT);
  });

  it("separates every critical pair under each dichromacy, not by hue alone", () => {
    const synthryn = specs().find((spec) => spec.name === "synthryn") as ThemeSpec;
    const doc = readTheme(bundledPath(synthryn));
    for (const [left, right] of CRITICAL_PAIRS) {
      const a = doc.colors[left];
      const b = doc.colors[right];
      if (a.kind === "terminal" || b.kind === "terminal") throw new Error("pair is unexpressed");
      for (const vision of ["protanopia", "deuteranopia", "tritanopia"] as const) {
        expect(
          deltaE(simulate(a.rgb, vision), simulate(b.rgb, vision)),
          `${left}/${right} under ${vision}`,
        ).toBeGreaterThan(22);
      }
      // Colour removed entirely: the pair still differs in brightness.
      expect(contrastRatio(a.rgb, b.rgb), `${left}/${right} in monochrome`).toBeGreaterThan(1.3);
    }
  });
});

describe("degradation", () => {
  it("quantizes exactly as the host does when it drops to 256 colours", () => {
    const spec = specs().find((entry) => entry.name === "synthryn") as ThemeSpec;
    const raw = JSON.parse(readFileSync(bundledPath(spec), "utf8")) as {
      vars: Record<string, string>;
      colors: Record<string, string>;
    };
    const fg: Record<string, string> = {};
    const bg: Record<string, string> = {};
    for (const [role, varName] of Object.entries(raw.colors)) {
      const hex = raw.vars[varName] ?? "";
      if (role.endsWith("Bg")) bg[role] = hex;
      else fg[role] = hex;
    }
    // The host's own renderer in 256-colour mode is the reference; our
    // quantizer has to agree with it or every degradation claim is guesswork.
    const hostTheme = new Theme(fg as never, bg as never, "256color") as unknown as {
      getFgAnsi: (role: string) => string;
    };
    for (const [role, hex] of Object.entries(fg)) {
      const emitted = hostTheme.getFgAnsi(role);
      expect(emitted, `${role} is not a palette escape`).toMatch(PALETTE_ESCAPE);
      const index = Number.parseInt(/38;5;(\d+)m$/u.exec(emitted)?.[1] ?? "-1", 10);
      expect(index, `${role} quantized differently from the host`).toBe(
        quantizeTo256(parseHex(hex)),
      );
    }
  });

  it("keeps a 16-colour theme inside the sixteen slots a basic terminal owns", () => {
    for (const spec of specs().filter((entry) => entry.depth === "ansi16")) {
      const doc = readTheme(bundledPath(spec));
      for (const role of ROLES) {
        const resolved = doc.colors[role];
        expect(resolved.kind, `${spec.name}.${role}`).toBe("palette");
        const index = resolved.kind === "palette" ? resolved.index : Number.NaN;
        expect(index, `${spec.name}.${role}`).toBeLessThanOrEqual(15);
      }
    }
  });

  it("gives every palette index a colour, and refuses one outside the palette", () => {
    expect(ansiIndexToRgb(0)).toEqual({ r: 0, g: 0, b: 0 });
    expect(ansiIndexToRgb(255)).toEqual({ r: 238, g: 238, b: 238 });
    expect(() => ansiIndexToRgb(256)).toThrow(/not a palette index/u);
  });
});

describe("terminal capability, read only from an environment handed in", () => {
  it("never guesses 24-bit from an unset environment", () => {
    expect(detectDepth({})).toBe("ansi16");
    expect(detectDepth({ TERM: "xterm-256color" })).toBe("palette");
    expect(detectDepth({ COLORTERM: "TrueColor" })).toBe("truecolor");
    expect(detectDepth({ COLORTERM: "24bit" })).toBe("truecolor");
    expect(detectDepth({ TERM: "xterm-direct" })).toBe("truecolor");
    // An SSH session onto a client that claims kitty: TERM alone proves nothing.
    expect(detectDepth({ TERM: "xterm-kitty" })).toBe("ansi16");
  });

  it("reads the background family from COLORFGBG and defaults to dark", () => {
    expect(detectFamily({})).toBe("dark");
    expect(detectFamily({ COLORFGBG: "15;0" })).toBe("dark");
    expect(detectFamily({ COLORFGBG: "0;15" })).toBe("light");
    expect(detectFamily({ COLORFGBG: "0;default;15" })).toBe("light");
  });

  it("picks a theme the terminal can actually render, and falls back downward", () => {
    const available = specs().map((spec) => spec.name);
    expect(selectTheme({ depth: "truecolor", family: "dark", available })).toBe("synthryn");
    expect(selectTheme({ depth: "truecolor", family: "light", available })).toBe("synthryn-light");
    expect(selectTheme({ depth: "palette", family: "dark", available })).toBe("synthryn-256");
    expect(selectTheme({ depth: "ansi16", family: "light", available })).toBe("synthryn-light-16");
    // Nothing installed but the default: selection never names a missing file.
    expect(selectTheme({ depth: "ansi16", family: "dark", available: [] })).toBe(DEFAULT_THEME);
  });
});

describe("canonical theme preference migration", () => {
  it("collapses legacy capability and appearance suffixes into one preference", () => {
    expect(migrateThemePreference("synthryn-light-256")).toEqual({
      preference: { identity: "synthryn", appearance: "light" },
      migrated: true,
    });
    expect(migrateThemePreference("maple-light/maple-256")).toEqual({
      preference: { identity: "maple", appearance: "system" },
      migrated: true,
    });
    expect(migrateThemePreference("synthryn")).toEqual({
      preference: { identity: "synthryn", appearance: "system" },
      migrated: false,
    });
    expect(migrateThemePreference("light/dark")).toEqual({
      preference: { identity: "synthryn", appearance: "system" },
      migrated: true,
    });
  });

  it("rejects malformed, mixed and unknown legacy pins with recovery text", () => {
    for (const value of ["", "synthryn/maple", "synthryn/maple/other", "other-256"]) {
      const migrated = migrateThemePreference(value);
      expect(migrated.preference).toBeUndefined();
      if (migrated.preference !== undefined) throw new Error("malformed preference migrated");
      expect(migrated.reason).toContain("theme");
    }
  });

  it("resolves appearance and capability without exposing depth as identity", () => {
    const available = specs().map((spec) => spec.name);
    expect(
      resolveThemePreference(
        { identity: "synthryn", appearance: "dark" },
        { family: "light", depth: "palette", available },
      ),
    ).toBe("synthryn-256");
    expect(
      resolveThemePreference(
        { identity: "synthryn", appearance: "system" },
        { family: "light", depth: "ansi16", available },
      ),
    ).toBe("synthryn-light-16");
    expect(
      resolveThemePreference(
        { identity: "maple", appearance: "light" },
        { family: "dark", depth: "truecolor", available },
      ),
    ).toBe("maple-light");
  });
});

/** A theme answering every role, as a starting point for breaking exactly one. */
function complete(): Record<string, string> {
  return Object.fromEntries(ROLES.map((role) => [role, "#ffffff"]));
}

describe("a theme that cannot express a role does not load", () => {
  it("names every missing role at once instead of one per restart", () => {
    const colors = complete();
    delete colors["error"];
    delete colors["toolDiffRemoved"];
    const broken = (): unknown => parseTheme("broken", { name: "broken", colors });
    expect(broken).toThrow(ThemeError);
    expect(broken).toThrow(/error/u);
    expect(broken).toThrow(/toolDiffRemoved/u);
  });

  it("refuses an unknown role, a dangling variable, a cycle and a bad value", () => {
    expect(() => parseTheme("x", { name: "x", colors: { ...complete(), nope: "#fff" } })).toThrow(
      /not a role/u,
    );
    expect(() =>
      parseTheme("x", { name: "x", colors: { ...complete(), accent: "missingVar" } }),
    ).toThrow(/undefined variable/u);
    expect(() =>
      parseTheme("x", {
        name: "x",
        vars: { a: "b", b: "a" },
        colors: { ...complete(), accent: "a" },
      }),
    ).toThrow(/circular/u);
    expect(() => parseTheme("x", { name: "x", colors: { ...complete(), accent: 999 } })).toThrow(
      /palette index 0-255/u,
    );
    expect(() => parseTheme("x", { name: "a/b", colors: complete() })).toThrow(/"\/"/u);
  });

  it("lets thinkingMax alone default, because the host defines that fallback", () => {
    const colors = complete();
    delete colors["thinkingMax"];
    expect(parseTheme("ok", { name: "ok", colors }).colors.thinkingMax.kind).toBe("rgb");
  });
});

describe("colour literals stay out of components", () => {
  it("finds a hex, a colour function and an SGR colour escape", () => {
    expect(scanSource("a.ts", 'const c = "#ff0000";')[0]?.text).toBe("#ff0000");
    expect(scanSource("a.ts", "const c = rgb(1,2,3);")[0]?.text).toContain("rgb(");
    expect(scanSource("a.ts", 'const c = "\\x1b[31m";')).toHaveLength(1);
    // A reset is not a colour: a component turning bold on has chosen no palette.
    expect(scanSource("a.ts", 'const c = "\\x1b[0m" + "\\x1b[39m";')).toHaveLength(0);
  });

  it("no shipped component names a colour anywhere in the repository", () => {
    const findings = colorLiteralFindings(ROOT);
    const report = findings.map((f) => `${f.file}:${f.line} ${f.text} - ${f.reason}`).join("\n");
    expect(report).toBe("");
  });
});

describe("seeding and the on-disk collection", () => {
  it("seeds write-if-absent, is idempotent, and never clobbers a hand edit", () => {
    const dir = tempThemesDir();
    const first = seedThemes(dir);
    expect(first.written).toEqual(specs().map((spec) => spec.name));
    expect(first.failed).toEqual([]);

    const edited = join(dir, `${DEFAULT_THEME}.json`);
    writeFileSync(edited, '{"name":"synthryn","colors":{}}');
    const second = seedThemes(dir);
    expect(second.written).toEqual([]);
    expect(readFileSync(edited, "utf8")).toBe('{"name":"synthryn","colors":{}}');
  });

  it("seeds gallery metadata beside themes and mirrors it beside host themes", () => {
    const source = tempThemesDir();
    const mirror = tempThemesDir();
    seedThemes(source);
    expect(readFileSync(join(source, "..", "gallery.json"), "utf8")).toContain("sypi-axis");
    mirrorThemes(mirror, source);
    expect(readFileSync(join(mirror, "..", "gallery.json"), "utf8")).toContain("sypi-axis");
  });

  it("mirrors into the host directory and overwrites a direct edit to the mirror", () => {
    const source = tempThemesDir();
    const mirror = tempThemesDir();
    seedThemes(source);
    mirrorThemes(mirror, source);
    const mirrored = join(mirror, "slate.json");
    expect(existsSync(mirrored)).toBe(true);
    writeFileSync(mirrored, "not a theme");
    mirrorThemes(mirror, source);
    expect(readFileSync(mirrored, "utf8")).toBe(readFileSync(join(source, "slate.json"), "utf8"));
  });

  it("names a broken theme with its reason rather than skipping it", () => {
    const dir = tempThemesDir();
    seedThemes(dir);
    writeFileSync(join(dir, "wrecked.json"), '{"name":"wrecked","colors":{"accent":"#fff"}}');
    const { loaded, broken } = loadCollection(dir);
    expect(loaded.map((doc) => doc.name)).toContain(DEFAULT_THEME);
    expect(broken).toHaveLength(1);
    expect(broken[0]?.name).toBe("wrecked");
    expect(broken[0]?.reason).toContain("unanswered");
  });
});

describe("extension wiring", () => {
  it("lists each built-in identity once and preserves user themes as separate choices", () => {
    const names = themePickerNames([
      "synthryn",
      "synthryn-light",
      "synthryn-256",
      "synthryn-light-16",
      "maple",
      "maple-256",
      "user-dawn",
    ]);
    expect(names).toEqual(["maple", "synthryn", "user-dawn"]);
  });

  it("installs the library and applies a theme the terminal can render", async () => {
    const harness = createHarness();
    await harness.load(theme);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });

    expect(existsSync(join(harness.home, "themes", "synthryn.json"))).toBe(true);
    expect(existsSync(join(harness.home, "themes", "synthryn.json"))).toBe(true);
    expect(harness.themesSet).toHaveLength(1);
    expect(harness.themesSet[0]).toMatch(/^synthryn/u);
    expect(harness.notifications).toEqual([]);
  });

  it("ignores legacy profile theme pins because appearance is global", async () => {
    const harness = createHarness();
    writeProfile({ name: "personal", theme: "slate" });
    await harness.load(theme);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });

    expect(harness.themesSet).not.toContain("slate");
  });

  it("warns instead of falling back when the chosen theme will not load", async () => {
    const harness = createHarness();
    harness.setThemeSuccess = false;
    await harness.load(theme);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    expect(harness.notifications).toHaveLength(1);
    expect(harness.notifications[0]?.level).toBe("warning");
    expect(harness.notifications[0]?.message).toContain("/theme");
  });

  it("/theme <name> applies directly and says so", async () => {
    const harness = createHarness();
    await harness.load(theme);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    harness.notifications.length = 0;
    harness.themesSet.length = 0;
    await harness.commands.get("theme")?.handler("slate", harness.ctx);
    expect(harness.themesSet).toEqual(["slate"]);
    expect(harness.notifications[0]?.message).toBe("theme: applied slate");
    expect(harness.notifications[0]?.level).toBe("info");
  });

  it("bare /theme opens a centered board that previews live and restores on cancel", async () => {
    initTheme(); // the select list reads the host theme while it paints
    const harness = createHarness();
    await harness.load(theme);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    const started = harness.themeName;

    const captured: Array<{ factory: unknown; options: unknown }> = [];
    const board = {
      ...(harness.ctx as unknown as Record<string, unknown>),
      ui: {
        ...(harness.ctx.ui as unknown as Record<string, unknown>),
        custom: (factory: unknown, options: unknown): Promise<undefined> => {
          captured.push({ factory, options });
          return Promise.resolve(undefined);
        },
      },
    } as unknown as ExtensionContext;

    await harness.commands.get("theme")?.handler("", board);
    const options = captured[0]?.options as {
      overlay: boolean;
      overlayOptions?: { anchor?: string };
    };
    expect(options.overlay).toBe(true);
    expect(options.overlayOptions?.anchor).toBe("center");

    const factory = captured[0]?.factory as (
      tui: unknown,
      themeArg: unknown,
      keys: unknown,
      done: (value: unknown) => void,
    ) => { render: (width: number) => string[]; handleInput?: (data: string) => void };
    const mounted = factory(undefined, harness.ctx.ui.theme, undefined, () => {});
    const rendered = mounted.render(60).join("\n");
    expect(rendered).toContain("synthryn");
    expect(rendered).toContain("q/esc close");
    // Dismissing restored the theme the board opened on: cancel has no effect.
    expect(harness.themeName).toBe(started);
  });

  it("stays legible at twenty columns", async () => {
    initTheme();
    const harness = createHarness();
    await harness.load(theme);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    const captured: Array<{ factory: unknown }> = [];
    const board = {
      ...(harness.ctx as unknown as Record<string, unknown>),
      ui: {
        ...(harness.ctx.ui as unknown as Record<string, unknown>),
        custom: (factory: unknown): Promise<undefined> => {
          captured.push({ factory });
          return Promise.resolve(undefined);
        },
      },
    } as unknown as ExtensionContext;
    await harness.commands.get("theme")?.handler("", board);
    const factory = captured[0]?.factory as (
      tui: unknown,
      themeArg: unknown,
      keys: unknown,
      done: (value: unknown) => void,
    ) => { render: (width: number) => string[] };
    const lines = factory(undefined, harness.ctx.ui.theme, undefined, () => {}).render(20);
    for (const line of lines) {
      expect(line.replace(ANY_SGR, "").length).toBeLessThanOrEqual(20);
    }
  });
});
