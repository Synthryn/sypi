import { partingStderr } from "./terminal-write.ts";

/**
 * Client-side notices that have no screen of their own. While the TUI owns the terminal a write to
 * stderr lands in the middle of the page, so notices are held and printed once the terminal is back.
 */
export function createDiagnostics(write: (text: string) => unknown) {
  const held: string[] = [];
  let holding = false;
  const flush = (): void => {
    for (const text of held.splice(0)) write(text);
  };
  return {
    report(text: string): void {
      if (holding) held.push(`sypi: ${text}\n`);
      else write(`sypi: ${text}\n`);
    },
    hold(): void {
      holding = true;
    },
    release(): void {
      holding = false;
      flush();
    },
  };
}

export const diagnostics = createDiagnostics(partingStderr);
