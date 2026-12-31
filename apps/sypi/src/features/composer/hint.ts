import { useEnvironment } from "../../theme/context.tsx";
import { useShortcut } from "../../ui/shortcut.ts";

/** `ui.hintText` with the bound send and newline keys filled in. */
export function useHintText(): string {
  const { config } = useEnvironment();
  const { hintText } = config.ui;
  const sendKey = useShortcut("session.send");
  const newlineKey = useShortcut("composer.newline", ["ctrl+j", config.composer.newlineKey]);
  return hintText
    .replaceAll("{send}", sendKey ?? "Enter")
    .replaceAll("{newline}", newlineKey ?? "Shift+Enter");
}

/** The Minimal prompt's hint: the idle one, or the running one while a turn is in progress. */
export function useCliHint(running: boolean): string {
  const { cliHintText, cliBusyHintText } = useEnvironment().config.ui;
  const stopKey = useShortcut("run.stop");
  if (!running) return cliHintText;
  return stopKey === undefined && cliBusyHintText.includes("{stop}")
    ? ""
    : cliBusyHintText.replaceAll("{stop}", stopKey ?? "");
}
