/**
 * sypi-theme/audit — the checks a shipped theme has to survive.
 *
 * Three claims get measured rather than asserted: text stays readable over
 * every background the theme promises, the pairs a reader must tell apart stay
 * apart under each dichromacy, and the palette still works once the terminal
 * quantizes it. A theme that fails here does not ship; the suite runs this over
 * the whole library, so "the colours look bad on my terminal" is a test
 * failure and not a bug report.
 */
import {
  ansiIndexToRgb,
  COLOR_VISIONS,
  contrastRatio,
  deltaE,
  quantizeTo256,
  type Rgb,
  simulate,
} from "./color.ts";
import {
  CONTRAST_FLOOR,
  CRITICAL_PAIRS,
  type ForegroundRole,
  type Role,
  roleClass,
  roleGround,
  ROLES,
} from "./roles.ts";
import { type Resolved, roleRgb, type ThemeDocument } from "./theme-file.ts";

/** How a theme states its colours, which decides what can be measured. */
export type ThemeDepth = "truecolor" | "palette" | "ansi16";

export type ThemeFamily = "dark" | "light";

/** Facts the gallery can show without reinterpreting a theme's colour values. */
export interface ThemeAccessibility {
  readonly contrast: string;
  readonly colorVision: string;
  readonly nonColorCues: readonly string[];
}

/** A shipped theme's declaration: what it is for, and what it promises. */
export interface ThemeSpec {
  readonly name: string;
  readonly file: string;
  readonly family: ThemeFamily;
  readonly depth: ThemeDepth;
  /** The darkest and lightest terminal background this theme claims to work on. */
  readonly backgrounds: readonly [string, string];
  readonly summary: string;
  /** Display name for catalog surfaces; absent only for pre-catalog themes. */
  readonly label?: string;
  /** Measured accessibility claims presented beside the palette. */
  readonly accessibility?: ThemeAccessibility;
  /** Categories this theme is knowingly allowed to fail; `waiver` says why. */
  readonly waives?: readonly FindingCategory[];
  readonly waiver?: string;
}

/**
 * What kind of promise a finding breaks. A theme may waive a category in the
 * library manifest with a stated reason, which records the weakness instead of
 * hiding it - see `library.json`.
 */
export type FindingCategory = "identity" | "depth" | "contrast" | "separation";

export interface Finding {
  readonly theme: string;
  readonly category: FindingCategory;
  readonly subject: string;
  readonly detail: string;
}

/**
 * Smallest CIE76 distance a pair may show under normal vision and each
 * dichromacy. Below this the two read as one colour to someone, which is the
 * whole failure this domain exists to prevent.
 */
export const MIN_PAIR_DISTANCE = 22;

/**
 * Smallest contrast ratio between the members of a pair, so the distinction
 * survives total colour loss and a monochrome terminal.
 */
export const MIN_PAIR_CONTRAST = 1.3;

/** A theme surface may tint the ground, never glare against it. */
const MAX_SURFACE_CONTRAST = 3.5;

function finding(
  theme: string,
  category: FindingCategory,
  subject: string,
  detail: string,
): Finding {
  return { theme, category, subject, detail };
}

function expressed(
  theme: string,
  role: Role,
  resolved: Resolved,
  into: Finding[],
): Rgb | undefined {
  if (resolved.kind === "terminal") {
    into.push(
      finding(
        theme,
        "contrast",
        role,
        "defers to the terminal default, so the role carries no meaning",
      ),
    );
    return undefined;
  }
  return resolved.rgb;
}

function checkDepth(doc: ThemeDocument, spec: ThemeSpec, into: Finding[]): void {
  for (const role of ROLES) {
    const resolved = doc.colors[role];
    if (resolved.kind === "terminal") continue;
    if (spec.depth === "truecolor" && resolved.kind !== "rgb") {
      into.push(finding(spec.name, "depth", role, "is a palette index in a 24-bit theme"));
    }
    if (spec.depth !== "truecolor" && resolved.kind !== "palette") {
      into.push(finding(spec.name, "depth", role, `is a 24-bit value in a ${spec.depth} theme`));
    }
    if (spec.depth === "ansi16" && resolved.kind === "palette" && resolved.index > 15) {
      into.push(
        finding(
          spec.name,
          "depth",
          role,
          `uses palette index ${resolved.index}, outside the 16 a basic terminal has`,
        ),
      );
    }
  }
}

function checkContrast(doc: ThemeDocument, spec: ThemeSpec, into: Finding[]): void {
  // A 16-colour theme's palette belongs to the terminal; a ratio computed
  // against the conventional values would be a promise we cannot keep.
  if (spec.depth === "ansi16") return;
  const grounds = spec.backgrounds.map((hex) => ({ hex, rgb: hexGround(hex) }));
  for (const role of ROLES) {
    const kind = roleClass(role);
    const rgb = expressed(spec.name, role, doc.colors[role], into);
    if (rgb === undefined) continue;
    if (kind === "surface") {
      for (const ground of grounds) {
        const ratio = contrastRatio(rgb, ground.rgb);
        if (ratio > MAX_SURFACE_CONTRAST) {
          into.push(
            finding(
              spec.name,
              "contrast",
              role,
              `glares at ${ratio.toFixed(2)}:1 over ${ground.hex} (a surface tints, it does not shout)`,
            ),
          );
        }
      }
      continue;
    }
    const floor = CONTRAST_FLOOR[kind];
    const own = roleGround(role as ForegroundRole);
    const against =
      own === undefined
        ? grounds
        : [{ hex: own, rgb: roleRgb(doc, own) ?? grounds[0]?.rgb ?? rgb }];
    for (const ground of against) {
      const ratio = contrastRatio(rgb, ground.rgb);
      if (ratio < floor) {
        into.push(
          finding(
            spec.name,
            "contrast",
            role,
            `reads at ${ratio.toFixed(2)}:1 over ${ground.hex}, below the ${floor}:1 a ${kind} role needs`,
          ),
        );
      }
    }
  }
}

function hexGround(hex: string): Rgb {
  const cleaned = hex.replace("#", "");
  return {
    r: Number.parseInt(cleaned.slice(0, 2), 16),
    g: Number.parseInt(cleaned.slice(2, 4), 16),
    b: Number.parseInt(cleaned.slice(4, 6), 16),
  };
}

/** Smallest separation between two colours across normal vision and each dichromacy. */
export function pairDistance(a: Rgb, b: Rgb): number {
  return COLOR_VISIONS.reduce(
    (least, vision) => Math.min(least, deltaE(simulate(a, vision), simulate(b, vision))),
    deltaE(a, b),
  );
}

function checkPairs(doc: ThemeDocument, spec: ThemeSpec, into: Finding[]): void {
  for (const [left, right] of CRITICAL_PAIRS) {
    const a = roleRgb(doc, left);
    const b = roleRgb(doc, right);
    if (a === undefined || b === undefined) continue;
    if (spec.depth === "ansi16") {
      const slotA = doc.colors[left];
      const slotB = doc.colors[right];
      if (slotA.kind === "palette" && slotB.kind === "palette" && slotA.index === slotB.index) {
        into.push(
          finding(
            spec.name,
            "separation",
            `${left}/${right}`,
            `share palette slot ${slotA.index}, so they cannot differ`,
          ),
        );
      }
    }
    const distance = pairDistance(a, b);
    if (distance < MIN_PAIR_DISTANCE) {
      into.push(
        finding(
          spec.name,
          "separation",
          `${left}/${right}`,
          `collapse to ${distance.toFixed(1)} apart for some readers, under the ${MIN_PAIR_DISTANCE} two signals need`,
        ),
      );
    }
    const ratio = contrastRatio(a, b);
    if (ratio < MIN_PAIR_CONTRAST) {
      into.push(
        finding(
          spec.name,
          "separation",
          `${left}/${right}`,
          `differ by ${ratio.toFixed(2)}:1 in brightness, so hue is doing all the work`,
        ),
      );
    }
  }
}

/**
 * The host quantizes a 24-bit theme itself on a 256-colour terminal. Check the
 * pairs survive that, or the theme is honest only on hardware we chose.
 */
function checkQuantizedPairs(doc: ThemeDocument, spec: ThemeSpec, into: Finding[]): void {
  if (spec.depth !== "truecolor") return;
  for (const [left, right] of CRITICAL_PAIRS) {
    const a = roleRgb(doc, left);
    const b = roleRgb(doc, right);
    if (a === undefined || b === undefined) continue;
    const distance = pairDistance(
      ansiIndexToRgb(quantizeTo256(a)),
      ansiIndexToRgb(quantizeTo256(b)),
    );
    if (distance < MIN_PAIR_DISTANCE) {
      into.push(
        finding(
          spec.name,
          "separation",
          `${left}/${right}`,
          `fall to ${distance.toFixed(1)} apart once quantized to 256 colours`,
        ),
      );
    }
  }
}

/** Every way a theme fails its own promises. Empty means it ships. */
export function auditTheme(doc: ThemeDocument, spec: ThemeSpec): Finding[] {
  const findings: Finding[] = [];
  if (doc.name !== spec.name) {
    findings.push(finding(spec.name, "identity", "name", `the file calls itself "${doc.name}"`));
  }
  checkDepth(doc, spec, findings);
  checkContrast(doc, spec, findings);
  checkPairs(doc, spec, findings);
  checkQuantizedPairs(doc, spec, findings);
  return spec.waives === undefined
    ? findings
    : findings.filter((f) => !spec.waives?.includes(f.category));
}

export function describeFindings(findings: readonly Finding[]): string {
  return findings.map((f) => `${f.theme}: ${f.subject} ${f.detail} [${f.category}]`).join("\n");
}
