export function reflectsSelectedCredential(value: string | undefined, apiKey: string): boolean {
  if (value === undefined) return false;
  if (value.includes(apiKey)) return true;
  const escapedKey = JSON.stringify(apiKey).slice(1, -1);
  return escapedKey !== apiKey && value.includes(escapedKey);
}

function withheldSuffixLength(text: string, credential: string): number {
  for (let length = Math.min(text.length, credential.length - 1); length > 0; length--) {
    if (text.endsWith(credential.slice(0, length))) return length;
  }
  return 0;
}

/** Projects only visible text, withholding enough trailing characters to catch split keys. */
export function createSafeProgress(
  apiKey: string,
  onProgress?: (text: string) => void,
): (text: string, complete?: boolean) => boolean {
  const escapedKey = JSON.stringify(apiKey).slice(1, -1);
  let published = "";

  return (text, complete = false) => {
    if (reflectsSelectedCredential(text, apiKey)) return false;
    const withheld = complete
      ? 0
      : Math.max(
          withheldSuffixLength(text, apiKey),
          escapedKey === apiKey ? 0 : withheldSuffixLength(text, escapedKey),
        );
    const safeText = text.slice(0, text.length - withheld);
    if (!safeText.startsWith(published) || safeText.length === published.length) return true;

    published = safeText;
    try {
      onProgress?.(safeText);
    } catch {
      // Presentation failure does not change the provider outcome.
    }
    return true;
  };
}
