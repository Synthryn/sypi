export function readPairingToken(value?: string, baseHref?: string): string | undefined;
export function scrubPairingUrl(value?: string, baseHref?: string): string;
export function copySafeLink(
  clipboard: { writeText(value: string): Promise<void> },
  value?: string,
  baseHref?: string,
): Promise<void>;
export function mountOnboarding(root: unknown, options?: Record<string, unknown>): unknown;
