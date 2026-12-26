import { ProxyConnectError, unreachedReason } from "../network-proxy.ts";

/**
 * Names why a send failed from error names and codes only, never their text, which may carry
 * request details. The first code in the cause chain is kept: the retry layer tells a reset by it,
 * and a connection that was never made marks a request the provider never saw.
 */
export function transportFailure(error: unknown, provider: string): Error {
  let code: string | undefined;
  let proxy: ProxyConnectError | undefined;
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const own = (cause as { code?: unknown }).code;
    if (code === undefined && typeof own === "string" && /^\w{1,64}$/u.test(own)) code = own;
    proxy ??= cause instanceof ProxyConnectError ? cause : undefined;
  }
  const name = error instanceof Error && /^\w{1,64}$/u.test(error.name) ? error.name : "";
  const why = [name, code].filter(Boolean).join(" ");
  const via = proxy === undefined ? "" : ` through proxy ${proxy.host}`;
  const unreached = unreachedReason(code) ?? (proxy && `${code ?? "proxy"} not reachable`);
  const failure = new Error(
    unreached === undefined
      ? `Provider transport failed${why === "" ? "" : ` (${why})`}`
      : `Could not reach ${provider}${via}: ${unreached}`,
  );
  return code === undefined ? failure : Object.assign(failure, { code });
}
