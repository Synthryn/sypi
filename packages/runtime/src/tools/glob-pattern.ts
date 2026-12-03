const regexSource = (pattern: string, braces: boolean): string => {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i] as string;
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        // `**/` is any number of folders, including none; a trailing `**` is anything below.
        if (pattern[i + 2] === "/") {
          out += "(?:[^/]+/)*";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = pattern.indexOf("]", i + 2);
      if (end === -1) out += "\\[";
      else {
        const body = pattern.slice(i + 1, end);
        const negated = body[0] === "!" || body[0] === "^";
        out += `[${negated ? "^" : ""}${(negated ? body.slice(1) : body).replace(/[\\\]^]/gu, "\\$&")}]`;
        i = end;
      }
    } else if (c === "{" && braces) {
      const end = pattern.indexOf("}", i + 1);
      if (end === -1) out += "\\{";
      else {
        const options = pattern.slice(i + 1, end).split(",");
        out += `(?:${options.map((option) => regexSource(option, false)).join("|")})`;
        i = end;
      }
    } else out += c.replace(/[.*+?^${}()|[\]\\/-]/gu, "\\$&");
  }
  return out;
};

/**
 * A glob as a regular expression over workspace-relative paths with `/` separators. `*` and `?`
 * stay inside one name, `**` crosses folders, `[a-z]` and `{a,b}` work as usual. A pattern with no
 * `/` matches names at any depth.
 */
export function globToRegExp(pattern: string): RegExp {
  const anchored = pattern.includes("/") ? pattern.replace(/^\.\//u, "") : `**/${pattern}`;
  return new RegExp(`^${regexSource(anchored, true)}$`, "u");
}
