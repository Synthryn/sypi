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
  return {
    text: new TextDecoder().decode(response.body),
    status: response.status,
    ...(response.headers.get("etag") === null
      ? {}
      : { etag: response.headers.get("etag") ?? undefined }),
    ...(response.headers.get("link") === null
      ? {}
      : { link: response.headers.get("link") ?? undefined }),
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
  let first: FetchedSpec | undefined;
  try {
    const fetched = await fetchSpec(ctx, base, maxBytes, auth, undefined, signal);
    if (fetched !== "not-modified") first = fetched;
  } catch {}
  if (first !== undefined && (await looksLikeSpec(first.text))) return base;
  const probes = [
    ...linkCandidates(first?.link, base),
    ...candidates.map((path) => new URL(path, base).href),
  ];
  for (const candidate of new Set(probes)) {
    try {
      const fetched = await fetchSpec(ctx, candidate, maxBytes, auth, undefined, signal);
      if (fetched !== "not-modified" && (await looksLikeSpec(fetched.text))) return candidate;
    } catch {}
  }
  throw new SwaggerError(`could not discover an OpenAPI spec from ${base}`);
}
