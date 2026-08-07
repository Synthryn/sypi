/**
 * The llms.txt preference: some sites publish `/llms.txt`, a curated markdown
 * manifest for agents, leaner than scraping the rendered homepage. On a
 * root-URL fetch, probe for it and return the manifest instead of raw HTML.
 * SafeHttp-guarded like any fetch; fails soft to a normal fetch.
 */
import { baseHeaders, MAX_FETCH_BYTES } from "./content.ts";
import type { PageResult } from "./content.ts";
import { capChars, squeezeText } from "./markdown.ts";
import type { WebIo } from "./guard.ts";

/** True when a fetched URL points at a site root (`/`), where llms.txt lives. */
export function isRootUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  return url.pathname === "/" || url.pathname === "";
}

/** A soft-404 that serves HTML for a missing file must not pass as a manifest. */
function looksLikeHtml(text: string, contentType: string): boolean {
  if (contentType.includes("html")) return true;
  const head = text.trimStart().slice(0, 512).toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<head");
}

/**
 * Probe `<origin>/llms.txt` for the requested URL. Returns the manifest as a
 * text PageResult when present and plausibly a manifest, else undefined so the
 * caller falls back to a normal fetch.
 */
export async function fetchLlmsTxt(
  rawUrl: string,
  maxChars: number,
  io: WebIo,
  signal?: AbortSignal,
): Promise<PageResult | undefined> {
  let origin: string;
  try {
    origin = new URL(rawUrl).origin;
  } catch {
    return undefined;
  }
  const target = `${origin}/llms.txt`;
  try {
    const response = await io.safeHttpGet({
      url: target,
      headers: baseHeaders(),
      maxBytes: MAX_FETCH_BYTES,
      ...(signal === undefined ? {} : { signal }),
    });
    if (response.status >= 400) return undefined;
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    const text = new TextDecoder().decode(response.body);
    if (text.trim() === "" || looksLikeHtml(text, contentType)) return undefined;
    const capped = capChars(squeezeText(text), maxChars);
    return {
      url: response.url,
      status: response.status,
      contentType: "text",
      markdown: `# llms.txt · ${origin}\n${response.url}\n\n${capped.text}`,
      truncated: capped.truncated,
      totalChars: capped.totalChars,
    };
  } catch {
    return undefined;
  }
}
