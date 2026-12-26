import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

/** The one request the update check makes: the npm registry's dist-tags for SyPi. */
export const DIST_TAGS_URL = "https://registry.npmjs.org/-/package/@synthryn/sypi/dist-tags";
const RELEASES_URL = "https://github.com/Synthryn/sypi/releases";

export type DistTag = "latest" | "next";

/** A nightly (`….next.<date>` or `…-next.<date>`) follows `next`; every other build follows `latest`. */
export const distTag = (version: string): DistTag =>
  /[.-]next\./u.test(version) ? "next" : "latest";

/** The version the registry's answer names for `tag`; anything else is no answer. */
export function taggedVersion(body: unknown, tag: DistTag): string | undefined {
  const found =
    typeof body === "object" && body !== null ? (body as Record<string, unknown>)[tag] : 0;
  return typeof found === "string" ? found : undefined;
}

export interface Upgrade {
  /** Absent when the install method is not clear: only the release page is shown. */
  readonly command: string | undefined;
  /** A source checkout upgrades from inside itself; a package manager runs anywhere. */
  readonly checkout: boolean;
}

const PACKAGE = "@synthryn/sypi";
/** Package managers that keep their global installs under a folder of their own. */
const MANAGERS = [
  ["/.volta/", "volta install"],
  ["/.bun/install/global/", "bun add -g"],
  ["/pnpm/global/", "pnpm add -g"],
  ["/yarn/global/", "yarn global add"],
] as const;
/** Where npm installs globally without being told. */
const NPM_PREFIXES = new Set(["/usr", "/usr/local", "/opt/homebrew"]);

const installed = (command: string | undefined): Upgrade => ({ command, checkout: false });

/** How to upgrade the copy of SyPi that the file `path` belongs to, told from where it is installed. */
export function upgradeCommand(
  tag: DistTag,
  path: string = fileURLToPath(import.meta.url),
  userHome: string = homedir(),
): Upgrade {
  const at = path.replaceAll("\\", "/");
  const home = userHome.replaceAll("\\", "/");
  if (at.includes("/Cellar/sypi/")) return installed("brew upgrade sypi");
  if (!at.includes("/node_modules/"))
    return {
      command: "git pull && pnpm install --frozen-lockfile && pnpm run build",
      checkout: true,
    };
  const target = `${PACKAGE}@${tag}`;
  const manager = MANAGERS.find(([folder]) => at.includes(folder));
  if (manager !== undefined) return installed(`${manager[1]} ${target}`);
  if (at.includes("/AppData/Roaming/npm/node_modules/")) return installed(`npm i -g ${target}`);
  const end = at.indexOf(`/lib/node_modules/${PACKAGE}/`);
  // The npx cache, a project's own dependency and anything unknown have no prefix to name.
  if (end < 0 || at.includes("/_npx/")) return installed(undefined);
  const prefix = at.slice(0, end);
  if (NPM_PREFIXES.has(prefix)) return installed(`npm i -g ${target}`);
  const named = prefix.startsWith(`${home}/`) ? `~${prefix.slice(home.length)}` : prefix;
  // The command goes to a shell, so a prefix that would need quoting is not offered.
  if (!/^~?[\w./@+-]*$/u.test(named)) return installed(undefined);
  return installed(`npm i -g --prefix ${named} ${target}`);
}
export const DAY_MS = 24 * 60 * 60 * 1000;

const parse = (tag: string): { core: number[]; pre: string[] } | undefined => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/u.exec(tag.trim());
  if (match === null) return undefined;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4]?.split(".") ?? [],
  };
};

/** Semantic-version order; a build with a pre-release part sorts below the same numbers without. `undefined` when either is not a version. */
export function compareVersions(a: string, b: string): number | undefined {
  const x = parse(a);
  const y = parse(b);
  if (x === undefined || y === undefined) return undefined;
  for (let i = 0; i < 3; i++) {
    const diff = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (x.pre.length === 0 || y.pre.length === 0) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const numeric = /^\d+$/u.test(p) && /^\d+$/u.test(q);
    const diff = numeric ? Number(p) - Number(q) : p < q ? -1 : p > q ? 1 : 0;
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/** The release notes of a version. Nightlies have no release of their own. */
export const releaseUrl = (version: string): string =>
  distTag(version) === "next"
    ? RELEASES_URL
    : `${RELEASES_URL}/tag/v${encodeURIComponent(version)}`;

export function checkDue(input: {
  readonly enabled: boolean;
  readonly offline: boolean;
  readonly lastCheck: number;
  readonly now: number;
}): boolean {
  return input.enabled && !input.offline && !(input.now - input.lastCheck < DAY_MS);
}

/**
 * What the start does about release notes: nothing, remember the version (a first run, or the
 * notice is off), or show the notice for the version that now runs. The notice never repeats for
 * one version, and a downgrade counts as a change too.
 */
export function changelogStep(input: {
  readonly mode: "off" | "once";
  readonly lastVersion: string;
  readonly installed: string;
}): "none" | "remember" | "show" {
  if (input.installed === "unknown" || input.lastVersion === input.installed) return "none";
  return input.mode === "once" && input.lastVersion !== "" ? "show" : "remember";
}
