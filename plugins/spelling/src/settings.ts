export interface Settings {
  /** Offer your correctly spelt words to finish the word being typed. */
  readonly autocomplete: boolean;
  /** Name the typos of each message you send. */
  readonly typoDetection: boolean;
  /** Offer the correct spelling of words you have misspelt. */
  readonly autocorrect: boolean;
}

export function settingsOf(value: unknown): Settings {
  const c = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    autocomplete: c["autocomplete"] !== false,
    typoDetection: c["typoDetection"] !== false,
    autocorrect: c["autocorrect"] === true,
  };
}
