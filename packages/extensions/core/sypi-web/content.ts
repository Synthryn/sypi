/**
 * sypi-web/content: the default (zero-config) fetch pipeline: SafeHttp-guarded
 * GET → HTML through readability → compact markdown, or PDF → text. Everything
 * is boilerplate-stripped and length-capped for token efficiency. The bounded
 * fetch and its body cap are the host's SafeHttp guard; the port only renders.
 */
import { extractText } from "unpdf";
import { capChars, decodeEntities, htmlToMarkdown, squeezeText } from "./markdown.ts";
import type { WebIo } from "./guard.ts";

/**
 * Honest identity: this string truthfully names the tool. It never
 * impersonates a browser or any first-party client. No version segment —
 * this is the one string every site operator sees, and a hardcoded number
 * here went stale across three minor releases before anyone noticed.
 */
export const USER_AGENT = "sypi-web (sypi coding-agent extension; automated fetch)";

/** Default output cap in characters (~4k tokens). */
export const DEFAULT_MAX_CHARS = 15_000;
/** Hard per-call ceiling: an unbounded ask would ship that much markdown through the tool result and could blow up the context window in one call. */
export const MAX_MAX_CHARS = DEFAULT_MAX_CHARS * 4;
/** Absolute response-body cap; bigger downloads are refused, not truncated. */
export const MAX_FETCH_BYTES = 20 * 1024 * 1024;

/** Floor a missing/invalid maxChars to the default, and ceiling an oversized one to MAX_MAX_CHARS. */
export function clampMaxChars(requested: number | undefined): number {
  if (requested === undefined || Number.isNaN(requested) || requested < 1) return DEFAULT_MAX_CHARS;
  return Math.min(Math.floor(requested), MAX_MAX_CHARS);
}

/** Told separately from capChars's own truncation note, which would otherwise suggest asking for more — exactly what a request over the ceiling already did and got reduced. */
export function maxCharsCeilingNote(requested: number | undefined): string {
  return requested !== undefined && requested > MAX_MAX_CHARS
    ? `\n\n[note: maxChars is capped at ${MAX_MAX_CHARS} per call — the requested ${requested} was reduced]`
    : "";
}

export function baseHeaders(): Record<string, string> {
  return {
    "user-agent": USER_AGENT,
    accept: "text/html,application/xhtml+xml,application/pdf;q=0.9,text/plain;q=0.8,*/*;q=0.5",
    "accept-language": "en",
  };
}

export interface PageResult {
  /** Final URL after (validated) redirects. */
  url: string;
  status: number;
  contentType: "html" | "pdf" | "text";
  markdown: string;
  truncated: boolean;
  totalChars: number;
}

function sniffKind(contentType: string, bytes: Uint8Array): "html" | "pdf" | "text" {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, 512));
  if (contentType.includes("pdf") || head.startsWith("%PDF-")) return "pdf";
  if (contentType.includes("html")) return "html";
  const lowered = head.trimStart().toLowerCase();
  if (lowered.startsWith("<!doctype html") || lowered.startsWith("<html")) return "html";
  return "text";
}

/** Crude fallback cleanup when readability finds no article. */
function stripNonContent(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<(nav|footer|header|aside|form|svg|noscript)[\s\S]*?<\/\1>/gi, "");
}

async function htmlToBody(html: string, url: string): Promise<{ title?: string; body: string }> {
  try {
    // Readability is ~65ms to evaluate and only an HTML fetch ever needs it, so
    // it loads on the first such fetch instead of on every session start.
    const { extractFromHtml } = await import("@extractus/article-extractor");
    const article = await extractFromHtml(html, url);
    if (article?.content !== undefined && article.content.trim() !== "") {
      const body = htmlToMarkdown(article.content);
      if (article.title !== undefined && article.title !== "") {
        return { title: article.title, body };
      }
      return { body };
    }
  } catch {
    // extraction failure falls through to the crude path
  }
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const body = htmlToMarkdown(stripNonContent(html));
  if (title !== undefined && title.trim() !== "") {
    return { title: decodeEntities(title.trim()), body };
  }
  return { body };
}

/** Render browser-produced HTML through the same readability and output cap as plain fetches. */
export async function renderHtmlPage(
  html: string,
  url: string,
  maxChars: number,
  status = 200,
): Promise<PageResult> {
  const extracted = await htmlToBody(html, url);
  const capped = capChars(extracted.body, maxChars);
  const header = extracted.title === undefined ? url : `# ${extracted.title}\n${url}`;
  return {
    url,
    status,
    contentType: "html",
    markdown: `${header}\n\n${capped.text}`,
    truncated: capped.truncated,
    totalChars: capped.totalChars,
  };
}

/**
 * Fetch one URL through the host's SafeHttp guard and render it as compact
 * markdown. Throws (SafeHttpError or Error) on refusal, HTTP errors, or
 * oversized bodies.
 */
export async function fetchPage(
  url: string,
  maxChars: number,
  io: WebIo,
  signal?: AbortSignal,
): Promise<PageResult> {
  const response = await io.safeHttpGet({
    url,
    headers: baseHeaders(),
    maxBytes: MAX_FETCH_BYTES,
    ...(signal === undefined ? {} : { signal }),
  });
  if (response.status >= 400) {
    throw new Error(`HTTP ${response.status} fetching ${response.url}`);
  }
  const bytes = response.body;
  const headerType = (response.headers.get("content-type") ?? "").toLowerCase();
  const kind = sniffKind(headerType, bytes);

  let title: string | undefined;
  let body: string;
  if (kind === "pdf") {
    const { totalPages, text } = await extractText(bytes, { mergePages: true });
    title = `PDF · ${totalPages} page${totalPages === 1 ? "" : "s"}`;
    body = squeezeText(text);
  } else if (kind === "html") {
    return await renderHtmlPage(
      new TextDecoder("utf-8", { fatal: false }).decode(bytes),
      response.url,
      maxChars,
      response.status,
    );
  } else {
    body = squeezeText(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
  }

  const capped = capChars(body, maxChars);
  const header = title === undefined ? response.url : `# ${title}\n${response.url}`;
  return {
    url: response.url,
    status: response.status,
    contentType: kind,
    markdown: `${header}\n\n${capped.text}`,
    truncated: capped.truncated,
    totalChars: capped.totalChars,
  };
}
