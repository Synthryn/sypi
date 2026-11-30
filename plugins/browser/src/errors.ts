/** A failure that says whether any network effect may already have happened. */
export class BrowserError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "known" | "unknown",
  ) {
    super(message);
  }
}
