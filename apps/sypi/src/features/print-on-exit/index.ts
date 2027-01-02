import type { Feature } from "../feature.ts";
import { transcriptText } from "./transcript.ts";
import { writtenStore } from "../../shell/inline-written.ts";
import { partingStdout } from "../../terminal-write.ts";

/** A long session would flood the terminal, so only its last turns are printed. */
const TURNS = 10;

/**
 * With `ui.printOnExit` on, writes the end of the conversation to the terminal's normal screen once the app has
 * closed and given the terminal back (this feature's cleanup runs after the app exits), so it stays
 * in the scrollback. What the inline presentation already wrote there is not repeated. Nothing is written for a private session or when output is not a terminal.
 */
export function printOnExitFeature(
  deps: {
    readonly write?: (text: string) => void;
    readonly interactive?: () => boolean;
  } = {},
): Feature {
  const write = deps.write ?? partingStdout;
  const interactive = deps.interactive ?? (() => process.stdout.isTTY);
  return {
    id: "print-on-exit",
    install:
      ({ client, config }) =>
      () => {
        const { ui, privacy } = config.get();
        if (!ui.printOnExit || privacy.private || !interactive()) return;
        const text = transcriptText(client.get(), TURNS, writtenStore(client).get().seen);
        if (text !== "") write(`\n${text}`);
      },
  };
}
