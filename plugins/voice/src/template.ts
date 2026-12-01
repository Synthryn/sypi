/**
 * Command templates are split into words first and filled after, so a value with spaces or quotes
 * stays one argument and nothing is ever handed to a shell.
 */
export function words(template: string): string[] {
  const found: string[] = [];
  let word = "";
  let open = false;
  let quote: string | undefined;
  for (const char of template) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      open = true;
    } else if (/\s/u.test(char)) {
      if (open || word !== "") found.push(word);
      word = "";
      open = false;
    } else word += char;
  }
  if (quote !== undefined) throw new Error("the command template has an unclosed quote");
  if (open || word !== "") found.push(word);
  return found;
}

/**
 * Fills `{name}` in every word. A word that is only an unset placeholder is dropped together with
 * the `-option` right before it; one that mixes text with an unset placeholder keeps the text.
 */
export function fill(
  tokens: readonly string[],
  values: Readonly<Record<string, string | undefined>>,
): string[] {
  const out: string[] = [];
  for (const token of tokens) {
    const sole = /^\{(\w+)\}$/u.exec(token);
    if (sole?.[1] !== undefined && values[sole[1]] === undefined) {
      if (out.at(-1)?.startsWith("-")) out.pop();
      continue;
    }
    out.push(token.replace(/\{(\w+)\}/gu, (_, name: string) => values[name] ?? ""));
  }
  return out;
}

/** Names a template uses, so the settings check can refuse a typo before anything runs. */
export const placeholders = (tokens: readonly string[]): string[] =>
  tokens.flatMap((token) => [...token.matchAll(/\{(\w+)\}/gu)].map((match) => match[1] ?? ""));
