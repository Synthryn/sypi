const transportSecrets = new Map<string, WeakRef<Set<string>>>();
const releasedSecrets = new FinalizationRegistry<string>((marker) =>
  transportSecrets.delete(marker),
);

/** The transport owns the set; projections resolve secrets without publishing them in selections. */
export function registerTransportSecrets(marker: string, secrets: Set<string>): void {
  transportSecrets.set(marker, new WeakRef(secrets));
  releasedSecrets.register(secrets, marker);
}

export function reflectsSelectedCredential(value: string | undefined, apiKey: string): boolean {
  if (value === undefined) return false;
  if (value.includes(apiKey)) return true;
  const escapedKey = JSON.stringify(apiKey).slice(1, -1);
  if (escapedKey !== apiKey && value.includes(escapedKey)) return true;
  const secrets = transportSecrets.get(apiKey)?.deref();
  if (secrets)
    for (const secret of secrets) {
      if (value.includes(secret)) return true;
    }
  return false;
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
    let withheld = 0;
    if (!complete) {
      withheld = Math.max(
        withheldSuffixLength(text, apiKey),
        withheldSuffixLength(text, escapedKey),
      );
      const secrets = transportSecrets.get(apiKey)?.deref();
      if (secrets)
        for (const secret of secrets)
          withheld = Math.max(withheld, withheldSuffixLength(text, secret));
    }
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
