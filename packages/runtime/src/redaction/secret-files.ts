import type { Mask } from "./structured.ts";

/** Files whose every value is a secret, however the value looks: environment and login files. */
export const DEFAULT_SECRET_FILES: readonly string[] = [
  ".env*",
  "*.env",
  ".netrc",
  "_netrc",
  ".npmrc",
  ".pypirc",
  ".docker/config.json",
  ".kube/config",
];

const compiled = new Map<string, RegExp>();

/** `*` is any run inside one folder, `**` crosses folders, `?` one character; no slash means any folder. */
function globPattern(glob: string): RegExp {
  let known = compiled.get(glob);
  if (known === undefined) {
    const body = glob.replace(/\*\*|[*?]|[.+^${}()|[\]\\]/gu, (token) =>
      token === "**" ? ".*" : token === "*" ? "[^/]*" : token === "?" ? "[^/]" : `\\${token}`,
    );
    known = new RegExp(`(^|/)${body}$`, "iu");
    compiled.set(glob, known);
  }
  return known;
}

/** Whether `path` matches one of the secret-file globs. */
export function isSecretFile(path: string, globs: readonly string[]): boolean {
  const normal = path.replaceAll("\\", "/");
  return globs.some((glob) => glob !== "" && globPattern(glob).test(normal));
}

const HEADER = /^(--- |\+\+\+ |@@ |diff --git |index )/u;
const ASSIGNMENT = /^(\s*(?:export\s+)?["']?[A-Za-z_][\w.-]*["']?\s*[=:]\s*)(.*)$/u;

function maskLine(line: string, mask: Mask): string {
  if (!/[\p{L}\p{N}]/u.test(line)) return line;
  const assignment = ASSIGNMENT.exec(line);
  if (assignment === null) return line.trimStart().startsWith("#") ? line : mask(line);
  const [, key = "", value = ""] = assignment;
  return value === "" ? line : `${key}${mask(value)}`;
}

/**
 * The text of a secret file with every value masked: keys, comments and structure stay, so a
 * neighbouring line of a change never shows a value. A line that is no assignment (a certificate
 * body, a continued value) is masked whole. `patch` text keeps its `+`/`-`/space markers and headers.
 */
export function maskSecretLines(text: string, mask: Mask, patch: boolean): string {
  return text
    .split("\n")
    .map((line) => {
      if (!patch) return maskLine(line, mask);
      if (HEADER.test(line) || line === "") return line;
      return `${line.slice(0, 1)}${maskLine(line.slice(1), mask)}`;
    })
    .join("\n");
}
