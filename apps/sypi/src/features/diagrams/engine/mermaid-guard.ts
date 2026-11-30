import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Mermaid is drawn by a headless browser, so what a diagram can make it load decides what leaks. The
 * guard is structural, not a list of bad words: the source may only use what is allowed below, and
 * the browser process itself gets no network and no way to read the user's files.
 */

const MERMAID_EMBEDS = /<\s*(?:img|image|iframe|object|embed|svg|use|link|script|style)\b/iu;

/** Every key a diagram's front matter, directive or config could use to reach CSS, HTML, fonts or loading. */
export const MERMAID_SECURE = [
  "secure",
  "securityLevel",
  "startOnLoad",
  "maxTextSize",
  "maxEdges",
  "suppressErrorRendering",
  "themeCSS",
  "themeVariables",
  "fontFamily",
  "altFontFamily",
  "fontSize",
  "dompurifyConfig",
  "htmlLabels",
  "look",
  "theme",
  "layout",
  "elk",
  "logLevel",
  "deterministicIds",
  "deterministicIDSeed",
  "arrowMarkerAbsolute",
  "markdownAutoWrap",
  "wrap",
  "lazyLoadedDiagrams",
  "loadExternalDiagramsAtStartup",
  "flowchart",
  "sequence",
  "gantt",
  "journey",
  "class",
  "state",
  "er",
  "pie",
  "requirement",
  "mindmap",
  "timeline",
  "gitGraph",
  "c4",
  "sankey",
  "xyChart",
  "quadrantChart",
  "block",
  "packet",
  "kanban",
  "architecture",
  "radar",
  "treemap",
] as const;

/** The only front-matter keys; each must be one plain `key: value` line (no config, no nesting). */
const FRONT_LINE = /^(?:title|displayMode):[ \t]*(?![|>&*!])[^\r\n]*$/u;
/** Mermaid's own front-matter recogniser. */
const FRONT_MATTER = /^-{3}\s*[\n\r](.*?)[\n\r]-{3}\s*[\n\r]+/su;
/** Shape data the way Mermaid's lexer reads it: up to the first `}` outside a double-quoted string. */
const SHAPE_DATA = /@\{((?:[^}"]|"[^"]*")*)\}/gu;
const STYLE_STATEMENT = /(?:^|[;\n\r])[^\S\r\n]*(?:classDef|linkStyle|style)\b[^\n\r]*/gu;
const CSS_FUNCTION = /([A-Za-z_-][\w-]*)\s*\(/gu;
const COLOUR_FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla"]);
const SHAPE_KEYS = new Set(["label", "shape"]);

type Parse = (text: string) => unknown;

/** Mermaid drops whole-line `%%` comments (not `%%{`) before it reads anything else; so must the guard. */
const stripComments = (source: string) => source.replace(/^\s*%%(?!\{)[^\n]+\n?/gmu, "");

async function shapeProblem(raw: string): Promise<string | undefined> {
  const source = stripComments(raw);
  const found = [...source.matchAll(SHAPE_DATA)];
  if (found.length === 0 && !source.includes("@{")) return undefined;
  if (found.length !== source.split("@{").length - 1)
    return "mermaid diagrams may not use an unterminated @{ } shape block";
  // Multi-line data is a YAML block mapping and `%%` a comment in it: neither is read like the flow map checked below.
  if (found.some(([, body]) => /[\r\n]|%%/u.test(body as string)))
    return "mermaid diagrams may not use multi-line or commented @{ } shape blocks: keep `label:` / `shape:` on one line";
  const parse: Parse = ((await import("yaml")) as { parse: Parse }).parse;
  for (const [, body] of found) {
    let data: unknown;
    try {
      data = parse(`{${body as string}}`);
    } catch {
      return "mermaid diagrams may not use an @{ } shape block that is not plain `label:` / `shape:` data";
    }
    const plain =
      typeof data === "object" &&
      data !== null &&
      !Array.isArray(data) &&
      Object.entries(data).every(
        ([name, value]) =>
          SHAPE_KEYS.has(name) && ["string", "number", "boolean"].includes(typeof value),
      );
    if (!plain)
      return "mermaid diagrams may not set anything but label and shape in @{ } blocks: img, icon and the like make the browser load their address";
  }
  return undefined;
}

function frontProblem(source: string): string | undefined {
  const text = source.replace(/^[\s\uFEFF]+/u, "");
  if (!text.startsWith("---")) return undefined;
  const front = FRONT_MATTER.exec(text);
  if (front === null)
    return "mermaid diagrams may not start with an unterminated front-matter fence";
  const lines = (front[1] as string).split(/\r\n|\r|\n/u);
  if (lines.every((line) => line.trim() === "" || FRONT_LINE.test(line))) return undefined;
  return "mermaid front matter may not hold anything but single-line `title:` and `displayMode:` entries";
}

function styleProblem(source: string): string | undefined {
  for (const [statement] of source.matchAll(STYLE_STATEMENT)) {
    if (statement.includes("\\") || /\/\*|@|&/u.test(statement))
      return "mermaid style lines may not use backslashes, comments, @ or & (CSS escapes can hide url(...))";
    for (const [, name] of statement.matchAll(CSS_FUNCTION))
      if (!COLOUR_FUNCTIONS.has((name as string).toLowerCase()))
        return `mermaid style lines may not call anything but rgb, rgba, hsl and hsla, not ${name as string}(...): the browser would load its address`;
  }
  return undefined;
}

/** Why a Mermaid source may not be rendered, or undefined. */
export async function mermaidRefusal(source: string): Promise<string | undefined> {
  if (MERMAID_EMBEDS.test(source))
    return "mermaid diagrams may not embed <img>, <svg>, <iframe> or similar: the browser would load local files";
  if (source.includes("%%{"))
    return "mermaid diagrams may not use %%{ }%% directives: they can override the renderer's settings";
  if (/@import|image-set\s*\(|url\s*\(/iu.test(source))
    return "mermaid diagrams may not use url(...), image-set(...) or @import: the browser would load their address";
  return frontProblem(source) ?? styleProblem(source) ?? (await shapeProblem(source));
}

const sbplString = (value: string) => `"${value.replace(/["\\]/gu, "\\$&")}"`;

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** Directories mermaid-cli and its browser need to read: the modules folder it lives in, node, the browser. */
export function readableRoots(
  program: string,
  node: string | undefined,
  browser: string,
): string[] {
  const target = real(program);
  const modules = target.indexOf("/node_modules/");
  const roots = [modules < 0 ? dirname(target) : target.slice(0, modules + "/node_modules".length)];
  if (node !== undefined) roots.push(dirname(dirname(real(node))));
  const cache = process.env["PUPPETEER_CACHE_DIR"];
  roots.push(cache ?? join(homedir(), ".cache", "puppeteer"));
  if (browser !== "") {
    const app = /^(.*?\.app)\//u.exec(browser);
    roots.push(app?.[1] ?? dirname(browser));
  }
  return roots.map(real);
}

/**
 * A macOS sandbox-exec profile: no network, and neither reads file contents nor writes under the places user data
 * lives, except `roots` (read) and `work` (read and write). An allow must name the same operations as the deny it overrides (a named operation beats a `*` one).
 */
export function sandboxProfile(roots: readonly string[], work: string): string {
  const hidden = [
    real(homedir()),
    "/Users",
    "/System/Volumes/Data",
    "/home",
    "/Volumes",
    "/private/tmp",
    "/private/var/folders",
  ];
  const list = (paths: readonly string[]) =>
    paths.map((path) => `(subpath ${sbplString(path)})`).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny appleevent-send)",
    '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name-prefix "com.apple.lsd."))',
    "(deny file-write*)",
    "(deny process-exec*)",
    `(allow process-exec* ${list(roots)} ${list([work])} (literal "/usr/bin/env") (literal "/bin/sh"))`,
    `(deny file-read-data file-write* ${list(hidden)})`,
    `(allow file-read-data ${list(roots)})`,
    `(allow file-read-data file-write* ${list([work])})`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/tty"))',
  ].join("\n");
}

/** Whether sandbox-exec is here (macOS only). */
export const sandboxSupported = () =>
  process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");

/** The program and arguments that run `program` under the profile. */
export const sandboxCommand = (program: string, args: readonly string[], profile: string) => ({
  program: "/usr/bin/sandbox-exec",
  args: ["-p", profile, program, ...args],
});

/** Flags that leave a browser with no way out: nothing resolves, nothing proxies anywhere, no background fetches. */
export const OFFLINE_BROWSER_ARGS = [
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--proxy-server=http://127.0.0.1:9",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-remote-fonts",
  "--disable-breakpad",
];

/**
 * The user's puppeteer file (if any) with the offline flags added. Under sandbox-exec, `--no-sandbox` replaces Chrome's
 * own sandbox and `pipe` talks to Chrome over stdio, because the outer profile denies every socket, localhost included.
 */
export function browserConfig(userFile: string, outer: boolean): Record<string, unknown> {
  let user: Record<string, unknown> = {};
  if (userFile !== "") {
    const parsed: unknown = JSON.parse(readFileSync(userFile, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("not a JSON object");
    user = parsed as Record<string, unknown>;
  }
  const args = Array.isArray(user["args"]) ? (user["args"] as unknown[]) : [];
  return {
    ...user,
    ...(outer ? { pipe: true } : {}),
    args: [...args, ...OFFLINE_BROWSER_ARGS, ...(outer ? ["--no-sandbox"] : [])],
  };
}
