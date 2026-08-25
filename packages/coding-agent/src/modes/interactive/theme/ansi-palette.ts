/**
 * The ANSI colour model, which a terminal fixes and a theme does not choose.
 *
 * Indices 0-15 name what a terminal already agreed to; the cube and the
 * greyscale ramp are arithmetic on an index. None of it is a styling decision,
 * so it belongs to the theme layer rather than to any component that has to
 * render an escape sequence or turn one back into CSS.
 */

/**
 * Indices 0-15 as the values terminals converge on. A terminal is free to
 * remap these, so they are the value to assume when the real one is out of
 * reach - rendering to a file, say, where no terminal will answer.
 */
const ANSI_BASIC_COLORS: readonly string[] = [
  "#000000",
  "#800000",
  "#008000",
  "#808000",
  "#000080",
  "#800080",
  "#008080",
  "#c0c0c0",
  "#808080",
  "#ff0000",
  "#00ff00",
  "#ffff00",
  "#0000ff",
  "#ff00ff",
  "#00ffff",
  "#ffffff",
];

function cubeChannelHex(n: number): string {
  return (n === 0 ? 0 : 55 + n * 40).toString(16).padStart(2, "0");
}

/**
 * Convert an ANSI 256-color index to a hex color.
 * Indices 0-15: basic colors (approximate common terminal values)
 * Indices 16-231: 6x6x6 color cube
 * Indices 232-255: grayscale ramp
 */
export function ansi256ToHex(index: number): string {
  if (index < 16) {
    const color = ANSI_BASIC_COLORS[index];
    if (color !== undefined) return color;
    throw new Error(`Invalid ANSI color index: ${index}`);
  }

  // Color cube (16-231): 6x6x6 = 216 colors
  if (index < 232) {
    const cubeIndex = index - 16;
    const r = Math.floor(cubeIndex / 36);
    const g = Math.floor((cubeIndex % 36) / 6);
    const b = cubeIndex % 6;
    return `#${cubeChannelHex(r)}${cubeChannelHex(g)}${cubeChannelHex(b)}`;
  }

  // Grayscale (232-255): 24 shades
  const gray = 8 + (index - 232) * 10;
  const grayHex = gray.toString(16).padStart(2, "0");
  return `#${grayHex}${grayHex}${grayHex}`;
}

/** A 24-bit channel triple as a foreground SGR sequence. */
export function truecolorFg(r: number, g: number, b: number): string {
  return `\x1b[38;2;${r};${g};${b}m`;
}

/** A 24-bit channel triple as a background SGR sequence. */
export function truecolorBg(r: number, g: number, b: number): string {
  return `\x1b[48;2;${r};${g};${b}m`;
}

/** A 24-bit channel triple as CSS, for a colour that arrived as SGR parameters. */
export function rgbToCss(r: number, g: number, b: number): string {
  return `rgb(${r},${g},${b})`;
}

/** The same triple with the spacing HTML export writes for derived colours. */
export function spacedRgbToCss(r: number, g: number, b: number): string {
  return `rgb(${r}, ${g}, ${b})`;
}
