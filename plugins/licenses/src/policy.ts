import type { Action, Configuration } from "./config.ts";
import type { Expr } from "./spdx.ts";
import type { Package } from "./types.ts";

export const STATUSES = ["ok", "copyleft", "unknown", "denied"] as const;
export type Status = (typeof STATUSES)[number];
const RANK: Readonly<Record<Status, number>> = { ok: 0, copyleft: 1, unknown: 2, denied: 3 };

export interface Verdict {
  readonly status: Status;
  readonly why: string;
}
export interface Judged extends Package {
  readonly status: Status;
  readonly why: string;
}

/** `GPL-*` style match: case-insensitive, `*` stands for any text. */
export function matches(pattern: string, text: string): boolean {
  const escaped = pattern.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "iu").test(text);
}
const any = (patterns: readonly string[], text: string) =>
  patterns.some((pattern) => matches(pattern, text));

/** A license the policy neither allows nor denies outright: the configured action decides. */
const acted = (action: Action, status: Status, why: string): Verdict =>
  action === "allow"
    ? { status: "ok", why: "" }
    : { status: action === "deny" ? "denied" : status, why };

/** One license id against the policy. Deny beats allow beats unknown beats copyleft. */
function judgeId(id: string, known: boolean, config: Configuration): Verdict {
  // `GPL-2.0-only WITH Classpath-exception-2.0` is judged as its base license, or by its full text if listed.
  const base = id.split(" ")[0] ?? id;
  const listed = (patterns: readonly string[]) => any(patterns, id) || any(patterns, base);
  if (listed(config.deny)) return { status: "denied", why: `${id} is on the deny list` };
  if (listed(config.allow)) return { status: "ok", why: `${id} is on the allow list` };
  if (!known)
    return acted(config.unknownAction, "unknown", `${id} is not a license SyPi recognizes`);
  if (config.allow.length > 0) return { status: "denied", why: `${id} is not on the allow list` };
  if (any(config.copyleftLicenses, base))
    return acted(config.copyleftAction, "copyleft", `${id} is copyleft`);
  return { status: "ok", why: "" };
}

/** AND needs every part acceptable (the worst counts); OR needs one (the best counts). */
export function judge(tree: Expr | undefined, config: Configuration): Verdict {
  if (tree === undefined)
    return config.unknownAction === "allow"
      ? { status: "ok", why: "" }
      : {
          status: config.unknownAction === "deny" ? "denied" : "unknown",
          why: "no license found",
        };
  if (tree.op === "id") return judgeId(tree.id, tree.known, config);
  const verdicts = tree.items.map((item) => judge(item, config));
  const pick = tree.op === "and" ? 1 : -1;
  return verdicts.reduce((best, next) =>
    (RANK[next.status] - RANK[best.status]) * pick > 0 ? next : best,
  );
}

const exempt = (pkg: Package, config: Configuration) =>
  config.exceptions.some(
    (pattern) => matches(pattern, pkg.name) || matches(pattern, `${pkg.name}@${pkg.version}`),
  );

/** Every package with its verdict. */
export function evaluate(packages: readonly Package[], config: Configuration): Judged[] {
  return packages.map((pkg) => {
    const verdict = exempt(pkg, config)
      ? ({ status: "ok", why: "exception" } as const)
      : judge(pkg.tree, config);
    return { ...pkg, ...verdict };
  });
}

export const worse = (a: Status, b: Status): Status => (RANK[b] > RANK[a] ? b : a);
export const severity = (status: Status): number => RANK[status];
