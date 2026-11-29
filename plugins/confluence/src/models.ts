/**
 * Compact readers for Confluence's JSON. The host may cut a response at its size cap, so every field is
 * optional on the wire and falls back to "" (or an empty list) here.
 */
export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
/** The day of an ISO timestamp, as lists show it. */
export const day = (value: unknown): string => text(value).slice(0, 10);

/** A page id from a bare number or a Confluence page link (`/pages/123/Title`, `viewpage.action?pageId=123`). */
export function pageId(input: string): string | undefined {
  const ref = input.trim();
  if (/^\d{1,19}$/u.test(ref)) return ref;
  if (!URL.canParse(ref)) return undefined;
  const url = new URL(ref);
  return (
    url.searchParams.get("pageId")?.match(/^\d{1,19}$/u)?.[0] ??
    /\/pages\/(\d{1,19})(?:\/|$)/u.exec(url.pathname)?.[1]
  );
}

/** A space key such as ENG, or a personal space such as ~jane. */
export const SPACE_KEY = /^~?[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
