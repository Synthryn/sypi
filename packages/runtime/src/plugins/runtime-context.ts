import type {
  PluginHostJson,
  PluginHostInstance,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { EffectCapability, EffectBackendContext, PluginEffectLedger } from "./effects.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import type { GrantStore, AuthoritySnapshot } from "../permissions/grants.ts";
import type { NetworkCredentialResolver } from "./backends/network.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import type { PluginCommandDispatcher } from "./dispatch.ts";
import type { PluginConsentTarget } from "./dispatch-effects.ts";
import type { PluginPresentationBackend } from "./dispatch-presentation.ts";
import type { RuntimeProvisioner } from "../provisioning/provision.ts";
import type {
  PluginSecretScrubber,
  PluginJobRegistry,
  PluginHostServices,
} from "./host-services.ts";
import type { ChannelHub, ChannelInstance } from "./channels.ts";
import type { ProcessPluginHost } from "./process-host.ts";
import type { InstallReceiptStore, GraphRevision } from "./install-receipts.ts";
import type { PluginGenerationRegistry } from "./generations.ts";
import type { ContributionRegistry } from "./contribution-registry.ts";
import type { PluginEventPublisher } from "./hooks.ts";
import type { PrivateNetworkDestinations } from "./backends/destinations.ts";
import type { PluginRemovalController } from "./removal.ts";
import type { PluginHostReservationModel } from "./host-reservations.ts";
import type { MigratedPluginDataError } from "./state-migration.ts";

export interface PluginRuntimeProfile {
  readonly profileId: string;
  readonly configRevision: string;
  readonly config: PluginHostJson;
  readonly permissions?: readonly EffectCapability[];
  readonly packages: readonly {
    readonly origin: string;
    readonly packageId: string;
    readonly enabled: boolean;
  }[];
}

export interface PluginRuntimeInput {
  stateDirectory: string;
  workspaceDirectory: string;
  runtimeId: string;
  enableProfile?(
    profileId: string,
    origin: string,
    packageId: string,
    captureRestore: (restore: () => void) => void,
    /** The reviewed manifest: its tools and suggested child roles are offered once enabled. */
    manifest: PluginManifest,
  ): void;
  profiles(): readonly PluginRuntimeProfile[];
  /**
   * Whether a profile gets plugin host processes. A host is a process per package per profile,
   * so only the profiles in use (the selected session, runs still in flight) are hosted; a
   * profile chosen later is hosted by the refresh its selection triggers. Default: every profile.
   */
  hosted?(profileId: string): boolean;
  /** All durable profile identities, including profiles currently refused admission. */
  purgeProfiles(): readonly string[];
  grants?: GrantStore;
  credentials?: NetworkCredentialResolver;
  /** True while the person has network use switched off: every network request is refused. */
  offline?: () => boolean;
  /** Minutes a host may sit unused before it is parked; 0 never parks one. */
  idleStopMinutes?: () => number;
  /** Reports an instance the service keeps in use (an open panel), which blocks parking it. */
  holdsHost?: (instanceId: string) => boolean;
  /** Identity of this runtime's build; a host starts from its recorded contributions only when it matches. */
  build?: string;
  consent?: {
    enforcement: GrantEnforcement;
    request(target: PluginConsentTarget, context: EffectBackendContext): Promise<boolean>;
  };
  /** Pinned, user-approved runtimes (not Node) that packages may declare as managed. */
  managedRuntimes?: RuntimeProvisioner;
  /** Jobs, the editor and secrets the application offers packages. */
  services?: PluginHostServices;
  activate(active: boolean): void;
}

export const packageKey = (origin: string, id: string) => JSON.stringify([origin, id]);
export const channelOf = (instance: PluginHostInstance): ChannelInstance => ({
  instanceId: instance.instanceId,
  digest: instance.package.digest,
  profileId: instance.profileId,
  origin: instance.package.origin,
  packageId: instance.package.id,
});

export type HostEntry = { host: ProcessPluginHost; instance: PluginHostInstance };

/**
 * The state one plugin runtime shares across its host supervision, retirement, migration and
 * management modules. Collections are mutated in place; `state` holds the scalars they replace.
 */
export interface PluginRuntimeContext {
  readonly input: PluginRuntimeInput;
  readonly store: InstallReceiptStore;
  readonly workspaceId: string;
  readonly generations: PluginGenerationRegistry;
  readonly registry: ContributionRegistry;
  readonly dispatcher: PluginCommandDispatcher;
  readonly events: PluginEventPublisher;
  readonly hosts: Map<string, HostEntry>;
  readonly endedHosts: WeakSet<ProcessPluginHost>;
  readonly crashes: Map<string, number[]>;
  readonly crashHalts: Map<string, string>;
  /** Package key to the notice that its host started with defaults in place of damaged settings. */
  readonly settingsNotices: Map<string, string>;
  readonly crashed: Set<string>;
  readonly restarting: Set<string>;
  readonly disabled: Set<string>;
  readonly quiescing: Set<string>;
  /** Package keys whose old hosts a user's update stopped; only that update starts them again. */
  readonly updateDrained: Set<string>;
  readonly disableFailures: Map<string, string[]>;
  readonly approvingProfiles: Map<string, { profileId: string; origin: string; packageId: string }>;
  readonly retirementFailures: Map<string, { instance: PluginHostInstance; failure: string }>;
  readonly removing: Map<string, GraphRevision["packages"][number]>;
  readonly retainedWriterPackages: Map<string, Set<string>>;
  readonly retirements: Map<string, Promise<void>>;
  readonly updatePreparations: Map<string, Promise<void>>;
  readonly presentation: PluginPresentationBackend;
  readonly destinations: PrivateNetworkDestinations;
  readonly scrubber: PluginSecretScrubber;
  readonly channels: ChannelHub | undefined;
  readonly jobs: PluginJobRegistry | undefined;
  readonly removal: PluginRemovalController;
  readonly state: {
    /** Activations (enable, refresh) in flight: a package with no host yet is starting, not failed. */
    activating: number;
    recovering: Promise<void> | undefined;
    closed: boolean;
    ledger: PluginHostReservationModel | undefined;
    effects: Promise<PluginEffectLedger> | undefined;
    migrationCleanupFailure: MigratedPluginDataError | undefined;
  };
  readonly authority: (profileId: string) => AuthoritySnapshot;
  readonly granted: (
    instance: PluginHostInstance,
    capability: string,
    snapshot?: AuthoritySnapshot,
  ) => boolean;
  readonly enabled: (instance: PluginHostInstance) => boolean;
  readonly admitting: (instance: PluginHostInstance) => boolean;
  readonly activate: () => void;
  readonly declaredSecret: (
    origin: string,
    packageId: string,
    secretId: string,
  ) => NonNullable<PluginManifest["secretSettings"]>[number] | undefined;
  readonly channelHost: (channel: ChannelInstance) => HostEntry | undefined;
  readonly attachRunning: () => void;
  readonly migrationPath: (origin: string, id: string) => string;
  readonly migrationRefusal: (
    origin: string,
    id: string,
    schema: number,
    profileId?: string,
  ) => string | undefined;
}
