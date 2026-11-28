import { Files, type FileCoverage } from "../model.ts";

const BLOCK = /^(.+):(\d+)\.\d+,(\d+)\.\d+ \d+ (\d+)$/u;

/**
 * A Go cover profile: `file:startLine.col,endLine.col statements count`. A line a covered block and an
 * uncovered block both touch counts as covered (a block boundary can share a line).
 */
export function parseGo(text: string, resolve: (name: string) => string): FileCoverage[] {
  const files = new Files(resolve);
  for (const raw of text.split("\n")) {
    const m = BLOCK.exec(raw.trim());
    if (!m) continue;
    const [, name = "", from = "0", to = "0", count = "0"] = m;
    const acc = files.at(name);
    const last = Math.min(Number(to), Number(from) + 5000);
    for (let line = Number(from); line <= last; line++) acc.peak(line, Number(count));
  }
  return files.done();
}
