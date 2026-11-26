import { Reader, type V } from "./pdf-syntax.ts";

export interface FontInfo {
  readonly map: Map<number, string> | undefined;
  readonly wide: boolean;
}
export type Fonts = Record<string, FontInfo>;
type Form = (name: string) => { content: string; fonts: Fonts } | undefined;

const isOp = (v: V | undefined): v is { t: "o"; v: string } =>
  typeof v === "object" && v !== null && !Array.isArray(v) && v.t === "o";
const isStr = (v: V | undefined): v is { t: "s"; v: string } =>
  typeof v === "object" && v !== null && !Array.isArray(v) && v.t === "s";

function show(text: string, font: FontInfo | undefined): string {
  let out = "";
  if (font?.wide) {
    for (let k = 0; k + 1 < text.length; k += 2) {
      const code = text.charCodeAt(k) * 256 + text.charCodeAt(k + 1);
      out += font.map?.get(code) ?? "";
    }
    return out;
  }
  for (const ch of text) out += font?.map?.get(ch.charCodeAt(0)) ?? ch;
  return out;
}

/** Plain text of one content stream: lines follow vertical movement, TJ gaps and same-line jumps become spaces. */
export function extractText(content: string, fonts: Fonts, form: Form, depth = 0): string {
  const reader = new Reader(content, 0, true);
  let out = "";
  let font: FontInfo | undefined;
  let leading = 0;
  let x = 0;
  let lineX = 0;
  let lineY = 0;
  let shownY: number | undefined;
  let operands: V[] = [];
  const emit = (text: string) => {
    if (text === "") return;
    if (shownY !== undefined && Math.abs(lineY - shownY) > 0.5 && out !== "" && !out.endsWith("\n"))
      out += "\n";
    else if (shownY !== undefined && lineX > x && out !== "" && !/\s$/u.test(out)) out += " ";
    out += text;
    shownY = lineY;
    x = lineX;
  };
  const num = (k: number) => (typeof operands[k] === "number" ? (operands[k] as number) : 0);
  let guard = 0;
  while (!reader.atEnd() && guard++ < 2_000_000) {
    let token: V | undefined;
    try {
      token = reader.value();
    } catch {
      break;
    }
    if (token === undefined) {
      reader.i++;
      continue;
    }
    if (!isOp(token)) {
      operands.push(token);
      if (operands.length > 64) operands.shift();
      continue;
    }
    switch (token.v) {
      case "BT":
        lineX = lineY = x = 0;
        break;
      case "ET":
        if (out !== "" && !out.endsWith("\n")) out += "\n";
        shownY = undefined;
        break;
      case "Tf": {
        const name = operands[0];
        font =
          typeof name === "object" && name !== null && !Array.isArray(name) && name.t === "n"
            ? fonts[name.v]
            : undefined;
        break;
      }
      case "TL":
        leading = num(0);
        break;
      case "Td":
        lineX += num(0);
        lineY += num(1);
        break;
      case "TD":
        leading = -num(1);
        lineX += num(0);
        lineY += num(1);
        break;
      case "Tm":
        lineX = num(4);
        lineY = num(5);
        break;
      case "T*":
        lineY -= leading;
        break;
      case "Tj":
        if (isStr(operands[0])) emit(show(operands[0].v, font));
        break;
      case "'":
      case '"': {
        lineY -= leading;
        const text = operands.at(-1);
        if (isStr(text)) emit(show(text.v, font));
        break;
      }
      case "TJ": {
        const parts = operands[0];
        if (Array.isArray(parts)) {
          let line = "";
          for (const part of parts) {
            if (isStr(part)) line += show(part.v, font);
            else if (typeof part === "number" && part < -200 && line !== "" && !line.endsWith(" "))
              line += " ";
          }
          emit(line);
        }
        break;
      }
      case "Do": {
        const name = operands[0];
        const inner =
          depth < 4 &&
          typeof name === "object" &&
          name !== null &&
          !Array.isArray(name) &&
          name.t === "n"
            ? form(name.v)
            : undefined;
        if (inner) {
          const text = extractText(inner.content, inner.fonts, form, depth + 1);
          if (text !== "") out += `${out === "" || out.endsWith("\n") ? "" : "\n"}${text}`;
        }
        break;
      }
      case "BI": {
        const end = content.indexOf("EI", reader.i);
        reader.i = end < 0 ? content.length : end + 2;
        break;
      }
      default:
    }
    operands = [];
  }
  return out
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}
