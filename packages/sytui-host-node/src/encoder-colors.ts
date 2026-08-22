import type { CellStyleRecord } from "@sytui/spec";

const ESC = 0x1b;
const CSI = 0x5b;
const ANSI16_COLOR_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "bright-black",
  "bright-red",
  "bright-green",
  "bright-yellow",
  "bright-blue",
  "bright-magenta",
  "bright-cyan",
  "bright-white",
] as const;
const ANSI16_COLOR_NAME_SET = new Set<string>(ANSI16_COLOR_NAMES);
const ANSI16_COLOR_PALETTE: Readonly<
  Record<
    (typeof ANSI16_COLOR_NAMES)[number],
    Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>
  >
> = Object.freeze({
  black: Object.freeze({ red: 0, green: 0, blue: 0 }),
  red: Object.freeze({ red: 128, green: 0, blue: 0 }),
  green: Object.freeze({ red: 0, green: 128, blue: 0 }),
  yellow: Object.freeze({ red: 128, green: 128, blue: 0 }),
  blue: Object.freeze({ red: 0, green: 0, blue: 128 }),
  magenta: Object.freeze({ red: 128, green: 0, blue: 128 }),
  cyan: Object.freeze({ red: 0, green: 128, blue: 128 }),
  white: Object.freeze({ red: 192, green: 192, blue: 192 }),
  "bright-black": Object.freeze({ red: 128, green: 128, blue: 128 }),
  "bright-red": Object.freeze({ red: 255, green: 0, blue: 0 }),
  "bright-green": Object.freeze({ red: 0, green: 255, blue: 0 }),
  "bright-yellow": Object.freeze({ red: 255, green: 255, blue: 0 }),
  "bright-blue": Object.freeze({ red: 92, green: 92, blue: 255 }),
  "bright-magenta": Object.freeze({ red: 255, green: 0, blue: 255 }),
  "bright-cyan": Object.freeze({ red: 0, green: 255, blue: 255 }),
  "bright-white": Object.freeze({ red: 255, green: 255, blue: 255 }),
});
const XTERM_CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;
const XTERM_GRAYSCALE_START = 8;
const XTERM_GRAYSCALE_STEP = 10;
const TEXT_ENCODER = new TextEncoder();

export type EncoderColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";

type ParsedColor =
  | Readonly<{ readonly kind: "default" }>
  | Readonly<{ readonly kind: "ansi16"; readonly name: (typeof ANSI16_COLOR_NAMES)[number] }>
  | Readonly<{ readonly kind: "ansi256"; readonly index: number }>
  | Readonly<{
      readonly kind: "truecolor";
      readonly red: number;
      readonly green: number;
      readonly blue: number;
    }>;

export function encodeStyleBytes(
  style: CellStyleRecord,
  noColor = false,
  colorDepth: EncoderColorDepth = "ansi16",
): Uint8Array {
  const codes: string[] = ["0"];
  for (const attribute of style.attributes) {
    codes.push(
      attribute === "bold"
        ? "1"
        : attribute === "dim"
          ? "2"
          : attribute === "italic"
            ? "3"
            : attribute === "underline"
              ? "4"
              : "7",
    );
  }
  if (!noColor) {
    codes.push(colorCode(style.foreground, false, colorDepth));
    codes.push(colorCode(style.background, true, colorDepth));
  }
  return csi(`${codes.join(";")}m`);
}

export function isSupportedEncoderColor(value: string): boolean {
  return parseColor(value) !== null;
}

function colorCode(color: string, background: boolean, colorDepth: EncoderColorDepth): string {
  const parsed = parseColor(color);
  if (parsed === null) return background ? "49" : "39";
  const lowered = lowerColor(parsed, colorDepth);
  if (lowered.kind === "default") return background ? "49" : "39";
  if (lowered.kind === "ansi16") return ansi16ColorCode(lowered.name, background);
  if (lowered.kind === "ansi256") return `${background ? "48" : "38"};5;${lowered.index}`;
  return `${background ? "48" : "38"};2;${lowered.red};${lowered.green};${lowered.blue}`;
}

function ansi16ColorCode(color: (typeof ANSI16_COLOR_NAMES)[number], background: boolean): string {
  const index = ANSI16_COLOR_NAMES.indexOf(color);
  return String((background ? 40 : 30) + (index < 8 ? index : 60 + index - 8));
}

function parseColor(value: string): ParsedColor | null {
  if (value === "default") return Object.freeze({ kind: "default" });
  const normalized = value.toLowerCase();
  const ansi16 = ansi16Name(normalized) ?? ansi16Name(colorPayload(normalized, "ansi16"));
  if (ansi16 !== null) return Object.freeze({ kind: "ansi16", name: ansi16 });
  const ansi256 = colorPayload(normalized, "ansi256");
  if (ansi256 !== null && /^\d{1,3}$/u.test(ansi256)) {
    const index = Number(ansi256);
    if (index <= 255) return Object.freeze({ kind: "ansi256", index });
  }
  const truecolor = colorPayload(normalized, "truecolor") ?? colorPayload(normalized, "rgb");
  if (truecolor !== null && /^[0-9a-f]{6}$/u.test(truecolor)) {
    return Object.freeze({
      kind: "truecolor",
      red: Number.parseInt(truecolor.slice(0, 2), 16),
      green: Number.parseInt(truecolor.slice(2, 4), 16),
      blue: Number.parseInt(truecolor.slice(4, 6), 16),
    });
  }
  return null;
}

function ansi16Name(value: string | null): (typeof ANSI16_COLOR_NAMES)[number] | null {
  if (value === null) return null;
  return isAnsi16Name(value) ? value : null;
}

function isAnsi16Name(value: string): value is (typeof ANSI16_COLOR_NAMES)[number] {
  return ANSI16_COLOR_NAME_SET.has(value);
}

function colorPayload(
  value: string,
  kind: "ansi16" | "ansi256" | "truecolor" | "rgb",
): string | null {
  for (const separator of [":", "-"] as const) {
    const prefix = `${kind}${separator}`;
    if (value.startsWith(prefix)) return value.slice(prefix.length);
  }
  return null;
}

function lowerColor(parsed: ParsedColor, colorDepth: EncoderColorDepth): ParsedColor {
  if (colorDepth === "monochrome" || parsed.kind === "default") {
    return Object.freeze({ kind: "default" });
  }
  if (parsed.kind === "ansi16") return parsed;
  if (parsed.kind === "ansi256") {
    return colorDepth === "ansi16"
      ? Object.freeze({ kind: "ansi16", name: nearestAnsi16Name(xtermColor(parsed.index)) })
      : parsed;
  }
  if (colorDepth === "truecolor") return parsed;
  if (colorDepth === "ansi256") {
    return Object.freeze({ kind: "ansi256", index: nearestAnsi256Index(parsed) });
  }
  return Object.freeze({ kind: "ansi16", name: nearestAnsi16Name(parsed) });
}

function nearestAnsi16Name(
  color: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
): (typeof ANSI16_COLOR_NAMES)[number] {
  let closest: (typeof ANSI16_COLOR_NAMES)[number] = ANSI16_COLOR_NAMES[0] ?? "white";
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const name of ANSI16_COLOR_NAMES) {
    const distance = colorDistance(color, ANSI16_COLOR_PALETTE[name]);
    if (distance < closestDistance) {
      closest = name;
      closestDistance = distance;
    }
  }
  return closest;
}

function nearestAnsi256Index(
  color: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
): number {
  let closest = 16;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (let index = 16; index <= 255; index += 1) {
    const distance = colorDistance(color, xtermColor(index));
    if (distance < closestDistance) {
      closest = index;
      closestDistance = distance;
    }
  }
  return closest;
}

function xtermColor(
  index: number,
): Readonly<{ readonly red: number; readonly green: number; readonly blue: number }> {
  if (index < 16) {
    const name = ANSI16_COLOR_NAMES[index];
    if (name !== undefined) return ANSI16_COLOR_PALETTE[name];
  }
  if (index < 232) {
    const cubeIndex = index - 16;
    const red = XTERM_CUBE_LEVELS[Math.floor(cubeIndex / 36)];
    const green = XTERM_CUBE_LEVELS[Math.floor((cubeIndex % 36) / 6)];
    const blue = XTERM_CUBE_LEVELS[cubeIndex % 6];
    if (red !== undefined && green !== undefined && blue !== undefined) {
      return Object.freeze({ red, green, blue });
    }
  }
  const gray =
    XTERM_GRAYSCALE_START + (Math.max(232, Math.min(index, 255)) - 232) * XTERM_GRAYSCALE_STEP;
  return Object.freeze({ red: gray, green: gray, blue: gray });
}

function colorDistance(
  left: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
  right: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
): number {
  const red = left.red - right.red;
  const green = left.green - right.green;
  const blue = left.blue - right.blue;
  return red * red + green * green + blue * blue;
}

function csi(payload: string): Uint8Array {
  return Uint8Array.from([ESC, CSI, ...TEXT_ENCODER.encode(payload)]);
}
