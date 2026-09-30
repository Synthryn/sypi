/** Internal typed inputs only; this is not a persisted or wire manifest format. */
export interface PluginIdentity {
  readonly namespace: string;
  readonly id: string;
  readonly version: string;
  readonly digest: string;
}

export type PluginContribution =
  | { readonly status: "measured" | "estimated"; readonly value: number }
  | { readonly status: "unknown" };

export interface PluginImpactManifest {
  readonly identity: PluginIdentity;
  readonly dependencies: readonly PluginIdentity[];
  readonly commands: readonly string[];
  readonly contextBytes: PluginContribution;
  readonly tokens: PluginContribution;
}

export interface StaticPluginImpactInput {
  readonly manifests: readonly PluginImpactManifest[];
  /** Explicit saved or draft request; installation receipts are separate and not consumed. */
  readonly requested: readonly PluginIdentity[];
}

export interface PluginContributionSummary {
  readonly completeness: "complete" | "incomplete";
  readonly measuredSubtotal: number;
  readonly estimatedSubtotal: number;
  readonly unknownPlugins: readonly PluginIdentity[];
}

export interface StaticPluginImpact {
  readonly kind: "static-requested-impact";
  readonly requested: readonly PluginIdentity[];
  readonly plugins: readonly {
    readonly identity: PluginIdentity;
    readonly dependencies: readonly PluginIdentity[];
    /** Qualified IDs disclose names; they do not register or authorize commands. */
    readonly commandIds: readonly string[];
    readonly contextBytes: PluginContribution;
    readonly tokens: PluginContribution;
  }[];
  readonly contextBytes: PluginContributionSummary;
  readonly tokens: PluginContributionSummary;
}

export type PluginImpactRejectionReason =
  | "invalid-metadata"
  | "limit-exceeded"
  | "duplicate-plugin-identity"
  | "conflicting-plugin-identity"
  | "identity-mismatch"
  | "missing-plugin"
  | "duplicate-command-id"
  | "dependency-cycle"
  | "unsafe-contribution-total";

export type StaticPluginImpactResult =
  | { readonly status: "projected"; readonly impact: StaticPluginImpact }
  | { readonly status: "rejected"; readonly reason: PluginImpactRejectionReason };

const MAX_PLUGINS = 256;
const MAX_DEPENDENCIES = 1_024;
const MAX_COMMANDS = 4_096;
const MAX_ID_LENGTH = 256;

function validText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_ID_LENGTH;
}

function validIdentity(value: unknown): value is PluginIdentity {
  if (value === null || typeof value !== "object") return false;
  const identity = value as Partial<PluginIdentity>;
  return (
    validText(identity.namespace) &&
    validText(identity.id) &&
    validText(identity.version) &&
    validText(identity.digest)
  );
}

function validContribution(value: unknown): value is PluginContribution {
  if (value === null || typeof value !== "object") return false;
  const contribution = value as Partial<PluginContribution>;
  if (contribution.status === "unknown") return true;
  return (
    (contribution.status === "measured" || contribution.status === "estimated") &&
    typeof contribution.value === "number" &&
    Number.isSafeInteger(contribution.value) &&
    contribution.value >= 0
  );
}

function logicalKey(identity: PluginIdentity): string {
  return JSON.stringify([identity.namespace, identity.id]);
}

function exactKey(identity: PluginIdentity): string {
  return JSON.stringify([identity.namespace, identity.id, identity.version, identity.digest]);
}

function copyIdentity(identity: PluginIdentity): PluginIdentity {
  return {
    namespace: identity.namespace,
    id: identity.id,
    version: identity.version,
    digest: identity.digest,
  };
}

function compareIdentity(left: PluginIdentity, right: PluginIdentity): number {
  const leftKey = logicalKey(left);
  const rightKey = logicalKey(right);
  if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1;
  const leftExactKey = exactKey(left);
  const rightExactKey = exactKey(right);
  return leftExactKey < rightExactKey ? -1 : leftExactKey > rightExactKey ? 1 : 0;
}

function summarize(
  manifests: readonly PluginImpactManifest[],
  field: "contextBytes" | "tokens",
): PluginContributionSummary | undefined {
  let measuredSubtotal = 0;
  let estimatedSubtotal = 0;
  const unknownPlugins: PluginIdentity[] = [];

  for (const manifest of manifests) {
    const contribution = manifest[field];
    if (contribution.status === "unknown") {
      unknownPlugins.push(copyIdentity(manifest.identity));
      continue;
    }

    if (contribution.status === "measured") measuredSubtotal += contribution.value;
    else estimatedSubtotal += contribution.value;
    if (!Number.isSafeInteger(measuredSubtotal) || !Number.isSafeInteger(estimatedSubtotal)) {
      return undefined;
    }
  }

  return {
    completeness: unknownPlugins.length === 0 ? "complete" : "incomplete",
    measuredSubtotal,
    estimatedSubtotal,
    unknownPlugins,
  };
}

/** Compute a bounded, pure disclosure projection; never loads code or grants authority. */
export function projectStaticPluginImpact(
  input: StaticPluginImpactInput,
): StaticPluginImpactResult {
  if (
    input === null ||
    typeof input !== "object" ||
    !Array.isArray(input.manifests) ||
    !Array.isArray(input.requested)
  ) {
    return { status: "rejected", reason: "invalid-metadata" };
  }
  if (input.manifests.length > MAX_PLUGINS || input.requested.length > MAX_PLUGINS) {
    return { status: "rejected", reason: "limit-exceeded" };
  }

  const byIdentity = new Map<string, PluginImpactManifest>();
  let dependencyCount = 0;
  let commandCount = 0;
  for (const manifest of input.manifests) {
    if (
      manifest === null ||
      typeof manifest !== "object" ||
      !validIdentity(manifest.identity) ||
      !Array.isArray(manifest.dependencies) ||
      !Array.isArray(manifest.commands) ||
      !validContribution(manifest.contextBytes) ||
      !validContribution(manifest.tokens)
    ) {
      return { status: "rejected", reason: "invalid-metadata" };
    }
    dependencyCount += manifest.dependencies.length;
    commandCount += manifest.commands.length;
    if (dependencyCount > MAX_DEPENDENCIES || commandCount > MAX_COMMANDS) {
      return { status: "rejected", reason: "limit-exceeded" };
    }

    const key = logicalKey(manifest.identity);
    const previous = byIdentity.get(key);
    if (previous !== undefined) {
      return {
        status: "rejected",
        reason:
          exactKey(previous.identity) === exactKey(manifest.identity)
            ? "duplicate-plugin-identity"
            : "conflicting-plugin-identity",
      };
    }
    byIdentity.set(key, manifest);

    const commandIds = new Set<string>();
    for (const command of manifest.commands) {
      if (!validText(command)) return { status: "rejected", reason: "invalid-metadata" };
      const qualifiedId = JSON.stringify([
        manifest.identity.namespace,
        manifest.identity.id,
        command,
      ]);
      if (commandIds.has(qualifiedId)) {
        return { status: "rejected", reason: "duplicate-command-id" };
      }
      commandIds.add(qualifiedId);
    }
  }

  const state = new Map<string, "visiting" | "visited">();
  const closure: PluginImpactManifest[] = [];
  let failure: PluginImpactRejectionReason | undefined;
  const visit = (identity: PluginIdentity): boolean => {
    if (!validIdentity(identity)) {
      failure = "invalid-metadata";
      return false;
    }
    const key = logicalKey(identity);
    const manifest = byIdentity.get(key);
    if (manifest === undefined) {
      failure = "missing-plugin";
      return false;
    }
    if (exactKey(manifest.identity) !== exactKey(identity)) {
      failure = "identity-mismatch";
      return false;
    }

    const current = state.get(key);
    if (current === "visiting") {
      failure = "dependency-cycle";
      return false;
    }
    if (current === "visited") return true;

    state.set(key, "visiting");
    for (const dependency of manifest.dependencies) {
      if (!validIdentity(dependency)) {
        failure = "invalid-metadata";
        return false;
      }
      if (!visit(dependency)) return false;
    }
    state.set(key, "visited");
    closure.push(manifest);
    return true;
  };

  for (const requested of input.requested) {
    if (!visit(requested)) return { status: "rejected", reason: failure ?? "invalid-metadata" };
  }

  closure.sort((left, right) => compareIdentity(left.identity, right.identity));
  const contextBytes = summarize(closure, "contextBytes");
  const tokens = summarize(closure, "tokens");
  if (contextBytes === undefined || tokens === undefined) {
    return { status: "rejected", reason: "unsafe-contribution-total" };
  }

  return {
    status: "projected",
    impact: {
      kind: "static-requested-impact",
      requested: input.requested.map(copyIdentity).toSorted(compareIdentity),
      plugins: closure.map((manifest) => ({
        identity: copyIdentity(manifest.identity),
        dependencies: manifest.dependencies.map(copyIdentity),
        // JSON tuple encoding keeps namespaced components distinct without delimiter ambiguity.
        commandIds: manifest.commands
          .map((command) =>
            JSON.stringify([manifest.identity.namespace, manifest.identity.id, command]),
          )
          .toSorted(),
        contextBytes: { ...manifest.contextBytes },
        tokens: { ...manifest.tokens },
      })),
      contextBytes,
      tokens,
    },
  };
}
