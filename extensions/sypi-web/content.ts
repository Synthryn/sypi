/**
 * sypi-web/content: the default (zero-config) fetch pipeline: SSRF-guarded
 * GET → HTML through readability → compact markdown, or PDF → text. Everything
 * is boilerplate-stripped and length-capped for token efficiency.
 */
import { extractText } from "unpdf";
import { capChars, decodeEntities, htmlToMarkdown, squeezeText } from "./markdown.ts";
import { guardedFetch, type WebIO } from "../../core/ssrf.ts";

/**
 * Honest identity: this string truthfully names the tool. It never
 * impersonates a browser or any first-party client.
 */
export const USER_AGENT = "sypi-web/0.1 (sypi coding-agent extension; automated fetch)";

/** Default output cap in characters (~4k tokens). */
export const DEFAULT_MAX_CHARS = 15_000;
/** Absolute response-body cap; bigger downloads are refused, not truncated. */
export const MAX_FETCH_BYTES = 20 * 1024 * 1024;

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

/** Read a response body incrementally, refusing bytes beyond the hard cap. */
export async function readBodyCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new Error(`response too large (${declared} bytes > ${maxBytes} cap)`);
  }
  const body = response.body;
  if (body === null) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`response too large (> ${maxBytes} byte cap)`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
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

/**
 * Fetch one URL through the SSRF guards and render it as compact markdown.
 * Throws (SsrfError or Error) on refusal, HTTP errors, or oversized bodies.
 */
export async function fetchPage(
  url: string,
  maxChars: number,
  io: WebIO,
  signal?: AbortSignal,
): Promise<PageResult> {
  const { response, finalUrl } = await guardedFetch(url, io, baseHeaders(), signal);
  if (response.status >= 400) {
    throw new Error(`HTTP ${response.status} fetching ${finalUrl}`);
  }
  const bytes = await readBodyCapped(response, MAX_FETCH_BYTES);
  const headerType = (response.headers.get("content-type") ?? "").toLowerCase();
  const kind = sniffKind(headerType, bytes);

  let title: string | undefined;
  let body: string;
  if (kind === "pdf") {
    const { totalPages, text } = await extractText(bytes, { mergePages: true });
    title = `PDF · ${totalPages} page${totalPages === 1 ? "" : "s"}`;
    body = squeezeText(text);
  } else if (kind === "html") {
    const extracted = await htmlToBody(
      new TextDecoder("utf-8", { fatal: false }).decode(bytes),
      finalUrl,
    );
    title = extracted.title;
    body = extracted.body;
  } else {
    body = squeezeText(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
  }

  const capped = capChars(body, maxChars);
  const header = title === undefined ? finalUrl : `# ${title}\n${finalUrl}`;
  return {
    url: finalUrl,
    status: response.status,
    contentType: kind,
    markdown: `${header}\n\n${capped.text}`,
    truncated: capped.truncated,
    totalChars: capped.totalChars,
  };
}
