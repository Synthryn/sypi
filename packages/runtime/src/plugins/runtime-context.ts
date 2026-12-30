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
import type { AskFolderPermission } from "./folder-permission.ts";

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
  /** How long a plugin change waits its turn before it is refused as busy; tests shorten it. */
  activationWaitMs?: number;
  enableProfile?(
    profileId: string,
    origin: string,
    packageId: string,
    captureRestore: (restore: () => void) => void,
    /** The reviewed manifest: its tools and suggested child roles are offered once enabled. */
    manifest: PluginManifest,
  ): void;
  /** The profiles as one folder sees them; absent is the launch folder. */
  profiles(workspaceIdentity?: string): readonly PluginRuntimeProfile[];
  /** Folders besides the launch folder that run packages; the launch folder is always included. */
  folders?(): readonly HostFolder[];
  /**
   * Whether a profile gets plugin host processes in a folder. A host is a process per folder per
   * package per profile, so only the folders and profiles in use (the selected session, runs still
   * in flight) are hosted; one chosen later is hosted by the refresh its selection triggers.
   * Default: every profile in every folder.
   */
  hosted?(folderIdentity: string, profileId: string): boolean;
  /** Asks the person, in a window of the folder, to let a plugin granted elsewhere start there. */
  askFolderPermission?: AskFolderPermission;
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

/** A folder a package host serves: `identity` is its key, `root` the directory on disk. */
export type HostFolder = { readonly identity: string; readonly root: string };
export type HostEntry = {
  host: ProcessPluginHost;
  instance: PluginHostInstance;
  folder: HostFolder;
  /** Whether `plugins.sandbox` held the package when this host started; it stays that way. */
  confined: boolean;
};

/** One host per folder, package and profile in a generation. */
export const hostKey = (
  folderIdentity: string,
  origin: string,
  packageId: string,
  profileId: string,
) => JSON.stringify([folderIdentity, packageKey(origin, packageId), profileId]);
const hostKeyParts = (key: string): [folder: string, pkg: string] => {
  const parts: unknown = JSON.parse(key);
  if (!Array.isArray(parts) || typeof parts[0] !== "string" || typeof parts[1] !== "string")
    throw new Error("invalid host key");
  return [parts[0], parts[1]];
};
export const hostKeyPackage = (key: string): string => hostKeyParts(key)[1];
export const hostKeyFolder = (key: string): string => hostKeyParts(key)[0];

/**
 * The state one plugin runtime shares across its host supervision, retirement, migration and
 * management modules. Collections are mutated in place; `state` holds the scalars they replace.
 */
export interface PluginRuntimeContext {
  readonly input: PluginRuntimeInput;
  readonly store: InstallReceiptStore;
  /** The folder the runtime was launched in: hosts without a folder of their own live here. */
  readonly launch: HostFolder;
  /** Every folder that runs packages, the launch folder first. */
  readonly folders: () => readonly HostFolder[];
  /** The folders a package runs in: a channel package has one host, in the launch folder. */
  readonly hostFolders: (manifest: Pick<PluginManifest, "channels">) => readonly HostFolder[];
  /** Whether a package's host in this folder serves the profile: a channel's when any folder does. */
  readonly hostsProfile: (
    manifest: Pick<PluginManifest, "channels">,
    folderIdentity: string,
    profileId: string,
  ) => boolean;
  readonly generations: PluginGenerationRegistry;
  readonly registry: ContributionRegistry;
  readonly dispatcher: PluginCommandDispatcher;
  readonly events: PluginEventPublisher;
  readonly hosts: Map<string, HostEntry>;
  readonly endedHosts: WeakSet<ProcessPluginHost>;
  /** Crash budget and halts are per host: keys come from `hostKey`. */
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
    folderIdentity: string,
    snapshot?: AuthoritySnapshot,
  ) => boolean;
  /**
   * Whether a plugin granted only in another folder waits for the person (or was refused) before
   * it starts in this one; the first evaluation asks.
   */
  readonly awaitsFolderPermission: (
    review: GraphRevision["packages"][number]["review"],
    folderIdentity: string,
    profileId: string,
  ) => boolean;
  /** Whether that question holds the package back in the folder, without asking. */
  readonly heldForFolderPermission: (
    origin: string,
    id: string,
    folderIdentity: string,
    profileId: string,
  ) => boolean;
  /** Folder defaults to the one the instance's host serves, else the launch folder. */
  readonly enabled: (instance: PluginHostInstance, folderIdentity?: string) => boolean;
  readonly admitting: (instance: PluginHostInstance, folderIdentity?: string) => boolean;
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
