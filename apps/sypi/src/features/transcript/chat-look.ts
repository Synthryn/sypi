import { CODE_BLOCK_CLASSES, type CodeBlockProps, type MarkdownProps } from "sytui";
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
      chat.headingStyle === "accent" && chat.markdownColors ? "text-accent" : "text-foreground";
    for (const heading of HEADINGS) classes[heading] = `text-base font-bold ${tone}`;
  }
  if (!chat.markdownColors) {
    classes["inlineCode"] = "font-mono rounded-block px-1";
    classes["link"] = "underline";
  }
  return classes;
}

/** A named web link: what to leave alone (code spans) or the label and address. */
const NAMED_LINK = /(`+)[^`]*?\1|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/gu;

/**
 * `text` with each named web link followed by its address in parentheses when the setting asks:
 * always, or with `auto` only where terminal hyperlinks are off and a link could not be clicked.
 */
export function showLinkUrls(text: string, chat: ChatConfig, hyperlinks: boolean | "auto"): string {
  if (chat.showLinkUrl === "never" || (chat.showLinkUrl === "auto" && hyperlinks !== false))
    return text;
  return text.replace(NAMED_LINK, (found: string, _fence, label?: string, url?: string) =>
    url === undefined || label === url ? found : `${found} (${url})`,
  );
}

/** Fenced-code props for the border, background and wrapping settings. */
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
