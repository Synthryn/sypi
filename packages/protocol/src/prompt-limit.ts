/**
 * The most a prompt's text may take in a JSON frame. A model request, like a control frame, holds
 * 1 MiB; the rest of it is left for instructions, tools and earlier messages, because a stored
 * prompt that fits no request would stop its session for good.
 */
export const MAX_PROMPT_BYTES = 768 * 1024;

/** Why `text` is too long to send, or `undefined` when it fits. */
export function promptTooLong(text: string): string | undefined {
  const bytes = Buffer.byteLength(JSON.stringify(text)) - 2;
  return bytes <= MAX_PROMPT_BYTES
    ? undefined
    : `the message is ${bytes} bytes long; the limit is ${MAX_PROMPT_BYTES}`;
}
