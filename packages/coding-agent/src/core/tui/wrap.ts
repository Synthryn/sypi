import { visibleWidth } from "@synthryn/sypi-tui";
import type { Background, Foreground, StyledText } from "./span.ts";

interface Run {
  readonly foreground: Parameters<Foreground>[0] | undefined;
  readonly background: Parameters<Background>[0] | undefined;
  readonly text: string;
}

function flatten(
  node: StyledText,
  foreground: Run["foreground"],
  background: Run["background"],
  runs: Run[],
): void {
  if (typeof node === "string") {
    if (node !== "") runs.push({ foreground, background, text: node });
    return;
  }
  if ("content" in node) {
    for (const child of node.content) {
      flatten(child, node.foreground ?? foreground, node.background ?? background, runs);
    }
    return;
  }
  for (const child of node) flatten(child, foreground, background, runs);
}

function paint(
  run: Run,
  text: string,
  theme: { readonly fg: Foreground; readonly bg: Background },
): string {
  const foreground = run.foreground === undefined ? text : theme.fg(run.foreground, text);
  return run.background === undefined ? foreground : theme.bg(run.background, foreground);
}

/** Wrap styled text to terminal columns while repainting every split fragment. */
export function wrapStyled(
  text: StyledText,
  width: number,
  theme: { readonly fg: Foreground; readonly bg: Background },
): string[] {
  const columns = Math.max(1, Math.floor(width));
  const runs: Run[] = [];
  flatten(text, undefined, undefined, runs);
  const lines: string[] = [];
  let line = "";
  let lineWidth = 0;
  for (const run of runs) {
    for (const token of run.text.split(/(\s+)/u)) {
      if (token === "") continue;
      if (token.trim() === "") {
        if (lineWidth > 0 && lineWidth < columns) {
          line += " ";
          lineWidth += 1;
        }
        continue;
      }
      let word = token;
      while (word.length > 0) {
        if (lineWidth > 0 && lineWidth + visibleWidth(word) > columns) {
          lines.push(line);
          line = "";
          lineWidth = 0;
        }
        const room = columns - lineWidth;
        const fits = visibleWidth(word) <= room;
        const piece = fits ? word : word.slice(0, Math.max(1, room));
        line += paint(run, piece, theme);
        lineWidth += visibleWidth(piece);
        word = word.slice(piece.length);
        if (word.length > 0) {
          lines.push(line);
          line = "";
          lineWidth = 0;
        }
      }
    }
  }
  if (line !== "" || lines.length === 0) lines.push(line);
  return lines.map((rendered) => rendered.trimEnd());
}
