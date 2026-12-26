import { BUILTIN_PATTERNS } from "@synthryn/sypi/sdk/redaction";
import { SEVERITIES, type Severity } from "./config.ts";

export interface Rule {
  readonly id: string;
  readonly title: string;
  readonly severity: Severity;
  readonly fix: string;
  /** Lowercase extensions (no dot) the rule applies to; undefined means every file. */
  readonly extensions?: readonly string[];
}
interface PatternRule extends Rule {
  readonly pattern: RegExp;
}

const SECRET_FIX =
  "Revoke and rotate it, remove it from the code and git history, and load it from the environment or a secret manager.";

/** The shapes SyPi already redacts from transcripts, so a leak the redactor would hide is also found. */
/** Rules that go by a value's name, so a rule that knows the key's shape is the one reported. */
const BY_NAME: readonly string[] = ["env-assignment", "named-value"];

const shared: readonly PatternRule[] = BUILTIN_PATTERNS.map((entry) => ({
  id: entry.id,
  title: entry.description,
  severity: BY_NAME.includes(entry.id) ? "medium" : "critical",
  fix: SECRET_FIX,
  pattern: entry.pattern,
}));

const own = (
  id: string,
  title: string,
  severity: Severity,
  source: string,
  flags = "gu",
): PatternRule => ({ id, title, severity, fix: SECRET_FIX, pattern: new RegExp(source, flags) });

/** Secret shapes beyond the shared redaction set. The whole match is the secret unless a `secret` group says otherwise. */
const OWN_RULES: readonly PatternRule[] = [
  own(
    "private-key",
    "Private key block",
    "critical",
    String.raw`-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----`,
  ),
  own("github-pat", "GitHub personal access token", "critical", String.raw`\bghp_[A-Za-z0-9]{30,}`),
  own(
    "openai-style-key",
    "Provider API key (sk-...)",
    "critical",
    String.raw`\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}`,
  ),
  own(
    "url-credentials",
    "Password inside a URL",
    "high",
    String.raw`[a-z][a-z0-9+.-]*://[^\s:/@'"]+:(?<secret>[^\s@/'"]{3,})@[^\s'"]+`,
  ),
  own(
    "hardcoded-password",
    "Hard-coded password literal",
    "high",
    String.raw`\b(?:password|passwd|pwd|secret|api[_-]?key|auth[_-]?token)["']?\s*[:=]\s*["'](?<secret>[^"'\s\$\{\}]{8,})["']`,
    "giu",
  ),
];

/** Most severe first, so a secret two rules both match is reported under the worse one. */
export const SECRET_RULES: readonly PatternRule[] = [...shared, ...OWN_RULES].toSorted(
  (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity),
);

const JS = ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"];
const SQL_WORDS = String.raw`\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b`;

const code = (
  id: string,
  title: string,
  severity: Severity,
  extensions: readonly string[] | undefined,
  source: string,
  fix: string,
  flags = "u",
): PatternRule => ({
  id,
  title,
  severity,
  fix,
  ...(extensions ? { extensions } : {}),
  pattern: new RegExp(source, flags),
});

const SQL_FIX =
  "Pass values as bound parameters (placeholders) instead of building the statement from strings.";
const SHELL_FIX =
  "Avoid the shell: pass the program and its arguments as a list, or validate and quote every interpolated value.";
const TLS_FIX = "Keep certificate verification on; trust a private CA explicitly instead.";
const EVAL_FIX =
  "Parse data with a real parser (JSON.parse, ast.literal_eval) and call functions directly.";

export const CODE_RULES: readonly PatternRule[] = [
  code(
    "js-eval",
    "eval() or new Function()",
    "high",
    JS,
    String.raw`(?<![\w.$])eval\s*\(|\bnew\s+Function\s*\(`,
    EVAL_FIX,
  ),
  code(
    "js-shell-string",
    "Shell command built from a string",
    "high",
    JS,
    String.raw`\b(?:exec|execSync)\s*\(\s*(?:\x60[^\x60]*\$\{|"[^"]*"\s*\+|'[^']*'\s*\+|[A-Za-z_$][\w$.]*\s*\+)`,
    SHELL_FIX,
  ),
  code(
    "js-tls-off",
    "TLS verification disabled",
    "high",
    JS,
    String.raw`rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED["']?\s*[\]=:]+\s*["']?0`,
    TLS_FIX,
  ),
  code(
    "js-sql-concat",
    "SQL built by string concatenation",
    "high",
    JS,
    String.raw`(?:query|execute|raw|run|all|get)\s*\(\s*(?:\x60[^\x60]*${SQL_WORDS}[^\x60]*\$\{|["'][^"']*${SQL_WORDS}[^"']*["']\s*\+)`,
    SQL_FIX,
    "iu",
  ),
  code(
    "py-eval",
    "eval() or exec()",
    "high",
    ["py"],
    String.raw`(?<![\w.])(?:eval|exec)\s*\(`,
    EVAL_FIX,
  ),
  code(
    "py-shell-string",
    "Shell command built from a string",
    "high",
    ["py"],
    String.raw`\bos\.(?:system|popen)\s*\(\s*(?:f["']|["'][^"']*["']\s*(?:%|\+|\.format)|[A-Za-z_][\w.]*\s*\+)|\bsubprocess\.\w+\([^)]*shell\s*=\s*True`,
    SHELL_FIX,
  ),
  code(
    "py-tls-off",
    "TLS verification disabled",
    "high",
    ["py"],
    String.raw`\bverify\s*=\s*False|ssl\._create_unverified_context|CERT_NONE`,
    TLS_FIX,
  ),
  code(
    "py-sql-concat",
    "SQL built by string formatting",
    "high",
    ["py"],
    String.raw`\.execute(?:many)?\s*\(\s*(?:f["'][^"']*${SQL_WORDS}|["'][^"']*${SQL_WORDS}[^"']*["']\s*(?:%|\+|\.format))`,
    SQL_FIX,
    "iu",
  ),
  code(
    "py-pickle",
    "Unpickling data",
    "medium",
    ["py"],
    String.raw`\bpickle\.loads?\s*\(`,
    "Only unpickle data you produced; use JSON for anything that crosses a trust boundary.",
  ),
  code(
    "go-tls-off",
    "TLS verification disabled",
    "high",
    ["go"],
    String.raw`InsecureSkipVerify\s*:\s*true`,
    TLS_FIX,
  ),
  code(
    "go-shell-string",
    "Shell command built from a string",
    "high",
    ["go"],
    String.raw`exec\.Command\(\s*"(?:sh|bash)"\s*,\s*"-c"\s*,\s*(?:fmt\.Sprintf|[A-Za-z_][\w.]*\s*\+|"[^"]*"\s*\+)`,
    SHELL_FIX,
  ),
  code(
    "go-sql-concat",
    "SQL built by string formatting",
    "high",
    ["go"],
    String.raw`\.(?:Query|Exec|QueryRow)(?:Context)?\s*\([^)]*fmt\.Sprintf\(\s*"[^"]*${SQL_WORDS}`,
    SQL_FIX,
    "iu",
  ),
  code("rb-eval", "eval()", "high", ["rb"], String.raw`(?<![\w.])eval\s*[(\s]`, EVAL_FIX),
  code(
    "rb-shell-string",
    "Shell command built from a string",
    "high",
    ["rb"],
    String.raw`\b(?:system|exec|%x)\s*\(?\s*["'][^"']*#\{`,
    SHELL_FIX,
  ),
  code("php-eval", "eval()", "high", ["php"], String.raw`\beval\s*\(`, EVAL_FIX),
  code(
    "php-shell-string",
    "Shell command built from a string",
    "high",
    ["php"],
    String.raw`\b(?:shell_exec|system|exec|passthru)\s*\(\s*(?:"[^"]*\$|[^)]*\.\s*\$)`,
    SHELL_FIX,
  ),
  code(
    "java-shell-string",
    "Shell command built from a string",
    "high",
    ["java", "kt"],
    String.raw`Runtime\.getRuntime\(\)\.exec\(\s*(?:"[^"]*"\s*\+|[A-Za-z_]\w*\s*\+)`,
    SHELL_FIX,
  ),
  code(
    "java-tls-off",
    "TLS verification disabled",
    "high",
    ["java", "kt"],
    String.raw`ALLOW_ALL_HOSTNAME_VERIFIER|TrustAllCerts|setHostnameVerifier\(\s*\([^)]*\)\s*->\s*true`,
    TLS_FIX,
  ),
  code(
    "sh-curl-pipe",
    "Remote script piped into a shell",
    "medium",
    ["sh", "bash", "zsh"],
    String.raw`\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b`,
    "Download the script, review it, verify a checksum, then run it.",
  ),
  code(
    "sh-curl-insecure",
    "TLS verification disabled",
    "high",
    ["sh", "bash", "zsh"],
    String.raw`\bcurl\b[^\n]*\s(?:-k|--insecure)\b|\bwget\b[^\n]*--no-check-certificate`,
    TLS_FIX,
  ),
];

export const extensionOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
};

export const ENTROPY_RULE: Rule = {
  id: "high-entropy-string",
  title: "Random-looking string (possible secret)",
  severity: "medium",
  fix: "If it is a credential, revoke it and load it from the environment; if not, add the file to the ignore list.",
};
