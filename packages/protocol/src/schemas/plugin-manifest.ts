import type { ContributionDescriptor } from "../plugin-contribution-contract.ts";
/** Reviewed declarative package contract. Executable contributions bind exact descriptors. */
export interface PluginManifestIdentity {
  readonly origin: string;
  readonly id: string;
  readonly version: string;
  readonly digest: string;
}

/** Passed as SYPI_PLUGIN_STATE_MIGRATION to the approved one-shot process entry. */
export interface PluginStateMigrationContext {
  readonly fromSchema: number;
  readonly toSchema: number;
  readonly documents: readonly {
    readonly path: string;
    readonly profileId: string;
    readonly namespace: string;
    readonly key: string;
  }[];
  readonly directories: readonly { readonly path: string; readonly profileId: string }[];
}

/** Self-reported values; `measured` is not independent runtime measurement evidence. */
export type PluginManifestContributionDeclaration =
  | { readonly status: "measured" | "estimated"; readonly value: number }
  | { readonly status: "unknown" };

export type PluginManifestEntry =
  | { readonly kind: "declarative" }
  | { readonly kind: "process"; readonly command: string; readonly args: readonly string[] };

export interface PluginManifestRuntime {
  readonly kind: string;
  readonly range: string;
  readonly managed: boolean;
}

export interface PluginManifestCommand {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

export interface PluginManifestHook {
  readonly event: string;
  readonly activation: string;
}

export interface PluginManifest {
  readonly manifestVersion: 1;
  readonly identity: PluginManifestIdentity;
  readonly hostProtocol: string;
  readonly platforms: readonly string[];
  readonly dependencies: readonly PluginManifestIdentity[];
  readonly entry: PluginManifestEntry;
  readonly runtimes: readonly PluginManifestRuntime[];
  readonly commands: readonly PluginManifestCommand[];
  readonly tools: readonly Extract<ContributionDescriptor, { kind: "tool" }>[];
  readonly loops?: readonly Extract<ContributionDescriptor, { kind: "loop" }>[];
  readonly providers?: readonly Extract<ContributionDescriptor, { kind: "provider" }>[];
  readonly hooks: readonly PluginManifestHook[];
  readonly ui: {
    readonly portable: boolean;
    readonly surfaces: readonly string[];
    readonly richRenderers?: readonly "table"[];
    readonly layouts?: readonly Extract<ContributionDescriptor, { kind: "layout" }>[];
  };
  readonly state: {
    readonly schema: number;
    readonly concurrentGenerationWrites: boolean;
    readonly migrateFrom?: readonly number[];
    readonly migration?: Extract<PluginManifestEntry, { kind: "process" }>;
  };
  readonly requestedCapabilities: readonly string[];
  /** Absent means the exact requestedCapabilities list; inheritance requires an empty list. */
  readonly permissionMode?: "inherit-profile";
  readonly impact: {
    readonly staticPrompt: readonly string[];
    readonly conditionalPrompt: readonly {
      readonly trigger: string;
      readonly measurement: string;
    }[];
    readonly modelCalls: { readonly beforeInvocation: string; readonly afterInvocation: string };
    readonly contextBytes: PluginManifestContributionDeclaration;
    readonly tokens: PluginManifestContributionDeclaration;
  };
}
