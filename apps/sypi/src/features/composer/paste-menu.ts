import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sypiHome } from "../../config/home.ts";
import type { IconId } from "../../theme/tokens.ts";

/** What a large paste can become; `chip` is the collapsed default the draft already shows. */
export type PasteChoice = "chip" | "fence" | "quote" | "file" | "raw";

export interface PasteOption {
  readonly id: PasteChoice;
  readonly title: string;
  readonly detail: string;
  readonly icon: IconId;
  /** The letter of the Alt chord that picks it. */
  readonly key: string;
}

export const PASTE_OPTIONS: readonly PasteOption[] = [
  { id: "chip", title: "Keep as chip", detail: "sent in full", icon: "box", key: "c" },
  { id: "fence", title: "Code block", detail: "fenced", icon: "tool", key: "f" },
  { id: "quote", title: "Quoted block", detail: "tagged", icon: "book", key: "q" },
  { id: "file", title: "Save to a file", detail: "@ reference", icon: "attach", key: "s" },
  { id: "raw", title: "Insert as text", detail: "no collapse", icon: "prompt", key: "r" },
];

const GUESSES: readonly (readonly [string, RegExp])[] = [
  ["json", /^\s*[[{][\s\S]*[\]}]\s*$/u],
  ["diff", /^(diff --git|--- .+\n\+\+\+ )/mu],
  ["sh", /^#!.*\b(sh|bash|zsh)\b|^\$ /u],
  ["python", /^\s*(def |class |import \w+|from \w+ import )/mu],
  ["ts", /^\s*(import .+ from |export |const \w+\s*[:=]|interface |function )/mu],
  ["rust", /^\s*(fn |use \w+::|impl |pub (fn|struct))/mu],
  ["go", /^package \w+|^func /mu],
  ["html", /^\s*<(!doctype|html|div|body)/iu],
];

/** A best guess at the language of pasted code, or empty when nothing matches. */
export function guessLanguage(text: string): string {
  return GUESSES.find(([, pattern]) => pattern.test(text))?.[0] ?? "";
}

const lineCount = (text: string): number => text.split("\n").length;

/** The text as a Markdown code block, its fence longer than any run of backticks inside. */
export function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/gu) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${guessLanguage(text)}\n${text.replace(/\n+$/u, "")}\n${fence}`;
}

/** The text in a tag that marks it as one pasted attachment rather than the person's own words. */
export function quoted(text: string): string {
  return `<pasted-text lines="${lineCount(text)}">\n${text.replace(/\n+$/u, "")}\n</pasted-text>`;
}

/** The session's scratch folder: pasted files land here, never in the workspace. */
export function scratchFolder(sessionId: string, home: string = sypiHome()): string {
  return join(home, "scratch", sessionId.replace(/[^\w.-]/gu, "_") || "session");
}

/** Writes the paste into the session's scratch folder, named after its content; returns the `@` reference. */
export async function saveToScratch(
  text: string,
  sessionId: string,
  home: string = sypiHome(),
): Promise<string> {
  const folder = scratchFolder(sessionId, home);
  await mkdir(folder, { recursive: true });
  const name = `paste-${createHash("sha256").update(text).digest("hex").slice(0, 10)}.txt`;
  const file = join(folder, name);
  await writeFile(file, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  return `@${file}`;
}

/** What replaces the chip for `choice`; `chip` keeps it and `raw` puts the text back as typed. */
export async function pasteReplacement(
  choice: PasteChoice,
  text: string,
  sessionId: string,
  home?: string,
): Promise<string | undefined> {
  switch (choice) {
    case "chip":
      return undefined;
    case "raw":
      return text;
    case "fence":
      return fenced(text);
    case "quote":
      return quoted(text);
    case "file":
      return saveToScratch(text, sessionId, home);
  }
}
