import type { PluginCommittedMessage } from "../../../protocol/src/plugin-hooks-contract.ts";

/** The most UTF-8 bytes of a committed message an observer is given; the hook contract allows 8192. */
export const MAX_COMMITTED_TEXT_BYTES = 8000;

/**
 * What an observer that asked for text is given of a committed record: redacted first, then cut to
 * the bound without splitting a character. Records that carry no text give nothing.
 */
export function committedMessage(
  role: PluginCommittedMessage["role"],
  content: unknown,
  redact: (text: string) => string,
): PluginCommittedMessage | undefined {
  const raw =
    content !== null && typeof content === "object" && "text" in content ? content.text : undefined;
  if (typeof raw !== "string") return undefined;
  // Buffer re-encoding also replaces lone surrogates, which the hook contract rejects.
  const bytes = Buffer.from(redact(raw).replaceAll("\0", ""), "utf8");
  const cut = bytes.length > MAX_COMMITTED_TEXT_BYTES;
  // A cut may end inside a character; drop the broken tail.
  const decoded = bytes.subarray(0, MAX_COMMITTED_TEXT_BYTES).toString("utf8");
  const text = cut ? decoded.replace(/\uFFFD$/u, "") : decoded;
  return text.trim() === "" ? undefined : { role, text: cut ? `${text}…` : text };
}
