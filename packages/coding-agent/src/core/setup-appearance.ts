import { join } from "node:path";
import { readAtomicStateObject, updateAtomicStateObject, type JsonObject } from "./atomic-state.ts";
import { type AppearanceMode, isAppearanceMode } from "./appearance.ts";

import type { SetupLifecycle, SetupProgress } from "./setup-lifecycle.ts";

export const GLYPH_RENDERING_MODES = ["auto", "portable", "unicode", "enhanced"] as const;
export type GlyphRenderingMode = (typeof GLYPH_RENDERING_MODES)[number];
export type SetupAppearanceColorDepth = "truecolor" | "256color" | "16color" | "none";
export type SetupAppearanceMotion = "full" | "reduced" | "none";
export type SetupAppearanceAction = "preview" | "apply" | "reset" | "cancel" | "help";
export type SetupAppearanceInput =
  | { readonly kind: "keyboard"; readonly key: "enter" | "r" | "escape" | "?" | "left" | "right" }
  | { readonly kind: "pointer"; readonly target: SetupAppearanceAction };

export const SETUP_APPEARANCE_PRESENTATION_MATRIX = {
  widths: [20, 80, 160] as const,
  motion: ["full", "reduced", "none"] as const,
  colorDepth: ["truecolor", "256color", "16color", "none"] as const,
};

export interface SetupAppearancePreference {
  readonly identity: string;
  readonly appearance: AppearanceMode;
  readonly glyphRendering: GlyphRenderingMode;
}

export interface SetupGlyphCapabilities {
  readonly terminal: "known" | "unknown";
  readonly unicode: boolean;
  readonly enhanced: boolean;
}

export interface SetupGlyphPreview {
  readonly mode: GlyphRenderingMode;
  readonly resolved: Exclude<GlyphRenderingMode, "auto">;
  readonly lines: readonly string[];
  readonly verification: string;
}

export interface SetupAppearancePresentation {
  readonly width: number;
  readonly motion: SetupAppearanceMotion;
  readonly colorDepth: SetupAppearanceColorDepth;
}

interface StoredAppearance {
  readonly version: 1;
  readonly identity?: string;
  readonly appearance?: AppearanceMode;
  readonly glyphRendering?: GlyphRenderingMode;
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isGlyphRenderingMode(value: unknown): value is GlyphRenderingMode {
  return typeof value === "string" && (GLYPH_RENDERING_MODES as readonly string[]).includes(value);
}

function decodeAppearance(value: unknown): AppearanceMode | undefined {
  if (value === undefined) return undefined;
  if (value === "dark" || value === "system" || value === "light") return "dark";
  return undefined;
}

function decodeStored(value: JsonObject): StoredAppearance {
  if (value["version"] !== 1) throw new Error("setup appearance state has an unsupported version");
  if (value["identity"] !== undefined && !nonBlank(value["identity"]))
    throw new Error("setup appearance state has an invalid identity");
  const appearance = decodeAppearance(value["appearance"]);
  if (value["appearance"] !== undefined && appearance === undefined)
    throw new Error("setup appearance state has an invalid appearance policy");
  if (value["glyphRendering"] !== undefined && !isGlyphRenderingMode(value["glyphRendering"])) {
    throw new Error("setup appearance state has an invalid glyph preference");
  }
  return {
    version: 1,
    ...(value["identity"] === undefined ? {} : { identity: value["identity"] }),
    ...(appearance === undefined ? {} : { appearance }),
    ...(value["glyphRendering"] === undefined ? {} : { glyphRendering: value["glyphRendering"] }),
  };
}

function legacyGlyph(value: JsonObject): GlyphRenderingMode | undefined {
  if (value["version"] !== 0) return undefined;
  const presentation = value["presentation"];
  if (typeof presentation !== "object" || presentation === null || Array.isArray(presentation))
    return undefined;
  const glyphs = (presentation as JsonObject)["glyphs"];
  return glyphs === "portable" || glyphs === "unicode" || glyphs === "enhanced"
    ? glyphs
    : undefined;
}

function resolveStored(
  stored: StoredAppearance | undefined,
  fallbackIdentity: string,
): SetupAppearancePreference {
  return {
    identity: stored?.identity ?? fallbackIdentity,
    appearance: stored?.appearance ?? "dark",
    glyphRendering: stored?.glyphRendering ?? "auto",
  };
}

function encodeStored(preference: SetupAppearancePreference): JsonObject {
  return {
    version: 1,
    identity: preference.identity,
    appearance: preference.appearance,
    ...(preference.glyphRendering === "auto" ? {} : { glyphRendering: preference.glyphRendering }),
  };
}

/** Global SyPi appearance state. It has no terminal-emulator or project-state side effect. */
export class SetupAppearanceStore {
  readonly path: string;
  private readonly fallbackIdentity: string;

  constructor(agentDir: string, fallbackIdentity: string) {
    if (!nonBlank(fallbackIdentity)) throw new Error("setup appearance needs a theme identity");
    this.path = join(agentDir, "appearance.json");
    this.fallbackIdentity = fallbackIdentity;
  }

  read(): SetupAppearancePreference {
    const value = readAtomicStateObject(this.path);
    if (value === undefined) return resolveStored(undefined, this.fallbackIdentity);
    const legacy = legacyGlyph(value);
    if (legacy !== undefined)
      return { ...resolveStored(undefined, this.fallbackIdentity), glyphRendering: legacy };
    return resolveStored(decodeStored(value), this.fallbackIdentity);
  }

  /** Migrate only the exact former presentation shape, once, without touching profile or project files. */
  migrateLegacy(): SetupAppearancePreference {
    const stored = updateAtomicStateObject(this.path, (current) => {
      if (current === undefined)
        return encodeStored(resolveStored(undefined, this.fallbackIdentity));
      const legacy = legacyGlyph(current);
      return legacy === undefined
        ? encodeStored(resolveStored(decodeStored(current), this.fallbackIdentity))
        : encodeStored({
            ...resolveStored(undefined, this.fallbackIdentity),
            glyphRendering: legacy,
          });
    });
    return resolveStored(decodeStored(stored), this.fallbackIdentity);
  }

  write(preference: SetupAppearancePreference): void {
    if (
      !nonBlank(preference.identity) ||
      !isAppearanceMode(preference.appearance) ||
      !isGlyphRenderingMode(preference.glyphRendering)
    ) {
      throw new Error("invalid setup appearance preference");
    }
    updateAtomicStateObject(this.path, () => encodeStored(preference));
  }

  /** Reset removes only SyPi's glyph preference; terminal configuration remains untouched. */
  resetGlyphRendering(): SetupAppearancePreference {
    const stored = updateAtomicStateObject(this.path, (current) => {
      const preference =
        current === undefined
          ? resolveStored(undefined, this.fallbackIdentity)
          : resolveStored(decodeStored(current), this.fallbackIdentity);
      return encodeStored({ ...preference, glyphRendering: "auto" });
    });
    return resolveStored(decodeStored(stored), this.fallbackIdentity);
  }
}

/** Unknown and unsupported terminals stay ASCII-safe even when a nonportable mode was requested. */
export function resolveGlyphRendering(
  mode: GlyphRenderingMode,
  capabilities: SetupGlyphCapabilities,
): Exclude<GlyphRenderingMode, "auto"> {
  if (capabilities.terminal === "unknown") return "portable";
  if (mode === "portable") return "portable";
  if (mode === "unicode") return capabilities.unicode ? "unicode" : "portable";
  if (mode === "enhanced") return capabilities.enhanced ? "enhanced" : "portable";
  return capabilities.enhanced ? "enhanced" : capabilities.unicode ? "unicode" : "portable";
}

export function glyphPreview(
  mode: GlyphRenderingMode,
  capabilities: SetupGlyphCapabilities,
): SetupGlyphPreview {
  const resolved = resolveGlyphRendering(mode, capabilities);
  const glyphs =
    resolved === "portable"
      ? ["success +", "warning !", "error x", "selected *", "frame +---+"]
      : resolved === "unicode"
        ? ["success ✓", "warning !", "error ×", "selected •", "frame ┌───┐"]
        : ["success ✓", "warning ▲", "error ✕", "selected ●", "frame ◆───◆"];
  return {
    mode,
    resolved,
    lines: glyphs,
    verification:
      resolved === "portable"
        ? "portable fallback active; verify in your terminal"
        : "verify glyphs in your terminal",
  };
}

/** Staged setup appearance chooser; apply is the only durable write and never controls a terminal font. */
export class SetupAppearanceController {
  private readonly store: SetupAppearanceStore;
  private readonly lifecycle: SetupLifecycle;
  private readonly capabilities: SetupGlyphCapabilities;
  private opened: SetupAppearancePreference | undefined;
  private staged: SetupAppearancePreference | undefined;

  constructor(
    store: SetupAppearanceStore,
    lifecycle: SetupLifecycle,
    capabilities: SetupGlyphCapabilities,
  ) {
    this.store = store;
    this.lifecycle = lifecycle;
    this.capabilities = capabilities;
  }

  open(): SetupAppearancePreference {
    this.opened ??= this.store.read();
    this.staged ??= this.opened;
    return this.staged;
  }

  preview(next: SetupAppearancePreference): SetupGlyphPreview {
    this.validate(next);
    this.open();
    this.staged = next;
    return glyphPreview(next.glyphRendering, this.capabilities);
  }

  cancel(): SetupAppearancePreference {
    const opened = this.opened ?? this.store.read();
    this.staged = opened;
    return opened;
  }

  resetGlyphRendering(): SetupAppearancePreference {
    const current = this.open();
    this.staged = { ...current, glyphRendering: "auto" };
    return this.staged;
  }

  apply(): SetupProgress {
    const preference = this.open();
    this.store.write(preference);
    let progress = this.lifecycle.resume();
    if (!progress.completed.includes("appearance"))
      progress = this.lifecycle.complete("appearance");
    return progress;
  }

  private validate(preference: SetupAppearancePreference): void {
    if (
      !nonBlank(preference.identity) ||
      !isAppearanceMode(preference.appearance) ||
      !isGlyphRenderingMode(preference.glyphRendering)
    ) {
      throw new Error("invalid setup appearance preference");
    }
  }
}

export function renderSetupAppearance(
  preference: SetupAppearancePreference,
  capabilities: SetupGlyphCapabilities,
  presentation: SetupAppearancePresentation,
): readonly string[] {
  const preview = glyphPreview(preference.glyphRendering, capabilities);
  if (presentation.width < 40) {
    return [
      "appearance",
      `${preference.appearance} ${preview.resolved}`,
      preview.lines[0] ?? "glyph preview unavailable",
      "enter/click apply  esc cancel",
    ];
  }
  return [
    "appearance",
    `theme ${preference.identity}  ${preference.appearance}`,
    `glyphs ${preference.glyphRendering} -> ${preview.resolved}`,
    ...preview.lines,
    preview.verification,
    "enter/click apply  r reset glyphs  esc cancel  ? help",
  ];
}

/** Pointer controls and focused-key controls resolve to the same scene action. */
export function setupAppearanceActionForInput(input: SetupAppearanceInput): SetupAppearanceAction {
  if (input.kind === "pointer") return input.target;
  switch (input.key) {
    case "enter":
      return "apply";
    case "r":
      return "reset";
    case "escape":
      return "cancel";
    case "?":
      return "help";
    case "left":
    case "right":
      return "preview";
  }
}
