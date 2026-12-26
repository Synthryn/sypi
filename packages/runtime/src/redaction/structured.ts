import { stripVTControlCharacters } from "node:util";

/** Hides the secret part of a match; `secret` is exactly the text being hidden. */
export type Mask = (secret: string) => string;

export const DEFAULT_MASK = "[redacted]";
/** Header, cookie and parameter names whose value is a credential whatever it looks like. */
export const SECRET_NAME =
  /auth|cookie|token|secret|api[-_]?key|password|passwd|session|csrf|xsrf|signature/iu;
// A sign-in code or a signature in an address; a template (`?code=${x}`) is not one.
const ADDRESS_PARAMETER =
  /([?&#](?:code|(?:[\w.~%-]*[_-])?(?:sig|signature))=)(?![${[])[^&#\s"'<>]+/giu;

const PRIVATE_KEY =
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/gu;
const VALUE = String.raw`(?:"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|[^\s,;&"']+)`;
// Any scheme word (Basic, Bearer, Digest…) goes with the credential after it; spaces only, so a bare
// scheme at the end of a line never pulls in the next line.
const AUTHORIZATION = new RegExp(
  String.raw`\b(authorization)\b(["']?\s*[:=]\s*)(?:[A-Za-z][\w.+-]*[ \t]+(?=[^\s,;&]))?${VALUE}`,
  "giu",
);
const ASSIGNED = new RegExp(
  String.raw`\b((?:[a-z][a-z0-9]*[_-])*(?:api[_-]?key|password|passwd|secret|credential|credentials|token))\b(["']?\s*[:=]\s*)${VALUE}`,
  "giu",
);
const FLAG = new RegExp(
  String.raw`((?:--|/)(?:access[-_]token|api[-_]key|api[-_]token|auth(?:[-_]token)?|authorization|bearer|client[-_]secret|credential|credentials|oauth2[-_]bearer|password(?:[-_]file)?|passwd|private[-_]key|refresh[-_]token|secret|token(?:[-_]file)?)(?:=\s*|\s+))${VALUE}`,
  "giu",
);
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu;
const CREDENTIAL_SHAPE = /^[A-Za-z0-9._~+/=$-]+$/u;

/** Credential-looking: a known key shape, a JWT, or a long unbroken run mixing letters and digits. */
function looksSecret(raw: string): boolean {
  const value = raw.replace(/^["']|["']$/gu, "");
  for (const shape of [KEY_PREFIXES, JWT, LONG_HEX]) {
    shape.lastIndex = 0;
    if (shape.test(value)) return true;
  }
  return (
    value.length >= 12 &&
    CREDENTIAL_SHAPE.test(value) &&
    /\d/u.test(value) &&
    /[A-Za-z]/u.test(value)
  );
}
// Userinfo cannot hold an unencoded `/`, `?` or `#`, so `host:port/users/@me` is a path, not a password.
const URL_CREDENTIAL = /\b([A-Za-z][A-Za-z0-9+.-]*:\/\/[^:/@\s]+:)[^@\s/?#]+@/giu;
const KEY_PREFIXES =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[A-Za-z0-9_-]{20,})\b/gu;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu;
const LONG_HEX = /\b[A-Fa-f0-9]{48,}\b/gu;

/**
 * The structural pass: private keys, `Authorization`, secret-named assignments and flags, bearer
 * tokens, URL credentials, `code` and signature parameters and the best-known key shapes. With `preserveLines` every replacement
 * keeps the line count of what it hides, so diffs stay aligned.
 */
export function redactStructured(
  input: string,
  options: { readonly preserveLines?: boolean; readonly mask?: Mask } = {},
): { readonly value: string; readonly changed: boolean } {
  const { preserveLines = false, mask = () => DEFAULT_MASK } = options;
  let changed = false;
  /** `keep` stays, the text between `keep` and `tail` is hidden; `shown` replaces `keep` when given. */
  const hide = (match: string, keep = "", tail = "", shown = keep): string => {
    changed = true;
    const masked = shown + mask(match.slice(keep.length, match.length - tail.length)) + tail;
    return preserveLines
      ? masked.replace(/\n/gu, "") + (match.match(/\n/gu)?.join("") ?? "")
      : masked;
  };

  let value = input.replace(PRIVATE_KEY, (match) => {
    changed = true;
    return preserveLines
      ? match
          .split("\n")
          .map((line) => mask(line))
          .join("\n")
      : mask(match);
  });
  for (const pattern of [AUTHORIZATION, ASSIGNED]) {
    value = value.replace(pattern, (match, key: string, separator: string) =>
      hide(match, key + separator),
    );
  }
  value = value.replace(FLAG, (match, prefix: string) => hide(match, prefix));
  value = value.replace(BEARER, (match) => {
    const prefix = /^Bearer\s+/iu.exec(match)?.[0] ?? "";
    return looksSecret(match.slice(prefix.length)) ? hide(match, prefix, "", "Bearer ") : match;
  });
  value = value.replace(URL_CREDENTIAL, (match, prefix: string) => hide(match, prefix, "@"));
  value = value.replace(ADDRESS_PARAMETER, (match, prefix: string) => hide(match, prefix));
  for (const pattern of [KEY_PREFIXES, JWT, LONG_HEX])
    value = value.replace(pattern, (match) => hide(match));
  return { value, changed };
}

// Every control character but tab and line feed.
const HIDDEN_CONTROLS = /[^\P{Cc}\t\n]/gu;

/**
 * `redact(value)`, or, when a secret only shows once terminal escapes and control characters are
 * gone (they split it, and whoever displays the text may drop them), the redaction of that text.
 */
export function redactJoined(value: string, redact: (text: string) => string): string {
  const plain = stripVTControlCharacters(value).replace(HIDDEN_CONTROLS, "");
  if (plain !== value) {
    const joined = redact(plain);
    if (joined !== plain) return joined;
  }
  return redact(value);
}
