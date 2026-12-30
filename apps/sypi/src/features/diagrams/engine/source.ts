export class SyntaxProblem extends Error {
  readonly line: number;

  constructor(message: string, line: number) {
    super(`line ${line}: ${message}`);
    this.line = line;
  }
}

export const sourceLines = (source: string): [number, string][] =>
  source
    .split(/\r?\n/u)
    .map((text, i): [number, string] => [i + 1, text.replace(/(^|\s)%%.*$/u, "").trim()])
    .filter(([, text]) => text !== "");

const ENTITIES: Readonly<Record<string, string>> = {
  "&quot;": '"',
  "#quot;": '"',
  "&amp;": "&",
  "#amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " ",
};

/** Label text as drawn: line breaks, entities and simple formatting resolved, long lines wrapped. */
export function cleanText(raw: string, wrap = 28): string {
  // Composed, so a letter and its combining mark count as one when the lines are wrapped.
  let text = raw.trim().normalize("NFC");
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) text = text.slice(1, -1);
  if (text.startsWith("`") && text.endsWith("`") && text.length >= 2) text = text.slice(1, -1);
  text = text
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/\\n/gu, "\n")
    .replace(/<\/?[a-z][^>]*>/giu, "")
    .replace(/\*\*|__/gu, "")
    .replace(
      /&quot;|#quot;|&amp;|#amp;|&lt;|&gt;|&nbsp;/gu,
      (entity) => ENTITIES[entity] ?? entity,
    );
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    let current = "";
    for (const word of line.trim().split(/\s+/u)) {
      if (current !== "" && current.length + 1 + word.length > wrap) {
        lines.push(current);
        current = word;
      } else current = current === "" ? word : `${current} ${word}`;
    }
    lines.push(current);
  }
  return lines.join("\n");
}

export interface Style {
  fill?: string;
  stroke?: string;
  color?: string;
  strokeWidth?: number;
  dashed?: boolean;
}

/** `fill:#f9f,stroke:#333,stroke-width:2px,color:#fff,stroke-dasharray: 5 5` as a style. */
export function parseStyle(text: string): Style {
  const style: Style = {};
  for (const part of text.split(",")) {
    const [key, ...rest] = part.split(":");
    const value = rest.join(":").trim();
    const color = /^#[0-9a-fA-F]{3,8}$/u.test(value) ? expandHex(value) : undefined;
    if (key?.trim() === "fill" && color) style.fill = color;
    else if (key?.trim() === "stroke" && color) style.stroke = color;
    else if (key?.trim() === "color" && color) style.color = color;
    else if (key?.trim() === "stroke-width" && Number.parseFloat(value) > 0)
      style.strokeWidth = Number.parseFloat(value);
    else if (key?.trim() === "stroke-dasharray") style.dashed = true;
  }
  return style;
}

function expandHex(value: string): string | undefined {
  if (value.length === 4)
    return `#${[1, 2, 3].map((i) => (value[i] ?? "0").repeat(2)).join("")}`.toLowerCase();
  return value.length === 7 || value.length === 9 ? value.toLowerCase() : undefined;
}
