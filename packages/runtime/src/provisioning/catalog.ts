import { versionSatisfies } from "../plugins/manifest-values.ts";
import { parseProvisionPlan, planDigest, type ProvisionPlan } from "./plan.ts";
import type { InstalledRuntime } from "./provision.ts";

/** One pinned plan per platform key `${process.platform}-${process.arch}`. */
export interface RuntimeCatalogEntry {
  readonly platform: string;
  readonly plan: ProvisionPlan;
}

export function parseRuntimeCatalog(value: unknown): readonly RuntimeCatalogEntry[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error("Invalid runtime catalog");
  const seen = new Set<string>();
  return value.map((item: unknown) => {
    const fields = item as { platform?: unknown; plan?: unknown } | null;
    if (typeof fields?.platform !== "string" || !/^[a-z0-9]+-[a-z0-9_]+$/u.test(fields.platform))
      throw new Error("Invalid runtime catalog platform");
    const plan = parseProvisionPlan(fields.plan);
    const key = `${fields.platform}/${plan.kind}/${plan.version}`;
    if (seen.has(key)) throw new Error("Duplicate runtime catalog entry");
    seen.add(key);
    return Object.freeze({ platform: fields.platform, plan });
  });
}

const RIPGREP = "14.1.1";
const ripgrep = (platform: string, triple: string, sha256: string, size: number) => ({
  platform,
  plan: {
    kind: "ripgrep",
    version: RIPGREP,
    entry: "rg",
    steps: [
      {
        adapter: "download",
        artifact: {
          url: `https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP}/ripgrep-${RIPGREP}-${triple}.tar.gz`,
          sha256,
          size,
        },
        archive: "tgz",
        stripComponents: 1,
        path: ".",
      },
    ],
  },
});

/**
 * SyPi-owned pins; alpha cells only. Digests equal the upstream release `.sha256` files.
 * `node` is deliberately absent: plugin processes always run on the host's bundled Node.
 */
export const BUNDLED_RUNTIME_CATALOG: readonly RuntimeCatalogEntry[] = parseRuntimeCatalog([
  ripgrep(
    "darwin-arm64",
    "aarch64-apple-darwin",
    "24ad76777745fbff131c8fbc466742b011f925bfa4fffa2ded6def23b5b937be",
    1_787_248,
  ),
  ripgrep(
    "linux-x64",
    "x86_64-unknown-linux-musl",
    "4cf9f2741e6c465ffdb7c26f38056a59e2a2544b51f7cc128ef28337eeae4d8e",
    2_566_310,
  ),
]);

export interface ManagedRuntimePlan {
  /** Plans that still have to be provisioned, with the exact pins the user must approve. */
  readonly plans: readonly ProvisionPlan[];
  /** Managed requirements no catalog entry can satisfy on this platform. */
  readonly unavailable: readonly string[];
  readonly digests: readonly string[];
}

/** Choose the highest pinned version per managed requirement that is not already installed. */
export function planManagedRuntimes(
  requirements: readonly { kind: string; range: string; managed: boolean }[],
  catalog: readonly RuntimeCatalogEntry[],
  platform: string,
  installed: readonly Pick<InstalledRuntime, "kind" | "version">[],
): ManagedRuntimePlan {
  const plans: ProvisionPlan[] = [];
  const unavailable: string[] = [];
  for (const requirement of requirements) {
    // The host Node is the only Node plugin processes use; it is qualified, never provisioned.
    if (!requirement.managed || requirement.kind === "node") continue;
    if (
      installed.some(
        (runtime) =>
          runtime.kind === requirement.kind && versionSatisfies(requirement.range, runtime.version),
      )
    )
      continue;
    const candidate = catalog
      .filter(
        (entry) =>
          entry.platform === platform &&
          entry.plan.kind === requirement.kind &&
          versionSatisfies(requirement.range, entry.plan.version),
      )
      .toSorted((a, b) =>
        b.plan.version.localeCompare(a.plan.version, undefined, { numeric: true }),
      )[0];
    if (candidate) plans.push(candidate.plan);
    else unavailable.push(`${requirement.kind} ${requirement.range} on ${platform}`);
  }
  return { plans, unavailable, digests: plans.map(planDigest) };
}

/** Highest installed version per non-node kind, as the qualification input for managed runtimes. */
export function installedRuntimeVersions(
  installed: readonly Pick<InstalledRuntime, "kind" | "version">[],
): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const runtime of installed) {
    const current = versions[runtime.kind];
    if (
      runtime.kind !== "node" &&
      (current === undefined ||
        runtime.version.localeCompare(current, undefined, { numeric: true }) > 0)
    )
      versions[runtime.kind] = runtime.version;
  }
  return versions;
}

/** Absolute entry of each installed managed runtime a package declared, for its process env. */
export function managedRuntimeEnvironment(
  requirements: readonly { kind: string; range: string; managed: boolean }[],
  installed: readonly InstalledRuntime[],
): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const requirement of requirements) {
    if (!requirement.managed || requirement.kind === "node") continue;
    const match = installed
      .filter(
        (runtime) =>
          runtime.kind === requirement.kind && versionSatisfies(requirement.range, runtime.version),
      )
      .toSorted((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
    if (match) entries[requirement.kind] = match.entry;
  }
  return Object.keys(entries).length === 0
    ? {}
    : { SYPI_MANAGED_RUNTIMES: JSON.stringify(entries) };
}
