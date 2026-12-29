import { domainToUnicode } from "node:url";
import { CODE_BLOCK_CLASSES, type CodeBlockProps, type MarkdownProps } from "@synthryn/sytui";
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

/** Markdown classes for the spacing and heading settings; the library's own where nothing changes. */
export function markdownClasses(chat: ChatConfig): MarkdownProps["classes"] {
  const classes: Record<string, string> = {};
  if (chat.markdownSpacing !== "normal") {
    classes["root"] = `flex flex-col ${markdownGap(chat)}`;
  }
  if (chat.headingStyle !== "sized") {
    const tone =
      chat.headingStyle === "accent" && chat.markdownColors ? "text-primary" : "text-foreground";
    for (const heading of HEADINGS) classes[heading] = `text-base font-bold ${tone}`;
  }
  if (!chat.markdownColors) {
    classes["inlineCode"] = "font-mono rounded-block px-1";
    classes["link"] = "underline";
  }
  return classes;
}

/**
 * Code spans (left alone), a named web link's label and address, a reference link's label and name,
 * or a bare web address.
 */
const WEB_LINK =
  /(`+)[^`]*?\1|\[((?:[^[\]\n]|\[[^[\]\n]*\])+)\]\(<?(https?:\/\/[^)\s>]+)>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)|\[([^\]\n]+)\](?:\[([^\]\n]*)\])?(?![([:\]])|https?:\/\/[^\s<>()[\]"'`]+/giu;

/** `[name]: address`, the far end of a reference link. */
const DEFINITION = /^ {0,3}\[([^\]\n]+)\]:[ \t]*<?(https?:\/\/[^\s>]+)/gimu;

/** A word that reads as an address: its scheme or `www.`, host, last label and what follows. */
const ADDRESS =
  /^(https?:\/\/|www\.)?((?:[^\s./?#@:]+\.)+(\p{L}{2,}|xn--[a-z\d-]+))\.?((?::\d+)?(?:[/?#]\S*)?)$/iu;

/** Endings of everyday file names, a few of which are also country domains. */
const FILE_ENDING = /^(?:md|rs|sh|py|so|pl|pm|ps|js|ts|cs|rb|go|kt|hs|cc|mm|am|in|db|gz)$/iu;

/** Longer endings that are domains; every two-letter and non-Latin one counts. */
const DOMAIN_ENDING =
  /^(?:com|org|net|edu|gov|mil|int|info|biz|name|pro|app|dev|xyz|top|site|online|shop|store|tech|cloud|page|link|blog|wiki|live|news|zip|mov|bank|email|support|security|login|download|software|systems|network|digital|example|test|invalid|local|localhost|xn--[a-z\d-]+)$/iu;

const namedHost = (word: string): string | undefined => {
  const [, scheme, host, ending = "", rest = ""] = ADDRESS.exec(word) ?? [];
  if (host === undefined || scheme !== undefined) return host;
  if (rest === "" && FILE_ENDING.test(ending)) return undefined;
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
const namesAnotherHost = (label: string, host: string): boolean =>
  seen(label)
    .replace(/[*`~<>()[\]{}"'“”‘’«»,;!|]/gu, " ")
    .split(/\s+/u)
    .some((word) => {
      const named = namedHost(word.replace(/[.:?]+$/u, ""));
      return named !== undefined && hostOf(`http://${named}`) !== host;
    });

/**
 * `text` with a web link followed by its address in parentheses. Always, on every terminal, when
 * the link could mislead: its label reads as another host, the address carries a user name, or the
 * host is not plain Latin (shown in `xn--` form). Otherwise for named links when the setting asks:
 * always, or with `auto` only where the terminal cannot open a link.
 */
export function showLinkUrls(text: string, chat: ChatConfig, clickable: boolean): string {
  if (!text.includes("://")) return text;
  const asked = chat.showLinkUrl !== "never" && !(chat.showLinkUrl === "auto" && clickable);
  const defined: Record<string, string> = Object.create(null);
  for (const [, name = "", to = ""] of text.matchAll(DEFINITION)) defined[name.toLowerCase()] = to;
  return text.replace(WEB_LINK, (found: string, ...groups: (string | undefined)[]) => {
    const [fence, inline, target, referred, name] = groups;
    if (fence !== undefined) return found;
    const label = inline ?? referred;
    const named = target ?? defined[(name || referred || "").toLowerCase()];
    // Brackets that name no definition are not a link.
    if (label !== undefined && named === undefined) return found;
    const url = URL.parse(named ?? found);
    if (url === null) return found;
    const host = url.hostname.replace(/^www\./u, "");
    const foreign = host.split(".").some((part) => part.startsWith("xn--"));
    const misleading =
      foreign || (label !== undefined && (url.username !== "" || namesAnotherHost(label, host)));
    if (!misleading && (!asked || label === undefined || label === named)) return found;
    const address = misleading ? url.href : named;
    const mark = foreign && mixesScripts(url.hostname) ? ", mixed scripts" : "";
    return `${found} (${address}${mark})`;
  });
}

export function codeBlockProps(chat: ChatConfig, lineNumbers: boolean): Partial<CodeBlockProps> {
  const fill = { card: "bg-card", sunk: "bg-canvas", none: "" }[chat.codeBackground];
  const border = chat.codeBorder === "line" ? "border border-border" : "";
  const root = CODE_BLOCK_CLASSES.root.replace("bg-card", fill).replace("px-2", "px-4");
  return {
    lineNumbers,
    wrap: chat.codeWrap,
    classes: { root: `${root} ${border}`.trim() },
  };
}
