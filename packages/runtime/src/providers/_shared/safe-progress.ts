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

/** Looking at a whole long reply on every frame costs time in the square of its length. */
const LONG_TEXT = 16 * 1024;
const LONG_TEXT_INTERVAL_MS = 50;

/**
 * Says whether a text of this length is looked at now: always while short, then at a fixed rate.
 * shortcut: the last words of a long reply wait for the next frame or the end of the request; a
 * timer if that shows.
 */
export function createPacer(): (length: number) => boolean {
  let last = 0;
  return (length) => {
    if (length <= LONG_TEXT) return true;
    const now = Date.now();
    if (now - last < LONG_TEXT_INTERVAL_MS) return false;
    last = now;
    return true;
  };
}

export interface SafeProgress {
  /** A text given as a function is built only when the pace looks at it, so it needs its length. */
  (text: string | (() => string), complete?: boolean, length?: number): boolean;
  /** Publishes the text the pace skipped; a request that ends early calls it, or that text is lost. */
  flush?: () => void;
}

function read(text: string | (() => string)): string {
  return typeof text === "string" ? text : text();
}

/** Publishes at the pace; `publish` checks what it is given, so a skipped text is never shown. */
export function createPacedProgress(
  publish: (text: string, complete: boolean) => boolean,
): SafeProgress {
  const due = createPacer();
  let skipped: string | (() => string) | undefined;

  const project: SafeProgress = (text, complete = false, length) => {
    // Nothing is shown unchecked: a skipped frame publishes nothing, and the end checks everything.
    if (!complete && !due(length ?? (typeof text === "string" ? text.length : 0))) {
      skipped = text;
      return true;
    }
    skipped = undefined;
    return publish(read(text), complete);
  };
  project.flush = () => {
    if (skipped !== undefined) publish(read(skipped), false);
    skipped = undefined;
  };
  return project;
}

/** Projects only visible text, withholding enough trailing characters to catch split keys. */
export function createSafeProgress(
  apiKey: string,
  onProgress?: (text: string) => void,
): SafeProgress {
  const escapedKey = JSON.stringify(apiKey).slice(1, -1);
  let published = "";

  return createPacedProgress((text, complete) => {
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
  });
}
