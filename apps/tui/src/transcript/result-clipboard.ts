import { createClipboardCapability } from "@sytui/controllers";
import { encodeOsc52ClipboardWrite } from "@sytui/host-node";

/** OSC 52 has no acknowledgement: transport acceptance is not clipboard success. */
export async function copyResultToTerminal(
  text: string,
  route: Parameters<typeof encodeOsc52ClipboardWrite>[0],
  write: (bytes: Uint8Array) => boolean,
): Promise<string> {
  const clipboard = createClipboardCapability({
    policy: { read: "deny", requireUserGesture: true },
    writeText: (value) => write(encodeOsc52ClipboardWrite(route, value)),
  });
  const receipt = await clipboard.writeText(text, { userGesture: true });
  return receipt.ok
    ? receipt.value.removedControls > 0
      ? "OSC 52 sent without controls; acceptance unconfirmed."
      : "OSC 52 sent; clipboard acceptance unconfirmed."
    : "Clipboard unavailable; nothing copied.";
}
