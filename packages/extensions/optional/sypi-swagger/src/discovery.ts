import type { ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";
import { SwaggerError } from "./query.ts";

type SafeHttpContext = Pick<ExtensionContext, "safeHttpGet">;

export interface FetchedSpec {
  readonly text: string;
  readonly etag?: string;
  readonly link?: string;
  readonly status: number;
}

export async function fetchSpec(
  ctx: SafeHttpContext,
  url: string,
  maxBytes: number,
  auth?: string,
  etag?: string,
  signal?: AbortSignal,
): Promise<FetchedSpec | "not-modified"> {
  const headers: Record<string, string> = {};
  if (auth !== undefined) headers["authorization"] = auth;
  if (etag !== undefined) headers["if-none-match"] = etag;
  const response = await ctx.safeHttpGet({
    url,
    headers,
    maxBytes,
    ...(signal === undefined ? {} : { signal }),
  });
  if (new URL(response.url).host !== new URL(url).host) {
    throw new SwaggerError(`refused cross-host redirect to ${new URL(response.url).host}`);
  }
  if (response.status === 304) return "not-modified";
  if (response.status < 200 || response.status >= 300)
    throw new SwaggerError(`fetch failed: HTTP ${response.status}`);
  const responseEtag = response.headers.get("etag");
  const responseLink = response.headers.get("link");
  return {
    text: new TextDecoder().decode(response.body),
    status: response.status,
    ...(responseEtag === null ? {} : { etag: responseEtag }),
    ...(responseLink === null ? {} : { link: responseLink }),
  };
}

const candidates = [
  "/openapi.json",
  "/openapi.yaml",
  "/swagger.json",
  "/swagger.yaml",
  "/v3/api-docs",
];

function linkCandidates(header: string | undefined, base: string): string[] {
  if (header === undefined) return [];
  const origin = new URL(base).origin;
  return [...header.matchAll(/<([^>]+)>[^,]*;\s*rel=(?:"([^"]+)"|([^;,\s]+))/giu)]
    .filter((match) =>
      (match[2] ?? match[3] ?? "")
        .split(/\s+/u)
        .some((rel) => rel === "service-desc" || rel === "describedby"),
    )
    .map((match) => new URL(match[1] ?? "", base))
    .filter((url) => url.origin === origin)
    .map((url) => url.href);
}

export async function discoverSpecUrl(
  ctx: SafeHttpContext,
  base: string,
  maxBytes: number,
  signal: AbortSignal | undefined,
  auth: string | undefined,
  looksLikeSpec: (text: string) => Promise<boolean>,
): Promise<string> {
  // A probe failing is the normal case — most candidates do not exist — but the
  // reason still has to reach the user: a refused cross-host redirect and a 404
  // are the same "not here" to this loop and very different to whoever asked.
  const rejected: string[] = [];
  const note = (candidate: string, error: unknown): void => {
    rejected.push(`${candidate}: ${error instanceof Error ? error.message : String(error)}`);
  };
  let first: FetchedSpec | undefined;
  try {
    const fetched = await fetchSpec(ctx, base, maxBytes, auth, undefined, signal);
    if (fetched !== "not-modified") first = fetched;
  } catch (error) {
    note(base, error);
  }
  if (first !== undefined && (await looksLikeSpec(first.text))) return base;
  const probes = [
    ...linkCandidates(first?.link, base),
    ...candidates.map((path) => new URL(path, base).href),
  ];
  for (const candidate of new Set(probes)) {
    try {
      const fetched = await fetchSpec(ctx, candidate, maxBytes, auth, undefined, signal);
      if (fetched !== "not-modified" && (await looksLikeSpec(fetched.text))) return candidate;
    } catch (error) {
      note(candidate, error);
    }
  }
  throw new SwaggerError(
    rejected.length === 0
      ? `could not discover an OpenAPI spec from ${base}`
      : `could not discover an OpenAPI spec from ${base} — ${rejected.join("; ")}`,
  );
}
