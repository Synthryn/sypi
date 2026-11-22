const SECRET_NAME =
  "[\\w.-]*(?:secret|token|passw(?:or)?d|api[_-]?key|authorization|credential|private[_-]?key)[\\w.-]*";
/** `name: value`, `name=value` and JSON `"name": "value"` where the name looks secret. */
const ASSIGNED = new RegExp(
  `(["']?${SECRET_NAME}["']?\\s*[:=]\\s*)((?:Bearer|Basic)\\s+[^\\s,;}]+|"[^"]*"|'[^']*'|[^\\s,;}]+)`,
  "giu",
);
const BEARER = /\b(Bearer\s+)[\w.~+/=-]{8,}/giu;
/** Provider-style key prefixes, wherever they appear. */
const KEY_SHAPED = /\b(?:sk|pk|ghp|gho|xox[abp])[-_][\w-]{16,}/gu;

/** The text with the value of every secret-looking argument replaced by `mask`. */
export function redact(text: string, mask: string): string {
  return text
    .replace(ASSIGNED, (_, name: string) => `${name}${mask}`)
    .replace(BEARER, (_, prefix: string) => `${prefix}${mask}`)
    .replace(KEY_SHAPED, mask);
}
