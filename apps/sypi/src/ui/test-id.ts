/** A lowercase kebab key for a test id from any label: `Send message` -> `send-message`. */
export const testIdKey = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
