import { createHash, randomUUID } from "node:crypto";
import { version } from "../package-version.ts";
import { confinesPlugin, declaredAccess, heldAsUnconfirmed } from "../plugins/sandbox-placement.ts";
import { engineAccepts } from "../plugins/manifest-values.ts";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { activateLocalGraph, type LocalActivationInput } from "../plugins/activation.ts";
import {
  approvalBinding,
  InstallReceiptStore,
  type ApprovalBinding,
  type GraphRevision,
  type ReviewedArtifact,
} from "../plugins/install-receipts.ts";
import { isManifest, parseCachedManifest } from "../plugins/manifest-cache.ts";
import {
  inspectPluginInstallation,
  inspectPluginCommandCollisions,
  type ActivePluginCommand,
  type PluginRegistryInspection,
  type InstallationInspectionPreview,
} from "../plugins/install-plan.ts";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
  withPrivateFileLock,
} from "../storage/private-files.ts";

import type { PluginRequestImpact } from "../plugins/request-impact.ts";
import { PrivateEffectState } from "../plugins/effects.ts";
import type { PluginRemovalResult } from "../plugins/removal.ts";
import { MigratedPluginDataError } from "../plugins/state-migration.ts";
import { PluginRefusal } from "../plugins/refusal.ts";
import {
  BUNDLED_RUNTIME_CATALOG,
  installedRuntimeVersions,
  planManagedRuntimes,
  type ManagedRuntimePlan,
  type RuntimeCatalogEntry,
} from "../provisioning/catalog.ts";
import { describePlan, planDigest } from "../provisioning/plan.ts";
import type { RuntimeProvisioner } from "../provisioning/provision.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

/** The manifest in `directory`, relative to `root` with the forward slashes manifest paths use. */
const manifestPath = (root: string, directory: string): string =>
  relative(root, join(directory, "plugin-manifest.json")).split(sep).join("/");
export class PluginApprovalRestorationError extends Error {
  constructor(cause: unknown) {
    super("profile restoration uncertain; approval grants retained", { cause });
  }
}

interface PluginPermissionPublication {
  publish(): Promise<void>;
  rollback(): Promise<void>;
  finish(): void;
}
export interface PluginManagementHost {
  activeCommands?(): readonly ActivePluginCommand[];
  readonly activation: Omit<LocalActivationInput, "packages" | "requested">;
  approvePermissions?(
    review: ReviewedArtifact,
    receipt: string,
    user: string,
    profileId: string,
    /** False installs the permissions but does not turn the package on for the profile. */
    enable: boolean,
  ): Promise<PluginPermissionPublication>;
  /** Withdraw discovery, callbacks and observers; wait for unretained hosts to finish cleanup. */
  disable(origin: string, packageId: string): void | Promise<void>;
  enable(origin: string, packageId: string): Promise<void>;
  /** Resolves once no automatic crash recovery is in flight. */
  settleRecovery?(): Promise<void>;
  captureUpdate?(origin: string, packageId: string): readonly string[];
  prepareUpdate?(origin: string, packageId: string, targets: readonly string[]): Promise<void>;
  restoreUpdate?(): Promise<void>;
  settleUpdate?(targets: readonly string[], mode: "drain" | "cancel"): Promise<void>;
  updateCounts?(targets: readonly string[]): { runs: number; writers: number };
  status?(
    origin: string,
    packageId: string,
  ): { state: "active" | "disabled" | "failed"; remaining: readonly string[] };
  remove?(
    origin: string,
    packageId: string,
    mode: "drain" | "cancel",
    uninstall: boolean,
  ): Promise<PluginRemovalResult>;
  /** Called only after uninstall and attributed document deletion complete. */
  purgeData?(
    origin: string,
    packageId: string,
    recordedProfiles: readonly string[],
  ): Promise<readonly string[]>;
}
/** Managed runtimes this install would download, disclosed before approval. */
interface PluginProvisioningDisclosure {
  readonly lines: readonly string[];
  readonly unavailable: readonly string[];
}
export interface PluginInstallReview {
  readonly reviewId: string;
  readonly provisioning?: PluginProvisioningDisclosure;
  readonly binding: ApprovalBinding;
  readonly impact: InstallationInspectionPreview;
  readonly registry: PluginRegistryInspection;
  readonly requestImpact: PluginRequestImpact;
  readonly label: string;
}
interface PluginUpdateProgress {
  readonly state: "staged" | "activating" | "draining" | "done" | "refused";
  readonly runs: number;
  readonly writers: number;
  readonly reason?: string;
}
export interface InstalledPlugins {
  readonly generation: string;
  readonly packages: readonly {
    readonly binding: ApprovalBinding;
    readonly label: string;
    readonly enabled: boolean;
    readonly state: "active" | "disabled" | "failed" | "removal-incomplete" | "needs-permission";
    /**
     * Set with "needs-permission" only: the folder the package has permission in, and whether the
     * person said "Don't allow".
     */
    readonly permission?: { readonly folder: string; readonly refused: boolean };
    readonly remaining: readonly string[];
    readonly update?: PluginUpdateProgress;
    readonly stateData: {
      readonly namespaces: readonly { readonly profileId: string; readonly namespace: string }[];
      readonly unattributed: boolean;
    };
    readonly source: "project" | "global" | "inherit";
    readonly global: boolean | null;
    readonly project: boolean | null;
  }[];
}
export interface PluginRequestImpactCapture {
  readonly value: PluginRequestImpact;
  isCurrent(): Promise<boolean>;
}
export type CapturePluginRequestImpact = (input: {
  readonly user: string;
  readonly profileId: string | undefined;
  readonly before: readonly PluginManifest[];
  readonly after: readonly PluginManifest[];
  readonly enabled: readonly { readonly origin: string; readonly packageId: string }[];
  readonly proposed: PluginManifest["identity"];
}) => Promise<PluginRequestImpactCapture>;
interface Enablement {
  global: Record<string, boolean>;
  project: Record<string, boolean>;
}
interface MigratedEnablement extends Enablement {
  profileMigration?: string;
}
const COMMAND_FIELDS = ["profileId", "origin", "packageId", "contributionId", "name"] as const;
/**
 * What a review disclosed: the installed packages, not the graph revision. Restarting a crashed
 * host commits the same packages under a new revision, which must not void a pending review.
 */
function installedContent(graph: GraphRevision): string {
  return JSON.stringify(
    graph.packages
      .map(({ review }) => [
        review.manifest.identity.origin,
        review.manifest.identity.id,
        review.sha256,
      ])
      .toSorted((a, b) => (a.join("\0") < b.join("\0") ? -1 : 1)),
  );
}
const LABEL = "Full user access — unsigned; managed permissions do not sandbox this package";

/** The label of a package `plugins.sandbox` holds: what its process can and cannot do. */
function confinedLabel(manifest: PluginManifest): string {
  const access = declaredAccess(manifest);
  const can = access ? ["read your files except hidden folders"] : [];
  const cannot = access ? [] : ["read your files"];
  (access?.network ? can : cannot).push("use the network");
  (access?.programs ? can : cannot).push("start programs");
  (access?.workspaceWrites ? can : cannot).push("write into the workspace");
  const said = [
    ...(can.length > 0 ? [`it can ${can.join(", ")}`] : []),
    ...(cannot.length > 0 ? [`it cannot ${cannot.join(", ")}`] : []),
  ].join("; ");
  return `Unsigned — plugins.sandbox holds this package in an operating-system sandbox: ${said}`;
}

const UNCONFIRMED =
  "SyPi cannot confirm that this is its official package; choose Update to install the official one";

/** Only the authenticated private-user route receives this owner, never model/plugin dispatch. */
export class PrivatePluginManagement {
  private readonly store: InstallReceiptStore;
  private readonly settingsPath: string;
  private readonly state: PrivateEffectState;
  private readonly host: PluginManagementHost;
  private readonly reviews = new Map<
    string,
    {
      user: string;
      artifactPath: string;
      review: ReviewedArtifact;
      base: string;
      registryBase: string;
      settingsBase: string;
      profileId: string | undefined;
      requestContext: PluginRequestImpactCapture | undefined;
      provisioning: ManagedRuntimePlan | undefined;
    }
  >();
  private readonly captureRequestImpact: CapturePluginRequestImpact | undefined;
  private readonly provisioner: RuntimeProvisioner | undefined;
  private readonly runtimeCatalog: readonly RuntimeCatalogEntry[];
  private pending = false;
  private readonly removed = new Map<string, InstalledPlugins["packages"][number]>();
  /** A package being removed stays listed as it was until the outcome is known. */
  private readonly removing = new Map<string, InstalledPlugins["packages"][number]>();
  private readonly projectIdentity: string;
  private readonly uninstalled = new Set<string>();
  private readonly purgeProfiles = new Map<string, Set<string>>();
  private readonly updates = new Map<string, PluginUpdateProgress>();
  private readonly updateOperations = new Map<
    string,
    {
      readonly user: string;
      readonly profileId: string | undefined;
      readonly targets: readonly string[];
    }
  >();
  constructor(options: {
    stateDirectory: string;
    workspaceDirectory: string;
    host: PluginManagementHost;
    captureRequestImpact?: CapturePluginRequestImpact;
    provisioner?: RuntimeProvisioner;
    /** Pinned runtime plans; defaults to SyPi's bundled catalog. */
    runtimeCatalog?: readonly RuntimeCatalogEntry[];
  }) {
    this.store = new InstallReceiptStore(options);
    this.state = new PrivateEffectState(options.stateDirectory, options.workspaceDirectory);
    this.projectIdentity = realPath(options.workspaceDirectory);
    this.host = options.host;
    this.captureRequestImpact = options.captureRequestImpact;
    this.provisioner = options.provisioner;
    this.runtimeCatalog = options.runtimeCatalog ?? BUNDLED_RUNTIME_CATALOG;
    this.settingsPath = join(
      openPrivateSubdirectory(
        options.stateDirectory,
        options.workspaceDirectory,
        "plugin-enablement",
      ),
      "state.json",
    );
  }
  /** What the person is told holds this package: the official ones and `plugins.sandbox` off hold nothing. */
  private containment({ manifest, sha256 }: ReviewedArtifact): string {
    const held = confinesPlugin({ ...manifest.identity, digest: sha256 }, this.store);
    return held ? confinedLabel(manifest) : LABEL;
  }
  private installedLabel(review: ReviewedArtifact): string {
    const bytes = { ...review.manifest.identity, digest: review.sha256 };
    const label = this.containment(review);
    return heldAsUnconfirmed(bytes, this.store) ? `${label}. ${UNCONFIRMED}` : label;
  }
  private registrySnapshot() {
    const commands = this.host.activeCommands?.();
    // Order of registration is not a change in the observed command namespace.
    const normalized = commands
      ?.map(({ profileId, origin, packageId, contributionId, name }) => ({
        profileId,
        origin,
        packageId,
        contributionId,
        name,
      }))
      .toSorted((a, b) => {
        for (const key of COMMAND_FIELDS) {
          if (a[key] < b[key]) return -1;
          if (a[key] > b[key]) return 1;
        }
        return 0;
      });
    return {
      commands: normalized,
      identity: createHash("sha256")
        .update(JSON.stringify(normalized ?? null))
        .digest("hex"),
    };
  }
  private settings(): MigratedEnablement {
    const value = readPrivateJson(this.settingsPath, 65536);
    if (value === undefined) return { global: {}, project: {} };
    const settings = value as MigratedEnablement;
    if (
      !settings ||
      !settings.global ||
      !settings.project ||
      Object.keys(settings).some(
        (key) => !["global", "project", "profileMigration"].includes(key),
      ) ||
      (settings.profileMigration !== undefined && typeof settings.profileMigration !== "string") ||
      [settings.global, settings.project].some(
        (layer) =>
          typeof layer !== "object" ||
          Array.isArray(layer) ||
          Object.values(layer).some((enabled) => typeof enabled !== "boolean"),
      )
    )
      throw new Error("invalid plugin enablement");
    return settings;
  }
  /**
   * Enables the installs that predate per-profile enablement for `profileId`, once. The marker is the
   * migrated profile's id; an empty marker means nothing was installed then, so no install carries
   * the upgrade note and a package installed later is never migrated.
   */
  migrateProfiles(profileId: string, enable: (origin: string, packageId: string) => void): void {
    withPrivateFileLock(this.settingsPath, () => {
      const settings = this.settings();
      if (settings.profileMigration !== undefined) return;
      const { packages } = this.list();
      for (const { binding } of packages)
        enable(binding.manifest.identity.origin, binding.manifest.identity.id);
      settings.profileMigration = packages.length ? profileId : "";
      writePrivateJsonAtomic(this.settingsPath, settings, 65536);
    });
  }
  list(): InstalledPlugins {
    const settings = this.settings();
    const graph = this.store.currentGraphRevisionForAdmission();
    const scan = this.state.scanOwners();
    return {
      generation: graph.revision,
      packages: [
        ...graph.packages.map(({ review }) => {
          const key = JSON.stringify([
            review.manifest.identity.origin,
            review.manifest.identity.id,
          ]);
          const project = settings.project[JSON.stringify([this.projectIdentity, key])];
          const global = settings.global[key];
          const { namespaces, unattributed } = this.state.packageData(
            review.manifest.identity.origin,
            review.manifest.identity.id,
            scan,
          );
          const update = this.updates.get(key);
          const counts =
            update && (update.state === "draining" || update.state === "done")
              ? this.host.updateCounts?.(this.updateOperations.get(key)?.targets ?? [])
              : undefined;
          return {
            binding: approvalBinding(review),
            label: settings.profileMigration
              ? `${this.installedLabel(review)}. Upgrade: existing installs were enabled only for profile ${settings.profileMigration}; other profiles require Enable`
              : this.installedLabel(review),
            stateData: { namespaces, unattributed },
            ...(update
              ? {
                  update: {
                    ...update,
                    ...counts,
                    state:
                      update.state === "done" && counts && (counts.runs || counts.writers)
                        ? ("draining" as const)
                        : update.state,
                  },
                }
              : {}),
            enabled: project ?? global ?? true,
            ...(this.host.status?.(
              review.manifest.identity.origin,
              review.manifest.identity.id,
            ) ?? { state: "failed" as const, remaining: ["live host status unavailable"] }),
            source:
              project !== undefined
                ? ("project" as const)
                : global !== undefined
                  ? ("global" as const)
                  : ("inherit" as const),
            global: global ?? null,
            project: project ?? null,
          };
        }),
        ...[...this.removed.values()].map((item) => {
          const { namespaces, unattributed } = this.state.packageData(
            item.binding.manifest.identity.origin,
            item.binding.manifest.identity.id,
            scan,
          );
          return { ...item, stateData: { namespaces, unattributed } };
        }),
        ...[...this.removing].flatMap(([key, item]) =>
          this.removed.has(key) ||
          graph.packages.some(
            ({ review }) =>
              JSON.stringify([review.manifest.identity.origin, review.manifest.identity.id]) ===
              key,
          )
            ? []
            : [item],
        ),
      ],
    };
  }
  async settleUpdate(
    origin: string,
    packageId: string,
    mode: "drain" | "cancel",
    user: string,
    profileId?: string,
  ) {
    if (!["drain", "cancel"].includes(mode)) throw new TypeError("invalid update mode");
    const key = JSON.stringify([origin, packageId]);
    const operation = this.updateOperations.get(key);
    if (
      !operation ||
      !["draining", "done"].includes(this.updates.get(key)?.state ?? "") ||
      !this.host.settleUpdate
    )
      throw new PluginRefusal("no-drain", this.nameOf(origin, packageId));
    if (operation.user !== user)
      throw new PluginRefusal("other-window", this.nameOf(origin, packageId));
    if (operation.profileId !== profileId)
      throw new PluginRefusal("other-profile", this.nameOf(origin, packageId));
    await this.host.settleUpdate(operation.targets, mode);
    return this.list();
  }
  async remove(
    origin: string,
    packageId: string,
    mode: "drain" | "cancel",
    uninstall = true,
    purge = false,
  ) {
    if (typeof purge !== "boolean" || (purge && !uninstall))
      throw new TypeError("purge requires package uninstall");
    if (this.pending) throw new PluginRefusal("busy");
    if (!this.host.remove) throw new Error("plugin removal unavailable");
    const selected = this.list().packages.find(
      ({ binding }) =>
        binding.manifest.identity.origin === origin && binding.manifest.identity.id === packageId,
    );
    if (!selected) throw new PluginRefusal("not-installed", packageId);
    const key = JSON.stringify([origin, packageId]);
    this.pending = true;
    this.removing.set(key, selected);
    this.updateOperations.delete(key);
    this.updates.delete(key);
    try {
      let result: PluginRemovalResult = this.uninstalled.has(key)
        ? { status: "removed", remaining: [] }
        : await this.host.remove(origin, packageId, mode, uninstall);
      if (result.status === "removed" && uninstall) this.uninstalled.add(key);
      if (result.status === "removed" && purge) {
        try {
          const profiles = this.purgeProfiles.get(key) ?? new Set<string>();
          this.purgeProfiles.set(key, profiles);
          for (const { profileId } of this.state.packageData(origin, packageId).namespaces)
            profiles.add(profileId);
          const remaining = this.state.purgePackage(origin, packageId);
          if (remaining.length) result = { status: "removal-incomplete", remaining };
          else
            result = {
              status: "removed",
              remaining: (await this.host.purgeData?.(origin, packageId, [...profiles])) ?? [],
            };
        } catch {
          result = {
            status: "removal-incomplete",
            remaining: ["package data deletion incomplete"],
          };
        }
      }
      if (result.status === "removal-incomplete")
        this.removed.set(key, { ...selected, state: result.status, remaining: result.remaining });
      else if (!uninstall)
        this.removed.set(key, { ...selected, enabled: false, state: "disabled", remaining: [] });
      else {
        this.removed.delete(key);
        this.uninstalled.delete(key);
        this.purgeProfiles.delete(key);
      }
      return result;
    } finally {
      this.removing.delete(key);
      this.pending = false;
    }
  }
  async review(
    user: string,
    artifactPath: string,
    sha256: string,
    profileId?: string,
  ): Promise<PluginInstallReview> {
    if (!artifactPath.endsWith(".tgz") || !/^sha256:[a-f0-9]{64}$/u.test(sha256))
      throw new Error("local .tgz and sha256 digest required");
    if (this.reviews.size >= 32) {
      // Browsing a long catalog leaves many reviews open: the person's oldest one gives way.
      const oldest = [...this.reviews].find(([, review]) => review.user === user)?.[0];
      if (oldest === undefined) throw new Error("too many pending plugin reviews");
      this.reviews.delete(oldest);
    }
    // Archive code is needed for explicit review, not empty runtime readiness.
    const [{ listSync }, { ARCHIVE_LIMITS, stageLocalArtifact }] = await Promise.all([
      import("tar"),
      import("../plugins/installer.ts"),
    ]);
    const fd = openSync(
      artifactPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    let archive: Buffer;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > ARCHIVE_LIMITS.archiveBytes)
        throw new Error("archive size limit");
      archive = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < archive.length) {
        const count = readSync(fd, archive, length, archive.length - length, null);
        if (!count) break;
        length += count;
      }
      if (length !== stat.size) throw new Error("archive changed during review");
      archive = archive.subarray(0, length);
    } finally {
      closeSync(fd);
    }
    if (`sha256:${createHash("sha256").update(archive).digest("hex")}` !== sha256)
      throw new Error("artifact digest mismatch");
    let manifest: PluginManifest | undefined;
    const bytes = gunzipSync(archive, {
      maxOutputLength: ARCHIVE_LIMITS.totalBytes + ARCHIVE_LIMITS.entries * 1024 + 1024,
    });
    listSync({
      input: bytes,
      strict: true,
      onEntry(entry) {
        if (entry.path !== "plugin-manifest.json") return;
        if (manifest || entry.type !== "File" || entry.size > 65536)
          throw new Error("invalid archive manifest");
        const content = Buffer.from(entry.bytes());
        // Validate before any field is read, but review the archive's own JSON: extraction
        // compares it deep-equal against the unpacked file, not against the normalized form.
        parseCachedManifest(content);
        const own: unknown = JSON.parse(content.toString("utf8"));
        if (!isManifest(own)) throw new Error("invalid archive manifest");
        manifest = own;
      },
    });
    if (!manifest) throw new Error("archive manifest missing");
    const wanted = manifest.engines?.sypi;
    if (wanted !== undefined && !engineAccepts(wanted, version()))
      throw new Error(
        `${manifest.identity.id} needs SyPi ${wanted} (manifest field "engines.sypi"); this is SyPi ${version()}`,
      );
    if (
      this.removed.get(JSON.stringify([manifest.identity.origin, manifest.identity.id]))?.state ===
      "removal-incomplete"
    )
      throw new Error(
        `${manifest.identity.id} is not fully removed; remove it again, then review the replacement`,
      );
    const review: ReviewedArtifact = { sha256, manifest };
    const directory = stageLocalArtifact({
      artifactPath,
      review,
      stagingDirectory: this.store.stagingDirectory,
    });
    // A host mid-recovery has withdrawn its commands; review against the recovered registry.
    await this.host.settleRecovery?.();
    const current = this.store.currentGraphRevisionForAdmission();
    const registry = this.registrySnapshot();
    const settings = this.settings();
    const selected = current.packages.filter(
      ({ review: installed }) =>
        installed.manifest.identity.origin !== review.manifest.identity.origin ||
        installed.manifest.identity.id !== review.manifest.identity.id,
    );
    const provisioning = this.provisioner
      ? planManagedRuntimes(
          manifest.runtimes,
          this.runtimeCatalog,
          `${process.platform}-${process.arch}`,
          this.provisioner.installed(),
        )
      : undefined;
    const impact = await inspectPluginInstallation(
      {
        rootDirectory: this.store.stagingDirectory,
        manifestPaths: [
          ...selected.map((installed) =>
            manifestPath(this.store.stagingDirectory, installed.directory),
          ),
          manifestPath(this.store.stagingDirectory, directory),
        ],
        requested: [
          ...selected.map((installed) => installed.review.manifest.identity),
          review.manifest.identity,
        ],
        // Runtimes this install will provision on approval count as available for the review.
        qualification: provisioning?.plans.length
          ? {
              ...this.host.activation.qualification,
              runtimes: {
                ...this.host.activation.qualification.runtimes,
                ...installedRuntimeVersions(provisioning.plans),
              },
            }
          : this.host.activation.qualification,
      },
      [],
    );
    if (impact.status === "rejected") throw new Error(`invalid plugin: ${impact.reason}`);
    const after = impact.declared.manifests;
    const enabled = after
      .filter(({ identity }) => {
        const key = JSON.stringify([identity.origin, identity.id]);
        return (
          settings.project[JSON.stringify([this.projectIdentity, key])] ??
          settings.global[key] ??
          true
        );
      })
      .map(({ identity }) => ({ origin: identity.origin, packageId: identity.id }));
    const requestContext = await this.captureRequestImpact?.({
      user,
      profileId,
      before: current.packages.map((item) => item.review.manifest),
      after,
      enabled,
      proposed: manifest.identity,
    });
    const reviewId = randomUUID();
    const disclosed =
      provisioning?.plans.length || provisioning?.unavailable.length ? provisioning : undefined;
    this.reviews.set(reviewId, {
      user,
      artifactPath,
      review,
      // Inspection can span another graph publication; retain the graph it actually described.
      base: installedContent(current),
      registryBase: registry.identity,
      settingsBase: JSON.stringify(settings),
      profileId,
      requestContext,
      provisioning: disclosed,
    });
    const installed = current.packages.find(
      ({ review: held }) =>
        held.manifest.identity.origin === review.manifest.identity.origin &&
        held.manifest.identity.id === review.manifest.identity.id,
    )?.review;
    const key = JSON.stringify([manifest.identity.origin, manifest.identity.id]);
    if (installed && !this.updateOperations.has(key))
      this.updates.set(key, { state: "staged", runs: 0, writers: 0 });
    const heldSchema =
      installed &&
      (this.host.activation.stateSchema?.(
        review.manifest.identity,
        installed.manifest.state.schema,
      ) ??
        installed.manifest.state.schema);
    const migrates =
      heldSchema !== undefined &&
      heldSchema !== review.manifest.state.schema &&
      review.manifest.state.migrateFrom?.includes(heldSchema);
    return {
      reviewId,
      ...(disclosed
        ? {
            provisioning: {
              lines: disclosed.plans.flatMap(describePlan),
              unavailable: disclosed.unavailable,
            },
          }
        : {}),
      binding: approvalBinding(review),
      impact,
      label: migrates
        ? `${this.containment(review)}. Warning: this update changes the plugin's stored data format; your data will be migrated by the plugin. SyPi takes no backups; compatibility and rollback are the plugin developer's responsibility.`
        : this.containment(review),
      registry: inspectPluginCommandCollisions(manifest, registry.commands),
      requestImpact: requestContext?.value ?? {
        status: "unobservable",
        scope: "first-turn-normal-core-envelope",
        reason: "profile request snapshot unavailable",
      },
    };
  }
  /** How a refusal names a package: its display name when the runtime still knows it, else its id. */
  private nameOf(origin: string, packageId: string): string {
    const key = JSON.stringify([origin, packageId]);
    const known =
      this.removed.get(key) ??
      this.list().packages.find(
        ({ binding }) =>
          binding.manifest.identity.origin === origin && binding.manifest.identity.id === packageId,
      );
    return known?.binding.manifest.displayName ?? packageId;
  }
  async approve(
    user: string,
    reviewId: string,
    profileId?: string,
    options: { readonly enable: boolean } = { enable: true },
  ) {
    const selected = this.reviews.get(reviewId);
    if (!selected || selected.user !== user) throw new PluginRefusal("review-gone");
    if (this.pending) throw new PluginRefusal("busy");
    this.reviews.delete(reviewId);
    this.pending = true;
    const identity = selected.review.manifest.identity;
    const key = JSON.stringify([identity.origin, identity.id]);
    const progress = (state: PluginUpdateProgress["state"], reason?: string) =>
      this.updates.set(key, { state, runs: 0, writers: 0, ...(reason ? { reason } : {}) });
    let quiesced = false;
    let published = false;
    let migrationExecuted = false;
    try {
      // A host mid-recovery has withdrawn its commands; compare against the recovered registry.
      await this.host.settleRecovery?.();
      if (
        (selected.profileId !== undefined && selected.profileId !== profileId) ||
        (selected.requestContext && !(await selected.requestContext.isCurrent()))
      )
        throw new PluginRefusal("profile-changed");
      const current = this.store.currentGraphRevisionForAdmission();
      if (installedContent(current) !== selected.base) throw new PluginRefusal("plugins-changed");
      if (this.registrySnapshot().identity !== selected.registryBase)
        throw new PluginRefusal("plugins-changed");
      if (JSON.stringify(this.settings()) !== selected.settingsBase)
        throw new PluginRefusal("settings-changed");
      if (selected.provisioning && this.provisioner) {
        if (selected.provisioning.unavailable.length)
          throw new PluginRefusal(
            "runtime-missing",
            selected.review.manifest.displayName ?? identity.id,
            selected.provisioning.unavailable.join("; "),
          );
        // Approving this review approves exactly the plans that were disclosed in it.
        for (const plan of selected.provisioning.plans)
          await this.provisioner.provision(plan, { planDigest: planDigest(plan) });
      }
      const previous = current.packages.find(
        ({ review }) =>
          review.manifest.identity.origin === identity.origin &&
          review.manifest.identity.id === identity.id,
      )?.review;
      const previousSchema = previous
        ? (this.host.activation.stateSchema?.(identity, previous.manifest.state.schema) ??
          previous.manifest.state.schema)
        : selected.review.manifest.state.schema;
      if (previous)
        this.updateOperations.set(key, {
          user,
          profileId,
          targets: this.host.captureUpdate?.(identity.origin, identity.id) ?? [],
        });
      progress("activating");
      if (
        previous &&
        previous.sha256 !== selected.review.sha256 &&
        (previousSchema !== selected.review.manifest.state.schema
          ? selected.review.manifest.state.migrateFrom?.includes(previousSchema)
          : !(
              previous.manifest.state.concurrentGenerationWrites &&
              selected.review.manifest.state.concurrentGenerationWrites
            ))
      ) {
        if (!this.host.prepareUpdate) throw new Error("plugin update drain unavailable");
        progress("draining");
        quiesced = true;
        await this.host.prepareUpdate(
          identity.origin,
          identity.id,
          this.updateOperations.get(key)?.targets ?? [],
        );
        progress("activating");
      }
      const packages: LocalActivationInput["packages"][number][] = current.packages
        .filter(
          ({ review }) =>
            review.manifest.identity.origin !== selected.review.manifest.identity.origin ||
            review.manifest.identity.id !== selected.review.manifest.identity.id,
        )
        .map(({ review, directory }) => ({
          review,
          directory,
          approvalReceipt: this.store.approve(review, user),
        }));
      const approvalReceipt = this.store.approve(selected.review, user);
      packages.push({
        artifactPath: selected.artifactPath,
        review: selected.review,
        approvalReceipt,
      });
      let permissions: PluginPermissionPublication | undefined;
      const changesSchema =
        previous !== undefined && previousSchema !== selected.review.manifest.state.schema;
      const preparePermissions = async () => {
        if (profileId !== undefined)
          permissions = await this.host.approvePermissions?.(
            selected.review,
            approvalReceipt,
            user,
            profileId,
            options.enable,
          );
      };
      // A crash that interrupted the update's drain leaves its recovery holding activation.
      await this.host.settleRecovery?.();
      const result = await activateLocalGraph(this.store, {
        ...this.host.activation,
        packages,
        requested: packages.map(({ review }) => review.manifest.identity),
        migrate: async (graph, resources) => {
          if (!this.host.activation.migrate) throw new Error("plugin state migration unavailable");
          await this.host.activation.migrate(graph, resources);
          migrationExecuted = true;
        },
        prepare: changesSchema
          ? async () => {
              await preparePermissions();
              await permissions?.publish();
              await this.host.activation.prepare?.();
            }
          : this.host.activation.prepare,
        ready: async (graph, resources) => {
          if (!changesSchema) await preparePermissions();
          await this.host.activation.ready(graph, resources);
          if (!changesSchema) await permissions?.publish();
        },
        refused: async (graph) => {
          try {
            await permissions?.rollback();
          } finally {
            await this.host.activation.refused?.(graph);
          }
        },
        committed: (graph) => {
          published = true;
          permissions?.finish();
          this.host.activation.committed?.(graph);
        },
      });
      this.store.acknowledge(result.transactionId);
      this.removed.delete(
        JSON.stringify([
          selected.review.manifest.identity.origin,
          selected.review.manifest.identity.id,
        ]),
      );
      progress("done");
      return this.list();
    } catch (error) {
      const failure =
        migrationExecuted && !(error instanceof MigratedPluginDataError)
          ? new MigratedPluginDataError(error)
          : error;
      progress(
        published ? "done" : "refused",
        failure instanceof Error ? failure.message : String(failure),
      );
      if (quiesced && !published && !(failure instanceof MigratedPluginDataError))
        try {
          await this.host.restoreUpdate?.();
        } catch (restoreError) {
          const restorationFailure = new AggregateError(
            [failure, restoreError],
            `${String(failure)}; old host restoration failed: ${String(restoreError)}`,
            { cause: restoreError },
          );
          progress("refused", restorationFailure.message);
          throw restorationFailure;
        }
      // A busy activation refuses before anything is published: the same review can be approved again.
      if (failure instanceof PluginRefusal && failure.kind === "activating")
        this.reviews.set(reviewId, selected);
      throw failure;
    } finally {
      this.pending = false;
    }
  }
  async setEnabled(
    origin: string,
    packageId: string,
    scope: "project" | "global",
    enabled: boolean | null,
  ) {
    if (this.pending) throw new PluginRefusal("busy");
    if (this.removed.has(JSON.stringify([origin, packageId])))
      throw new PluginRefusal("withdrawn", this.nameOf(origin, packageId));
    if (
      !this.list().packages.some(
        ({ binding }) =>
          binding.manifest.identity.origin === origin && binding.manifest.identity.id === packageId,
      )
    )
      throw new PluginRefusal("not-installed", packageId);
    const packageKey = JSON.stringify([origin, packageId]);
    const key =
      scope === "project" ? JSON.stringify([this.projectIdentity, packageKey]) : packageKey;
    withPrivateFileLock(this.settingsPath, () => {
      const settings = this.settings();
      if (enabled === null) Reflect.deleteProperty(settings[scope], key);
      else settings[scope][key] = enabled;
      writePrivateJsonAtomic(this.settingsPath, settings, 65536);
    });
    const effective = this.list().packages.find(
      ({ binding }) =>
        binding.manifest.identity.origin === origin && binding.manifest.identity.id === packageId,
    );
    if (effective?.enabled) await this.host.enable(origin, packageId);
    else await this.host.disable(origin, packageId);
    return this.list();
  }
  disconnect(user: string) {
    for (const [id, review] of this.reviews) if (review.user === user) this.reviews.delete(id);
  }
}
