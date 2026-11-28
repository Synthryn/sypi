export interface HttpRequest {
  readonly method: "GET" | "POST";
  /** API path starting with `/`, e.g. `/repos/acme/app/pulls`. */
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly accept: string;
  readonly body: string;
  /** Most response bytes the caller can use; a transport may cut earlier but never later. */
  readonly limit?: number;
}
export interface HttpResponse {
  readonly status: number;
  readonly body: string;
  readonly truncated: boolean;
  /** Set when the host withheld the body (credentialed destination, redirect, encoding). */
  readonly withheld?: string;
}
export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

/** `effects` is "none" unless a POST may already have been delivered when it failed. */
export class GithubError extends Error {
  constructor(
    message: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(message);
  }
}

export const queryString = (query: Readonly<Record<string, string>>): string => {
  const params = new URLSearchParams(Object.entries(query));
  return params.size === 0 ? "" : `?${params.toString()}`;
};

/** The workspace's branch has no open pull request. */
export class NoPullRequest extends GithubError {}
