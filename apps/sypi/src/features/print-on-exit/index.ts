import type { Feature } from "../feature.ts";
import { transcriptText } from "./transcript.ts";
import { writeStdout } from "../../terminal-text.ts";

/**
 * With `ui.printOnExit` on, writes the conversation to the terminal's normal screen once the app has
 * closed and given the terminal back (this feature's cleanup runs after the app exits), so it stays
 * in the scrollback. Nothing is written when output is not a terminal.
 */
export function printOnExitFeature(
  deps: {
    readonly write?: (text: string) => void;
    readonly interactive?: () => boolean;
  } = {},
): Feature {
  const write = deps.write ?? writeStdout;
  const interactive = deps.interactive ?? (() => process.stdout.isTTY);
  return {
    id: "print-on-exit",
    install:
      ({ client, config }) =>
      () => {
        if (!config.get().ui.printOnExit || !interactive()) return;
        const text = transcriptText(client.get());
        if (text !== "") write(`\n${text}`);
      },
  };
}
