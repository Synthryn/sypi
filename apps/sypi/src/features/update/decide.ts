/** Where releases are published; the update check asks this one server, and only for its tag list. */
export const RELEASE_HOST = "git.jarodschupp.com";
export const TAGS_URL = `https://${RELEASE_HOST}/api/v1/repos/Synthryn/sypi/tags?limit=50`;
export const RELEASES_URL = `https://${RELEASE_HOST}/Synthryn/sypi/releases`;
/** SyPi is built from a checkout (see the README), so an upgrade is a pull and a rebuild there. */
export const UPGRADE_COMMAND = "git pull && pnpm install --frozen-lockfile && pnpm run build";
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

/** The newest tag for the channel: stable takes only tags without a pre-release part, beta takes every version tag. */
export function newestTag(tags: readonly string[], channel: "stable" | "beta"): string | undefined {
  let best: string | undefined;
  for (const tag of tags) {
    const parsed = parse(tag);
    if (parsed === undefined || (channel === "stable" && parsed.pre.length > 0)) continue;
    if (best === undefined || compareVersions(tag, best) === 1) best = tag;
  }
  return best;
}

/** The tags the server's answer lists; anything else is no answer. */
export function tagNames(body: unknown): string[] {
  if (!Array.isArray(body)) return [];
  return body.flatMap((entry: unknown) =>
    typeof entry === "object" &&
    entry !== null &&
    typeof (entry as { name?: unknown }).name === "string"
      ? [(entry as { name: string }).name]
      : [],
  );
}

export const releaseUrl = (tag: string): string => `${RELEASES_URL}/tag/${encodeURIComponent(tag)}`;

/** Whether the daily version check is due. */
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
