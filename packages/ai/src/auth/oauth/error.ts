/** Stable OAuth failure without reflecting remote response text. */
export class OAuthError extends Error {
  readonly status: number | undefined;

  constructor(category: string, status?: number) {
    super(status === undefined ? category : `${category} (HTTP ${status})`);
    this.name = "OAuthError";
    this.status = status;
  }
}

export function oauthError(category: string, status?: number): OAuthError {
  return new OAuthError(category, status);
}
