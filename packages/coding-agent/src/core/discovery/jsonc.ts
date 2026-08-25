/**
 * Tolerant JSON parse for opencode.json (JSONC): strips // line comments,
 * /* block comments *​/ and trailing commas while leaving string literals
 * alone. opencode ships these files with comments and trailing commas, so a
 * plain JSON.parse would reject perfectly valid config.
 */
export function parseJsonc(input: string): unknown {
  return JSON.parse(stripJsonc(input));
}

export function stripJsonc(input: string): string {
  let out = "";
  let inString = false;
  let index = 0;
  while (index < input.length) {
    const ch = input[index];
    const next = input[index + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        index += 2;
        continue;
      }
      if (ch === '"') inString = false;
      index += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      index += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (index < input.length && input[index] !== "\n") index += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      index += 2;
      while (index < input.length && !(input[index] === "*" && input[index + 1] === "/"))
        index += 1;
      index += 2;
      continue;
    }
    if (ch === ",") {
      // A comma whose next non-space token is a closing bracket is trailing.
      let lookahead = index + 1;
      while (lookahead < input.length) {
        const lookaheadChar = input[lookahead];
        if (lookaheadChar === undefined || !/\s/.test(lookaheadChar)) break;
        lookahead += 1;
      }
      if (input[lookahead] === "}" || input[lookahead] === "]") {
        index += 1;
        continue;
      }
    }
    out += ch;
    index += 1;
  }
  return out;
}
