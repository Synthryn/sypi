import type { SytuiClipboardWriteReceipt } from "sytui";

/** Status text for one clipboard write. OSC 52 has no acknowledgement, so a
 * written sequence is never reported as copied. */
export function clipboardWriteStatus(receipt: SytuiClipboardWriteReceipt): string {
  return receipt.ok
    ? "OSC 52 sent; clipboard acceptance unconfirmed."
    : "Clipboard unavailable; nothing copied.";
}
