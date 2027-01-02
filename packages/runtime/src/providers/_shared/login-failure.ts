/** A sign-in failure whose message is safe to show the person: a status class, never a token or body. */
export class LoginFailure extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LoginFailure";
  }
}

/** Thrown by a token request the server answered with a non-2xx status. */
export class HttpStatusError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.name = "HttpStatusError";
    this.status = status;
  }
}

/** The short class of an HTTP status: what the person can act on. */
export function statusClass(status: number): string {
  if (status === 401) return "401 unauthorized";
  if (status === 403) return "403 forbidden";
  if (status === 404) return "404 not found";
  if (status === 429) return "429 rate limited";
  if (status >= 500) return `${status} server error`;
  return `${status} rejected`;
}

/**
 * `Provider token exchange failed (HTTP 401 unauthorized); login again`. When the provider was not
 * reached or broke down itself, the stored sign-in may still be good: `(network error); try again`.
 */
export function exchangeFailure(error: unknown): LoginFailure {
  const network =
    error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");
  const reason =
    error instanceof HttpStatusError
      ? `HTTP ${statusClass(error.status)}`
      : network
        ? "network error"
        : "unexpected response";
  const passing = network || (error instanceof HttpStatusError && error.status >= 500);
  return new LoginFailure(
    `Provider token exchange failed (${reason}); ${passing ? "try again" : "login again"}`,
    { cause: error },
  );
}
