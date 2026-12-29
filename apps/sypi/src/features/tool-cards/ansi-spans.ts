import { terminalText } from "./terminal-text.ts";

/** A run of printed text and the theme classes its colour codes ask for (`""` for plain). */
export interface AnsiPiece {
  readonly text: string;
  readonly className: string;
}

// Normal then bright colours 0-7 as theme tones; bright black reads as the quiet tone.
const COLOURS = [
  "text-subtle",
  "text-danger",
  "text-success",
  "text-warning",
  "text-primary",
  "text-primary",
  "text-primary",
  "text-ink",
] as const;

// Every control sequence (CSI, OSC, short escapes, a lone escape); only SGR (`m`) is drawn, the rest is dropped.
const ESCAPES =
  // oxlint-disable-next-line no-control-regex -- matching terminal escape bytes is the purpose
  /\u001b(?:\[([0-9;:?]*)([\u0040-\u007e])|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[ -/]+[0-~]|[@-Z\\-_])?/gu;

interface Look {
  colour: string;
  bold: boolean;
  dim: boolean;
  underline: boolean;
}

function apply(look: Look, params: string): void {
  const codes = params === "" ? [0] : params.split(/[;:]/u).map((part) => Number(part) || 0);
  for (let at = 0; at < codes.length; at++) {
    const code = codes[at] ?? 0;
    if (code === 0) Object.assign(look, { colour: "", bold: false, dim: false, underline: false });
    else if (code === 1) look.bold = true;
    else if (code === 2) look.dim = true;
    else if (code === 4) look.underline = true;
    else if (code === 22) Object.assign(look, { bold: false, dim: false });
    else if (code === 24) look.underline = false;
    else if (code >= 30 && code <= 37) look.colour = COLOURS[code - 30] ?? "";
    else if (code >= 90 && code <= 97) look.colour = COLOURS[code - 90] ?? "";
    else if (code === 39) look.colour = "";
    // Extended colours carry their own operands; skip them rather than misread them as codes.
    else if (code === 38 || code === 48)
      at += codes[at + 1] === 5 ? 2 : codes[at + 1] === 2 ? 4 : 0;
  }
}

const classOf = (look: Look): string =>
  [
    look.colour,
    look.bold ? "font-bold" : "",
    look.dim ? "opacity-70" : "",
    look.underline ? "underline" : "",
  ]
    .filter((name) => name !== "")
    .join(" ");

/**
 * `text` split at its colour codes into styled pieces. With `colours` off every code is still
 * removed so no raw escape reaches the screen, but nothing is styled.
 */
export function ansiSpans(text: string, colours: boolean): AnsiPiece[] {
  if (!text.includes("\u001b")) return [{ text, className: "" }];
  const pieces: AnsiPiece[] = [];
  const look: Look = { colour: "", bold: false, dim: false, underline: false };
  let from = 0;
  const push = (to: number): void => {
    if (to > from)
      pieces.push({ text: text.slice(from, to), className: colours ? classOf(look) : "" });
  };
  for (const found of text.matchAll(ESCAPES)) {
    push(found.index);
    from = found.index + found[0].length;
    if (colours && found[2] === "m") apply(look, found[1] ?? "");
  }
  push(text.length);
  return pieces;
}

/**
 * Stored command output as a terminal would show it, masked by `mask`. A colour code inside a secret
 * hides it from the patterns, so the text is also masked without its codes; when that finds more, the
 * plain masked text is drawn.
 */
export function maskedTerminalText(stored: string, mask: (text: string) => string): string {
  const drawn = terminalText(stored);
  const masked = mask(drawn);
  if (!drawn.includes("\u001b")) return masked;
  const plain = mask(withoutCodes(drawn));
  return withoutCodes(masked) === plain ? masked : plain;
}

const withoutCodes = (text: string): string =>
  ansiSpans(text, false)
    .map((piece) => piece.text)
    .join("");
