import { domainToUnicode } from "node:url";
import {
  CODE_BLOCK_CLASSES,
  MARKDOWN_CLASSES,
  type CodeBlockProps,
  type MarkdownProps,
} from "@synthryn/sytui";
import type { ChatConfig } from "../../config/domains/chat.ts";
import type { Theme } from "../../theme/tokens.ts";

/** The small mark beside an author: the theme's, the author's initial, or nothing (empty text). */
export function avatarGlyph(
  chat: ChatConfig,
  icons: Theme["icons"],
  role: "user" | "assistant",
  name: string,
): string {
  if (chat.avatar === "none") return "";
  if (chat.avatar === "gem") return icons[role];
  return (Array.from(name.trim())[0] ?? role[0] ?? "").toUpperCase();
}

const HEADINGS = ["heading1", "heading2", "heading3", "heading4", "heading5", "heading6"] as const;
const ROOT_GAP = { tight: "gap-0", normal: "gap-1", loose: "gap-y-row-1" } as const;

/** Row gap between a reply's blocks; the same class spaces its prose and its code. */
export const markdownGap = (chat: ChatConfig): string => ROOT_GAP[chat.markdownSpacing];

/** The line under a table's head, in the colour of the app's other lines. */
const TABLE_HEAD = `${MARKDOWN_CLASSES.tableHead.replace(" border-border", "")} border-hair`;

/** Markdown classes for the spacing and heading settings; the library's own where nothing changes. */
export function markdownClasses(chat: ChatConfig): MarkdownProps["classes"] {
  const classes: Record<string, string> = { tableHead: TABLE_HEAD };
  if (chat.markdownSpacing !== "normal") {
    classes["root"] = `flex flex-col ${markdownGap(chat)}`;
  }
  const tone =
    chat.headingStyle === "accent" && chat.markdownColors ? "text-primary" : "text-foreground";
  for (const heading of HEADINGS) {
    // Named for "sized" too: on cells SyTUI may tell its levels apart by the accent colour.
    classes[heading] =
      chat.headingStyle === "sized" ? MARKDOWN_CLASSES[heading] : `text-base font-bold ${tone}`;
  }
  if (!chat.markdownColors) {
    classes["inlineCode"] = "font-mono rounded-block px-1";
    classes["link"] = "underline";
  }
  return classes;
}

/** One character of a label: anything but a bracket, a line break only inside its paragraph. */
const LABEL_CHAR = String.raw`\\[^\n]|[^[\]\\\n]|\\?\n(?![ \t]*\n)`;
/** A link's destination: no blanks, parentheses only in pairs. */
const DESTINATION = String.raw`[^\s<>()]*(?:\([^\s<>()]*\)[^\s<>()]*)*`;
const TITLE = String.raw`"[^"]*"|'[^']*'|\([^()]*\)`;

/**
 * Code spans (left alone), a named link's label and destination, a reference link's label and name,
 * or a bare web address.
 */
const WEB_LINK = new RegExp(
  [
    String.raw`(\x60+)[^\x60]*?\1`,
    String.raw`\[((?:${LABEL_CHAR}|\[(?:${LABEL_CHAR})*\])+)\]\(\s*<?(${DESTINATION})>?(?:\s+(?:${TITLE}))?\s*\)`,
    String.raw`\[((?:${LABEL_CHAR})+)\](?:\[((?:${LABEL_CHAR})*)\])?(?![([:\]])`,
    String.raw`https?:\/\/[^\s<>()[\]"'\x60]+`,
  ].join("|"),
  "giu",
);

/** `[name]: address`, the far end of a reference link. */
const DEFINITION = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:\n[ \t]*)?<?([^\s<>]+)/gmu;

/** A reference's name as two writings of it are compared. */
const referenceKey = (name: string): string => name.trim().replace(/\s+/gu, " ").toLowerCase();

/** A destination that leaves for the web: `//host` is one too. */
const WEB_ADDRESS = /^(?:https?:)?\/\//iu;

/** A word that reads as an address: its scheme or `www.`, host, last label and what follows. */
const ADDRESS =
  /^(https?:\/\/|www\.)?((?:[^\s./?#@:]+\.)+(\p{L}{2,}|xn--[a-z\d-]+))\.?((?::\d+)?(?:[/?#]\S*)?)$/iu;

/** A line number or a heading after a file name. */
const PLACE = /^(?::\d+){0,2}(?:#\S*)?$/u;
/** File name endings that are no domain. */
const FILE_ONLY = /^(?:js|ts|cs|rb|go|kt|hs|jl|ex|vb|el|pp|ko|lo|db|gz|xz)$/iu;
/** File name endings that are domains too: only the address tells which is meant. */
const FILE_OR_DOMAIN = /^(?:md|rs|sh|py|so|pl|pm|ps|cc|mm|am|in|tf|la|ml|cr|zip|mov)$/iu;

/** Longer endings that are domains; every two-letter and non-Latin one counts. */
const DOMAIN_ENDING =
  /^(?:com|org|net|edu|gov|mil|int|info|biz|name|pro|app|dev|xyz|top|site|online|shop|store|tech|cloud|page|link|blog|wiki|live|news|zip|mov|bank|email|support|security|login|download|software|systems|network|digital|example|test|invalid|local|localhost|xn--[a-z\d-]+)$/iu;

/** Emphasis, code and strike marks, which are not drawn: `**ban**k.com` reads as `bank.com`. */
const MARKS = /[*~`]|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu;

/** The file an address ends in. */
const fileOf = (url: URL): string =>
  (url.pathname.split("/").at(-1) ?? "").replace(MARKS, "").toLowerCase();

/**
 * The host `word` reads as, if it reads as one. A name with one dot and a file ending is the file
 * when the link ends in that very name.
 */
const namedHost = (word: string, url: URL): string | undefined => {
  const [, scheme, host, ending = "", rest = ""] = ADDRESS.exec(word) ?? [];
  if (host === undefined || scheme !== undefined) return host;
  if (PLACE.test(rest)) {
    if (FILE_ONLY.test(ending)) return undefined;
    const file = FILE_OR_DOMAIN.test(ending) && host.indexOf(".") === host.lastIndexOf(".");
    if (file && fileOf(url) === host.toLowerCase()) return undefined;
  }
  const known = ending.length === 2 || DOMAIN_ENDING.test(ending) || /\P{ASCII}/u.test(ending);
  return known ? host : undefined;
};

const ENTITY = /&(?:#(\d+)|#x([\da-f]+)|(period|sol|colon|amp));/giu;
const NAMED = { period: ".", sol: "/", colon: ":", amp: "&" } as const;

/** A label as a reader sees it: entities and escapes resolved, invisible characters gone. */
const seen = (label: string): string =>
  label
    .replace(ENTITY, (found, decimal?: string, hex?: string, name?: string) => {
      if (name !== undefined) return NAMED[name.toLowerCase() as keyof typeof NAMED];
      const code = Number.parseInt(decimal ?? hex ?? "", decimal === undefined ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : found;
    })
    .normalize("NFKC")
    .replace(/[\p{Default_Ignorable_Code_Point}\\]/gu, "");

const LOOKALIKE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u;

const hostOf = (address: string): string =>
  URL.parse(address)?.hostname.replace(/^www\./u, "") ?? "";

/** Whether a part of the host mixes Latin letters with a script that has letters like them. */
const mixesScripts = (host: string): boolean =>
  domainToUnicode(host)
    .split(".")
    .some((part) => /\p{Script=Latin}/u.test(part) && LOOKALIKE.test(part));

/** Whether the label's words name a host other than the one the link opens. */
const namesAnotherHost = (label: string, url: URL, host: string): boolean =>
  seen(label)
    .replace(MARKS, "")
    .replace(/[<>()[\]{}"'“”‘’«»,;!|]/gu, " ")
    .split(/\s+/u)
    .some((word) => {
      const named = namedHost(word.replace(/[.:?]+$/u, ""), url);
      return named !== undefined && hostOf(`http://${named}`) !== host;
    });

/**
 * `text` with a web link followed by its address in parentheses. Always, on every terminal, when
 * the link could mislead: its label reads as another host, the address carries a user name, or the
 * host is not plain Latin (shown in `xn--` form). Otherwise for named links when the setting asks:
 * always, or with `auto` only where the terminal cannot open a link.
 */
export function showLinkUrls(text: string, chat: ChatConfig, clickable: boolean): string {
  // A destination can spell its `:` and `/` as entities.
  if (!/\/\/|&(?:#|colon;|sol;)/u.test(text)) return text;
  const asked = chat.showLinkUrl !== "never" && !(chat.showLinkUrl === "auto" && clickable);
  const defined: Record<string, string> = Object.create(null);
  for (const [, name = "", to = ""] of text.matchAll(DEFINITION)) defined[referenceKey(name)] = to;
  return text.replace(WEB_LINK, (found: string, ...groups: (string | undefined)[]) => {
    const [fence, inline, target, referred, name] = groups;
    if (fence !== undefined) return found;
    const label = inline ?? referred;
    const named = target ?? defined[referenceKey(name || referred || "")];
    // Brackets that name no definition are not a link.
    if (label !== undefined && named === undefined) return found;
    // What the destination says once its entities and escapes are read.
    const address = named === undefined ? found : seen(named);
    if (named !== undefined && !WEB_ADDRESS.test(address)) return found;
    const url = URL.parse(address, "https://relative.invalid");
    if (url === null) return found;
    const host = url.hostname.replace(/^www\./u, "");
    const foreign = host.split(".").some((part) => part.startsWith("xn--"));
    const misleading =
      foreign ||
      (label !== undefined && (url.username !== "" || namesAnotherHost(label, url, host)));
    if (!misleading && (!asked || label === undefined || label === named)) return found;
    const said = misleading ? url.href : named;
    const mark = foreign && mixesScripts(url.hostname) ? ", mixed scripts" : "";
    return `${found} (${said}${mark})`;
  });
}

/** `headed` is a block under its header row on cells, whose own top row would part the two. */
export function codeBlockProps(
  chat: ChatConfig,
  lineNumbers: boolean,
  headed = false,
): Partial<CodeBlockProps> {
  const fill = { card: "bg-card", sunk: "bg-canvas", none: "" }[chat.codeBackground];
  const border = chat.codeBorder === "line" ? "border border-border" : "";
  const root = CODE_BLOCK_CLASSES.root.replace("bg-card", fill).replace("px-2", "px-4");
  return {
    lineNumbers,
    wrap: chat.codeWrap,
    classes: { root: `${root} ${headed ? "pt-0" : ""} ${border}`.trim() },
  };
}
