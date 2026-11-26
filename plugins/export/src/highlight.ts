export const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const KEYWORDS = new Set(
  (
    "abstract as async await break case catch class const continue def default defer del do elif else enum " +
    "except export extends false fi final finally fn for from func function go if impl import in interface is " +
    "let lambda loop match mod module new nil none not null of or package pass private protected pub public " +
    "raise return self static struct super switch then this throw true try type typeof undefined use var " +
    "void where while with yield"
  ).split(" "),
);
const HASH_COMMENTS =
  /^(?:py|python|sh|bash|zsh|shell|yaml|yml|toml|rb|ruby|dockerfile|makefile|conf|ini)$/u;
const SLASH_COMMENT = String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`;
const STRING = String.raw`"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|` + "`(?:\\\\.|[^`\\\\])*`?";
const REST = String.raw`|(\b\d[\d_.]*(?:e[+-]?\d+)?\b)|([A-Za-z_$][\w$]*)`;
const WITH_HASH = new RegExp(`(${SLASH_COMMENT}|#[^\\n]*)|(${STRING})${REST}`, "gu");
const WITHOUT_HASH = new RegExp(`(${SLASH_COMMENT})|(${STRING})${REST}`, "gu");

const span = (kind: string, value: string): string =>
  `<span class="t-${kind}">${escapeHtml(value)}</span>`;

function highlightDiff(code: string): string {
  return code
    .split("\n")
    .map((line) => {
      const kind = line.startsWith("@@")
        ? "hunk"
        : line.startsWith("+")
          ? "add"
          : line.startsWith("-")
            ? "del"
            : "ctx";
      return `<span class="d-${kind}">${escapeHtml(line)}</span>`;
    })
    .join("\n");
}

/** Escaped HTML for `code` with token spans (comments, strings, numbers, keywords); diffs colour their lines. */
export function highlight(code: string, language: string): string {
  const lang = language.toLowerCase();
  if (lang === "diff" || lang === "patch") return highlightDiff(code);
  const pattern = HASH_COMMENTS.test(lang) ? WITH_HASH : WITHOUT_HASH;
  let out = "";
  let last = 0;
  for (const match of code.matchAll(pattern)) {
    out += escapeHtml(code.slice(last, match.index));
    last = match.index + match[0].length;
    const [all, comment, string, number, word] = match;
    if (comment !== undefined) out += span("comment", all);
    else if (string !== undefined) out += span("string", all);
    else if (number !== undefined) out += span("number", all);
    else if (word !== undefined && KEYWORDS.has(word)) out += span("keyword", all);
    else out += escapeHtml(all);
  }
  return out + escapeHtml(code.slice(last));
}
