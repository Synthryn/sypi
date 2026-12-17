import { useEnvironment } from "../../theme/context.tsx";
import { useShortcut } from "../../ui/shortcut.ts";

/** `ui.hintText` (`ui.zenHintText` for the Zen prompt) with the bound send and newline keys filled in. */
export function useHintText(zen = false): string {
  const { hintText, zenHintText } = useEnvironment().config.ui;
  const sendKey = useShortcut("session.send");
  const newlineKey = useShortcut("composer.newline");
  return (zen ? zenHintText : hintText)
    .replaceAll("{send}", (sendKey ?? "Enter").toLowerCase())
    .replaceAll("{newline}", (newlineKey ?? "Shift+Enter").toLowerCase());
}

/** The empty field's text: the ghost completion, else the placeholder, with the key hint when `withHint`. */
export function usePlaceholder(ghost: string, withHint: boolean): string {
  const { config } = useEnvironment();
  const hint = useHintText();
  if (ghost !== "") return ghost;
  const { composerPlaceholder } = config.labels;
  return withHint && config.ui.hints && hint !== ""
    ? `${composerPlaceholder} (${hint})`
    : composerPlaceholder;
}
