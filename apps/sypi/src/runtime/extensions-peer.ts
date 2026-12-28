import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { machineUseLines } from "../../../../packages/runtime/src/plugins/manifest-machine-use.ts";
import type { PluginManagementPeer } from "../../../../packages/client/src/plugins.ts";
import type { PublicClientNode } from "../../../../packages/protocol/src/public-session-nodes.ts";
import type { ContributionRecord } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { catalogManifestMatches } from "../../../../packages/runtime/src/plugins/catalog.ts";
import { failure, type ControlResult } from "./control.ts";
import { archiveOf, type Checkout } from "./extensions-artifact.ts";
import type {
  ExtensionDetails,
  RemoveOptions,
  ExtensionListing,
  ExtensionReview,
  ExtensionReviewResult,
  ExtensionsSource,
  ExtensionSurfaces,
  ExtensionTarget,
  InstalledExtension,
} from "./extensions.ts";

/** The runtime's live contribution records, which carry what a running package draws. */
export interface ContributionFeed {
  records(): readonly ContributionRecord[];
  subscribe(listener: () => void): () => void;
}

/** What the person chose for how the runtime applies a change. */
export interface ExtensionPolicy {
  readonly enableScope: "profile" | "project" | "global";
  /** Whether work running under an old version or a removed package is waited for or cancelled. */
  readonly settleMode: "drain" | "cancel";
  /** Delete the package's stored data when it is removed. */
  readonly purgeOnRemove: boolean;
}

const textOf = (node: PublicClientNode): string =>
  node.kind === "text"
    ? node.text
    : node.kind === "group"
      ? node.children.map(textOf).join(" ").trim()
      : "";

/** What the running package contributes: its commands as actions, bottom components as status segments. */
function surfacesOf(
  records: readonly ContributionRecord[],
  origin: string,
  id: string,
): ExtensionSurfaces {
  const mine = records.filter(
    (record) =>
      record.state === "eligible" && record.package.id === id && record.package.origin === origin,
  );
  const actions: { id: string; title: string; command: string }[] = [];
  const statusSegments: { id: string; text: string }[] = [];
  for (const { descriptor } of mine) {
    if (descriptor.kind === "command") {
      actions.push({
        id: descriptor.contributionId,
        title: descriptor.description || descriptor.name,
        command: descriptor.name,
      });
    } else if (descriptor.kind === "component" && descriptor.placement.slot === "bottom") {
      const text = textOf(descriptor.root);
      if (text !== "") statusSegments.push({ id: descriptor.contributionId, text });
    }
  }
  return { statusSegments, actions };
}

function detailsOf(manifest: PluginManifest, description: string): ExtensionDetails {
  const { identity, entry } = manifest;
  return {
    id: identity.id,
    name: identity.id,
    version: identity.version,
    description,
    permissions:
      manifest.permissionMode === "inherit-profile"
        ? { mode: "inherit-profile" }
        : { mode: "required", capabilities: manifest.requestedCapabilities },
    origin: identity.origin,
    ...(manifest.guidedSetup === undefined ? {} : { guidedSetup: manifest.guidedSetup }),
    hostValues: manifest.hostValues ?? [],
    ...(manifest.secretSettings === undefined ? {} : { secretSettings: manifest.secretSettings }),
    ...(manifest.settings === undefined ? {} : { settings: manifest.settings }),
    machineUse: machineUseLines(manifest),
    program: entry.kind === "process" ? [entry.command, ...entry.args].join(" ") : undefined,
    files: [],
    commands: manifest.commands.map(({ name, description: about, icon, aliases }) => ({
      name,
      description: about,
      ...(icon === undefined ? {} : { icon }),
      ...(aliases === undefined ? {} : { aliases }),
    })),
    ...(manifest.displayName === undefined ? {} : { displayName: manifest.displayName }),
    ...(manifest.menus === undefined || manifest.menus.length === 0
      ? {}
      : { menus: manifest.menus }),
    ...(manifest.clientSurfaces === undefined ? {} : { clientSurfaces: manifest.clientSurfaces }),
    ...(manifest.ui.modes === undefined ? {} : { modes: manifest.ui.modes }),
    ...(manifest.provides === undefined || manifest.provides.length === 0
      ? {}
      : { provides: manifest.provides }),
    tools: manifest.tools.map((tool) => {
      const title = manifest.toolTitles?.[tool.contributionId];
      return {
        name: tool.contributionId,
        description: tool.description,
        ...(title === undefined ? {} : { title }),
        ...(tool.consent.everyCall ? { everyCall: true as const } : {}),
      };
    }),
    surfaces: { statusSegments: [], actions: [] },
  };
}

const guard = async (work: () => Promise<void>): Promise<ControlResult> => {
  try {
    await work();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
};

/** What the runtime connection needs to build the manager: the checkout it reads and the person's policy. */
export interface ExtensionsOptions {
  readonly checkout: Checkout | undefined;
  readonly policy: () => ExtensionPolicy;
  /** A person looks at this window: what it queues waits while no such window is attached. */
  readonly interactive?: boolean;
  /** Whether the person skips approval for delegation tools; read on each request. */
  readonly autoApprove?: () => boolean;
  /** Called after an install, enable, disable or removal went through. */
  readonly refresh?: () => Promise<void>;
}

/**
 * The extension manager over the runtime's plugin installer: it lists what the runtime has
 * installed, reviews an archive (permissions, commands, tools, files, anything it would fetch),
 * and installs exactly the review the person approved. The runtime keeps the receipts, activates
 * the package and refuses a stale review or an archive that changed after it.
 */
export function peerExtensions(
  deps: ExtensionsOptions & {
    readonly plugins: PluginManagementPeer;
    readonly contributions: ContributionFeed;
  },
): ExtensionsSource {
  const { plugins, contributions, checkout } = deps;
  const pending = new Map<string, { review: ExtensionReview; origin: string }>();
  // A folder's freshly packed archive: the runtime reads it again at install, so it outlives the
  // review. The next review replaces it, so at most one stays in the temporary folder.
  let packed: string | undefined;
  const dropPacked = () => {
    if (packed !== undefined) rmSync(packed, { recursive: true, force: true });
    packed = undefined;
  };
  // A change to the packages moves the runtime's selection revision; the next send needs the new one.
  const run = async (work: () => Promise<void>): Promise<ControlResult> => {
    const result = await guard(work);
    if (!result.ok) return result;
    return guard(async () => deps.refresh?.());
  };
  const catalogEntry = (origin: string, id: string) =>
    checkout?.catalog.packages.find((entry) => entry.id === id && entry.origin === origin);
  const find = async (id: string, origin?: string) => {
    const item = (await plugins.listPlugins()).packages.find(
      ({ binding: { manifest } }) =>
        manifest.identity.id === id &&
        (origin === undefined || manifest.identity.origin === origin),
    );
    if (item === undefined) throw new Error("that extension is not installed");
    return item;
  };

  return {
    async list(): Promise<ExtensionListing> {
      try {
        const records = contributions.records();
        const { packages } = await plugins.listPlugins();
        const installed = packages.map((item): InstalledExtension => {
          const { identity } = item.binding.manifest;
          const entry = catalogEntry(identity.origin, identity.id);
          const problem =
            item.update?.state === "refused"
              ? item.update.reason
              : item.state === "failed"
                ? `the runtime could not keep it running: ${item.remaining.join("; ")}`
                : item.state === "removal-incomplete"
                  ? `removal is incomplete: ${item.remaining.join(", ")}`
                  : // A running package lists the views the runtime refused from it.
                    item.state === "active" && item.remaining.length > 0
                    ? item.remaining.join("; ")
                    : undefined;
          return {
            ...detailsOf(item.binding.manifest, entry?.description ?? identity.origin),
            surfaces: surfacesOf(records, identity.origin, identity.id),
            enabled: item.enabled,
            trust: item.label,
            ...(item.state === "failed" ? { failed: true } : {}),
            ...(item.permission === undefined ? {} : { permission: item.permission }),
            ...(entry === undefined ? {} : { source: { kind: "catalog", id: entry.id } as const }),
            ...(item.update === undefined ? {} : { update: item.update }),
            data: {
              namespaces: item.stateData.namespaces.map(({ profileId, namespace }) => ({
                profile: profileId,
                namespace,
              })),
              unattributed: item.stateData.unattributed,
            },
            ...(problem === undefined ? {} : { problem }),
          };
        });
        return {
          ok: true,
          installed,
          offers: (checkout?.catalog.packages ?? []).map(({ id, version, description }) => ({
            id,
            version,
            description,
          })),
          bundles: checkout?.bundles ?? [],
        };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
    async review(target: ExtensionTarget): Promise<ExtensionReviewResult> {
      let read: string | undefined;
      try {
        const archive = archiveOf(target, checkout);
        read = archive.path;
        dropPacked();
        if (archive.packedFrom !== undefined) packed = dirname(archive.path);
        const reviewed = await plugins.reviewPlugin(archive.path, archive.sha256);
        const { manifest } = reviewed.binding;
        if (archive.entry !== undefined && !catalogManifestMatches(archive.entry, manifest)) {
          return {
            ok: false,
            reason:
              "the package does not match the catalog's identity, version and manifest; not reviewed",
          };
        }
        const { origin, id } = manifest.identity;
        const installedVersion = (await plugins.listPlugins()).packages.find(
          ({ binding }) =>
            binding.manifest.identity.id === id && binding.manifest.identity.origin === origin,
        )?.binding.manifest.identity.version;
        const downloads = [
          ...(reviewed.provisioning?.lines ?? []),
          ...(reviewed.provisioning?.unavailable ?? []).map((line) => `unavailable: ${line}`),
        ];
        const review: ExtensionReview = {
          token: reviewed.reviewId,
          target,
          details: {
            ...detailsOf(manifest, archive.entry?.description ?? origin),
            files: archive.files,
            trust: reviewed.label,
          },
          installedVersion,
          ...(reviewed.registry.status === "observed"
            ? {
                collisions: reviewed.registry.collisions.map(({ profileId, name, owners }) => ({
                  profile: profileId,
                  name,
                  owners: owners.map((o) => `${o.origin}/${o.packageId}:${o.contributionId}`),
                })),
              }
            : {}),
          fetch: {
            from: archive.packedFrom ?? archive.path,
            sha256: archive.sha256,
            ...(archive.entry === undefined ? {} : { pinned: archive.entry.artifactSha256 }),
            ...(downloads.length === 0 ? {} : { downloads }),
          },
        };
        pending.set(review.token, { review, origin });
        return { ok: true, review };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // A folder is reviewed through the archive inside it, which may be older than its source: say which.
        return { ok: false, reason: read === undefined ? reason : `${reason} (archive: ${read})` };
      }
    },
    install(token, options) {
      return run(async () => {
        const held = pending.get(token);
        if (held === undefined) throw new Error("review the package first");
        pending.delete(token);
        const after = await plugins.approvePlugin(token, options).finally(dropPacked);
        const { id } = held.review.details;
        const staged = after.packages.find(({ binding }) => binding.manifest.identity.id === id);
        // An update starts the new version beside the old one; settle the old one's work.
        if (staged?.update !== undefined && !["done", "refused"].includes(staged.update.state)) {
          await plugins.settlePluginUpdate(held.origin, id, deps.policy().settleMode);
        }
      });
    },
    setEnabled: (id, enabled) =>
      run(async () => {
        const { binding } = await find(id);
        const { origin } = binding.manifest.identity;
        await plugins.setPluginEnabled(origin, id, deps.policy().enableScope, enabled);
      }),
    restart: (id) =>
      run(async () => {
        const { binding } = await find(id);
        await plugins.restartPlugin(binding.manifest.identity.origin, id);
      }),
    givePermission: (id) =>
      run(async () => {
        const { binding } = await find(id);
        await plugins.answerPluginPermission(binding.manifest.identity.origin, id, "allow");
      }),
    settleUpdate: (id, mode) =>
      run(async () => {
        const { binding } = await find(id);
        await plugins.settlePluginUpdate(binding.manifest.identity.origin, id, mode);
      }),
    remove: (id, options?: RemoveOptions) =>
      run(async () => {
        const { binding } = await find(id, options?.origin);
        const { settleMode, purgeOnRemove } = deps.policy();
        const result = await plugins.removePlugin(
          binding.manifest.identity.origin,
          id,
          settleMode,
          true,
          options?.purge ?? purgeOnRemove,
        );
        if (result.status !== "removed") {
          throw new Error(`removal is incomplete: ${result.remaining.join(", ")}`);
        }
      }),
    resources: async () =>
      ((await plugins.pluginResources?.()) ?? []).map(({ packageId, ...rest }) => ({
        id: packageId,
        ...rest,
      })),
    onChanged: (listener) => contributions.subscribe(listener),
  };
}
