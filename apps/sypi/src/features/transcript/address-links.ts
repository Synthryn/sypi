import type { MarkdownProps } from "sytui";
import {
  META_KIND_NAMES,
  parseMetaAddress,
} from "../../../../../packages/protocol/src/meta-address.ts";
import type { AddressesConfig } from "../../config/domains/addresses.ts";

/** Links to an address carry this reserved, never-resolving host; a press is routed by it, not opened. */
const HOST = "https://address.sypi.invalid/";

/**
 * What to leave alone, then an address: code spans, existing links, web addresses (none of them
 * are rewritten), and `@kind` or `@kind/path` not glued to a word, a path or an e-mail name.
 */
const SCAN =
  /(`+)[^`]*?\1|\[[^\]\n]*\]\([^)\n]*\)|<?https?:\/\/[^\s)>]+|(?<![\w@/.:~-])@[a-z][a-z-]*(?:\/[^\s()[\]<>`]*)?/gu;
const TRAILING = /[.,;:!?)\]}'"]+$/u;

/**
 * `text` with each known `@kind/...` address as a markdown link to this client's address route.
 * A first segment that names no core kind stays text, as does anything the shared parser refuses.
 */
export function linkAddresses(text: string): string {
  if (!text.includes("@")) return text;
  return text.replace(SCAN, (found: string) => {
    if (!found.startsWith("@")) return found;
    const token = found.replace(TRAILING, "");
    if (!parseMetaAddress(token, META_KIND_NAMES).ok) return found;
    const label = token.replace(/[\\*_~]/gu, "\\$&");
    return `[${label}](${HOST}${encodeURIComponent(token)})${found.slice(token.length)}`;
  });
}

/** The address a pressed link stands for; `undefined` for any other link. */
export function addressOfLink(uri: string): string | undefined {
  if (!uri.startsWith(HOST)) return undefined;
  try {
    return decodeURIComponent(uri.slice(HOST.length));
  } catch {
    return undefined;
  }
}

const STYLES: Readonly<Record<AddressesConfig["linkStyle"], string | undefined>> = {
  underline: undefined,
  accent: "text-accent underline data-[hovered]:text-accent/80 data-[focus-visible]:bg-muted",
  quiet: "text-ink underline data-[hovered]:text-accent data-[focus-visible]:bg-muted",
};

/** The link classes of the link-style setting; `undefined` keeps the library's own. */
export const linkClass = (style: AddressesConfig["linkStyle"]): string | undefined => STYLES[style];

/** Markdown classes for the link-style setting; the library's own for the default. */
export function linkClasses(style: AddressesConfig["linkStyle"]): MarkdownProps["classes"] {
  const link = linkClass(style);
  return link === undefined ? undefined : { link };
}
