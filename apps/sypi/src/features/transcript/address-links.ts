import type { MarkdownProps } from "sytui";
import {
  META_KIND_NAMES,
  parseMetaAddress,
} from "../../../../../packages/protocol/src/meta-address.ts";
import type { AddressesConfig } from "../../config/domains/addresses.ts";

/** The scheme the client handles itself (never handed to the terminal); a press is routed by it. */
export const ADDRESS_SCHEME = "sypi-address";
const PREFIX = `${ADDRESS_SCHEME}:`;
/** What Markdown is told to treat as an in-app link. */
export const ADDRESS_SCHEMES: readonly string[] = [ADDRESS_SCHEME];

/**
 * What to leave alone, then an address: code spans, existing links, web addresses (none of them
 * are rewritten), and `@kind` or `@kind/path` not glued to a word, a path or an e-mail name.
 */
const SCAN =
  /(`+)[^`]*?\1|\[[^\]\n]*\]\([^)\n]*\)|<?https?:\/\/[^\s)>]+|(?<![\w@/.:~-])@[a-z][a-z0-9-]*(?:\/[^\s()[\]<>`]*)?/gu;
const TRAILING = /[.,;:!?)\]}'"]+$/u;

/**
 * `text` with each known `@kind/...` address as a markdown link to this client's address route.
 * A first segment outside `kinds` (core and enabled packages') stays text, as does anything the
 * shared parser refuses.
 */
export function linkAddresses(text: string, kinds: readonly string[] = META_KIND_NAMES): string {
  if (!text.includes("@")) return text;
  return text.replace(SCAN, (found: string) => {
    if (!found.startsWith("@")) return found;
    const token = found.replace(TRAILING, "");
    if (!parseMetaAddress(token, kinds).ok) return found;
    const label = token.replace(/[\\*_~]/gu, "\\$&");
    return `[${label}](${PREFIX}${encodeURIComponent(token)})${found.slice(token.length)}`;
  });
}

/** The address a pressed link stands for; `undefined` for any other link. */
export function addressOfLink(uri: string): string | undefined {
  if (!uri.startsWith(PREFIX)) return undefined;
  try {
    return decodeURIComponent(uri.slice(PREFIX.length));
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

const COMMIT_SCAN =
  /(`+)[^`]*?\1|\[[^\]\n]*\]\([^)\n]*\)|<?https?:\/\/[^\s)>]+|(?<![\w/.@:-])[0-9a-f]{7,40}(?![\w/-])/gu;

/**
 * `text` with each bare commit id (7 to 40 hex digits holding a letter and a digit, not part of a
 * word, path or link) turned into inline code so it reads as a chip. Code spans and links stay as they are.
 */
export function chipCommits(text: string): string {
  return text.replace(COMMIT_SCAN, (found: string) =>
    /^[0-9a-f]+$/u.test(found) && /[a-f]/u.test(found) && /\d/u.test(found)
      ? `\`${found}\``
      : found,
  );
}
