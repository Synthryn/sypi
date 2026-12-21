import { grammarOf, type GrammarStore } from "./grammars.ts";
import { bracketBreak, SCANNED } from "./scan.ts";
import { parses } from "./tree.ts";
import { hasTypescript, syntaxProblems } from "./ts-client.ts";

/** One place the text stops being valid: one-based, inclusive lines. */
export interface Break {
  line: number;
  endLine: number;
}

/**
 * The syntax breaks of `text`, or undefined for a language nothing here can check. TypeScript and
 * JavaScript use the native compiler's parser; others use their tree-sitter grammar when it is
 * already cached (never downloaded here: nobody is asked in the middle of an edit) and otherwise the
 * bracket scanner, which finds only unbalanced brackets.
 */
export async function syntaxBreaks(
  language: string,
  file: string,
  text: string,
  store: GrammarStore,
): Promise<Break[] | undefined> {
  if (language === "typescript" || language === "javascript") {
    // Nothing here can check TypeScript until the compiler is downloaded.
    if (!hasTypescript()) return undefined;
    return syntaxProblems(file, text).map(({ line, endLine }) => ({ line, endLine }));
  }
  if (grammarOf(language)) {
    try {
      const { errorRanges } = await parses(language, text, store);
      return errorRanges.map(({ startLine, endLine }) => ({
        line: startLine,
        endLine,
      }));
    } catch {
      // The grammar is not cached or the runtime is missing: the scanner, where the language has one.
    }
  }
  if (!(language in SCANNED)) return undefined;
  const line = bracketBreak(language, text);
  return line === undefined ? [] : [{ line, endLine: line }];
}
