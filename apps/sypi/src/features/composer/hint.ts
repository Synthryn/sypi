import { useEnvironment } from "../../theme/context.tsx";
import { useShortcut } from "../../ui/shortcut.ts";

/** `ui.hintText` with the bound send and newline keys filled in. */
export function useHintText(): string {
  const { config } = useEnvironment();
  const { hintText } = config.ui;
  const sendKey = useShortcut("session.send");
  const newlineKey = useShortcut("composer.newline", ["ctrl+j", config.composer.newlineKey]);
  return hintText
    .replaceAll("{send}", (sendKey ?? "Enter").toLowerCase())
    .replaceAll("{newline}", (newlineKey ?? "Shift+Enter").toLowerCase());
}

/** The Minimal prompt's hint: the idle one, or the running one while a turn is in progress. */
export function useCliHint(running: boolean): string {
  const { cliHintText, cliBusyHintText } = useEnvironment().config.ui;
  return running ? cliBusyHintText : cliHintText;
}
