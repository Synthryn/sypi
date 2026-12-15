import { oneOf } from "../../protocol/src/value-guards.ts";
import { checkedAs } from "./remote-profile-peer/wire.ts";
import { isManifest } from "../../runtime/src/plugins/manifest-cache.ts";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  approvalBinding,
  type ApprovalBinding,
} from "../../runtime/src/plugins/install-receipts.ts";
import { validatePluginManifestGraph } from "../../runtime/src/plugins/manifest.ts";
import type {
  InstalledPlugins,
  PluginInstallReview,
} from "../../runtime/src/service/plugin-management.ts";
import type { ControlObject } from "../../protocol/src/session-contract.ts";
import { isPluginHostId } from "../../protocol/src/plugin-host-guards.ts";
import type { PluginRemovalResult } from "../../runtime/src/plugins/removal.ts";
import type { NetworkDestination } from "../../runtime/src/plugins/backends/destinations.ts";

export interface PluginResources {
  readonly origin: string;
  readonly packageId: string;
  readonly memoryBytes: number;
  /** `"js"` when a plugin thread's share is its JavaScript heap, not its resident memory. */
  readonly memoryScope?: "js";
  /** Whole thousandths of one core; absent until a second reading exists. */
  readonly cpuPermille?: number;
  /** Reasons of the plugin's open keep-alive holds; absent when none is open. */
  readonly holds?: readonly string[];
}

export interface PluginManagementPeer {
  listNetworkDestinations?(): Promise<readonly NetworkDestination[]>;
  setNetworkDestination?(
    destination: Omit<NetworkDestination, "revision">,
  ): Promise<readonly NetworkDestination[]>;
  removeNetworkDestination?(id: string): Promise<readonly NetworkDestination[]>;
  /** Store a secret for destinations that name this `credentialReference`; never read back. */
  setNetworkCredential?(
    reference: string,
    value: string,
    scheme:
      | "token"
      | "Bearer"
      | "Bot"
      | "Token token="
      | "plain"
      | "X-API-Key"
      | "X-Subscription-Token"
      | "basic",
  ): Promise<boolean>;
  clearNetworkCredential?(reference: string): Promise<boolean>;
  networkCredentialStored?(reference: string): Promise<boolean>;
  listPlugins(): Promise<InstalledPlugins>;
  /** Memory and recent CPU of each running package; a package that is not running is absent. */
  pluginResources?(): Promise<readonly PluginResources[]>;
  reviewPlugin(artifactPath: string, sha256: string): Promise<PluginInstallReview>;
  /** `enable: false` installs the package and its permissions but leaves it off for the profile, in one step. */
  approvePlugin(
    reviewId: string,
    options?: { readonly enable?: boolean },
  ): Promise<InstalledPlugins>;
  /** Review the replacement bytes; approval of the returned review commits the next generation. */
  updatePlugin(artifactPath: string, sha256: string): Promise<PluginInstallReview>;
  settlePluginUpdate(
    origin: string,
    packageId: string,
    mode: "drain" | "cancel",
  ): Promise<InstalledPlugins>;
  removePlugin(
    origin: string,
    packageId: string,
    mode: "drain" | "cancel",
    uninstall: boolean,
    purge?: boolean,
  ): Promise<PluginRemovalResult>;
  setPluginEnabled(
    origin: string,
    packageId: string,
    scope: "profile" | "project" | "global",
    enabled: boolean | null,
  ): Promise<InstalledPlugins>;
  restartPlugin(origin: string, packageId: string): Promise<InstalledPlugins>;
  /**
   * Answers whether a plugin granted only in another folder may work in every folder; the answer
   * holds for every folder. Refused when nothing holds the plugin back in this window's folder.
   */
  answerPluginPermission(
    origin: string,
    packageId: string,
    choice: "allow" | "deny",
  ): Promise<InstalledPlugins>;
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}
function isRegistryInspection(value: unknown): boolean {
  if (!object(value) || value["scope"] !== "active-plugin-commands") return false;
  if (value["status"] === "unavailable") return exact(value, ["status", "scope"]);
  return (
    value["status"] === "observed" &&
    exact(value, ["status", "scope", "collisions"]) &&
    Array.isArray(value["collisions"]) &&
    value["collisions"].length <= 4096 &&
    value["collisions"].every(
      (collision: unknown) =>
        object(collision) &&
        exact(collision, ["profileId", "name", "owners"]) &&
        isPluginHostId(collision["profileId"]) &&
        isPluginHostId(collision["name"]) &&
        Array.isArray(collision["owners"]) &&
        collision["owners"].length >= 2 &&
        collision["owners"].length <= 4096 &&
        collision["owners"].every(
          (owner: unknown) =>
            object(owner) &&
            exact(owner, ["origin", "packageId", "contributionId"]) &&
            [owner["origin"], owner["packageId"], owner["contributionId"]].every(isPluginHostId),
        ),
    )
  );
}
function impactText(entry: unknown, maximum: number): boolean {
  return typeof entry === "string" && entry.length > 0 && entry.length <= maximum;
}
function impactCount(entry: unknown): boolean {
  return typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0;
}
function impactObservation(entry: unknown): entry is Record<string, unknown> {
  return (
    object(entry) &&
    exact(entry, ["bytes", "estimatedTokens", "sha256"]) &&
    impactCount(entry["bytes"]) &&
    impactCount(entry["estimatedTokens"]) &&
    typeof entry["sha256"] === "string" &&
    /^sha256:[a-f0-9]{64}$/u.test(entry["sha256"])
  );
}
function impactNotes(entry: unknown): boolean {
  return (
    Array.isArray(entry) &&
    entry.length <= 256 &&
    entry.every((note: unknown) => impactText(note, 2048))
  );
}
function isRequestImpact(value: unknown): boolean {
  if (!object(value) || value["scope"] !== "first-turn-normal-core-envelope") return false;
  if (value["status"] === "unobservable")
    return exact(value, ["status", "scope", "reason"]) && impactText(value["reason"], 1024);
  if (
    value["status"] !== "estimated" ||
    !exact(value, [
      "status",
      "scope",
      "model",
      "family",
      "comparisonInput",
      "tokenSource",
      "before",
      "after",
      "delta",
      "variable",
      "unobservable",
    ]) ||
    !impactText(value["model"], 512) ||
    !impactText(value["family"], 64) ||
    !impactText(value["comparisonInput"], 4096) ||
    !impactText(value["tokenSource"], 1024) ||
    !impactObservation(value["before"]) ||
    !impactObservation(value["after"]) ||
    !object(value["delta"]) ||
    !exact(value["delta"], ["bytes", "estimatedTokens"]) ||
    !impactNotes(value["variable"]) ||
    !impactNotes(value["unobservable"])
  )
    return false;
  return (
    value["delta"]["bytes"] ===
      Number(value["after"]["bytes"]) - Number(value["before"]["bytes"]) &&
    value["delta"]["estimatedTokens"] ===
      Number(value["after"]["estimatedTokens"]) - Number(value["before"]["estimatedTokens"])
  );
}
function requireIds(...values: unknown[]): void {
  if (!values.every(isPluginHostId)) throw new TypeError("invalid plugin identifier");
}
function isApprovalBinding(value: unknown): value is ApprovalBinding {
  if (!object(value) || !isManifest(value["manifest"]) || typeof value["sha256"] !== "string")
    return false;
  try {
    return isDeepStrictEqual(
      structuredClone(value),
      approvalBinding({ manifest: value["manifest"], sha256: value["sha256"] }),
    );
  } catch {
    return false;
  }
}
function assertInstalledPlugins(value: unknown): asserts value is InstalledPlugins {
  if (
    !object(value) ||
    !exact(value, ["generation", "packages"]) ||
    !isPluginHostId(value["generation"]) ||
    !Array.isArray(value["packages"]) ||
    value["packages"].length > 128 ||
    !value["packages"].every(
      (item: unknown) =>
        object(item) &&
        exact(item, [
          "binding",
          "label",
          "enabled",
          "state",
          "remaining",
          "stateData",
          "source",
          "global",
          "project",
          ...(Object.hasOwn(item, "update") ? ["update"] : []),
          ...(Object.hasOwn(item, "permission") ? ["permission"] : []),
        ]) &&
        ["active", "disabled", "failed", "removal-incomplete", "needs-permission"].includes(
          String(item["state"]),
        ) &&
        // Only a package held back in this folder says where it has permission.
        (item["state"] === "needs-permission"
          ? object(item["permission"]) &&
            exact(item["permission"], ["folder", "refused"]) &&
            impactText(item["permission"]["folder"], 65536) &&
            typeof item["permission"]["refused"] === "boolean"
          : item["permission"] === undefined) &&
        (item["update"] === undefined ||
          (object(item["update"]) &&
            exact(item["update"], [
              "state",
              "runs",
              "writers",
              ...(Object.hasOwn(item["update"], "reason") ? ["reason"] : []),
            ]) &&
            ["staged", "activating", "draining", "done", "refused"].includes(
              String(item["update"]["state"]),
            ) &&
            impactCount(item["update"]["runs"]) &&
            impactCount(item["update"]["writers"]) &&
            (item["update"]["state"] === "refused"
              ? impactText(item["update"]["reason"], 65536)
              : item["update"]["reason"] === undefined ||
                (["done", "draining"].includes(String(item["update"]["state"])) &&
                  impactText(item["update"]["reason"], 65536))))) &&
        Array.isArray(item["remaining"]) &&
        item["remaining"].length <= 128 &&
        item["remaining"].every(
          (resource: unknown) => typeof resource === "string" && resource.length <= 65536,
        ) &&
        object(item["stateData"]) &&
        exact(item["stateData"], ["namespaces", "unattributed"]) &&
        typeof item["stateData"]["unattributed"] === "boolean" &&
        Array.isArray(item["stateData"]["namespaces"]) &&
        item["stateData"]["namespaces"].every(
          (namespace: unknown) =>
            object(namespace) &&
            exact(namespace, ["profileId", "namespace"]) &&
            isPluginHostId(namespace["profileId"]) &&
            isPluginHostId(namespace["namespace"]),
        ) &&
        isApprovalBinding(item["binding"]) &&
        typeof item["label"] === "string" &&
        typeof item["enabled"] === "boolean" &&
        ["project", "global", "inherit"].includes(String(item["source"])) &&
        (item["global"] === null || typeof item["global"] === "boolean") &&
        (item["project"] === null || typeof item["project"] === "boolean"),
    )
  )
    throw new Error("invalid installed plugin response");
}
function installed(value: unknown): InstalledPlugins {
  assertInstalledPlugins(value);
  const manifests = value.packages.map(({ binding }) => binding.manifest);
  if (
    validatePluginManifestGraph(
      manifests,
      manifests.map(({ identity }) => identity),
    ).status !== "disclosed"
  )
    throw new Error("invalid installed plugin graph");
  return value;
}
function isResources(item: unknown): item is PluginResources {
  return (
    object(item) &&
    isPluginHostId(item["origin"]) &&
    isPluginHostId(item["packageId"]) &&
    impactCount(item["memoryBytes"]) &&
    (item["memoryScope"] === undefined || item["memoryScope"] === "js") &&
    (item["cpuPermille"] === undefined || impactCount(item["cpuPermille"])) &&
    (item["holds"] === undefined ||
      (Array.isArray(item["holds"]) && item["holds"].every((reason) => typeof reason === "string")))
  );
}
function resources(value: unknown): readonly PluginResources[] {
  if (!object(value) || !Array.isArray(value["packages"]) || !value["packages"].every(isResources))
    throw new Error("invalid plugin resources");
  return value["packages"];
}
function isDestination(item: unknown): item is NetworkDestination {
  return (
    object(item) &&
    isPluginHostId(item["id"]) &&
    isPluginHostId(item["revision"]) &&
    typeof item["url"] === "string" &&
    oneOf(["POST", "GET", "PATCH", "PUT", "DELETE"], item["method"]) &&
    typeof item["allowPrivateAddresses"] === "boolean" &&
    typeof item["loopbackDevelopment"] === "boolean" &&
    (item["credentialReference"] === null || isPluginHostId(item["credentialReference"])) &&
    (item["urlPrefix"] === undefined || typeof item["urlPrefix"] === "boolean") &&
    (item["returnCredentialedResponseBody"] === undefined ||
      typeof item["returnCredentialedResponseBody"] === "boolean") &&
    (item["maxResponseBytes"] === undefined || typeof item["maxResponseBytes"] === "number") &&
    (item["maxFileBytes"] === undefined || typeof item["maxFileBytes"] === "number") &&
    (item["ca"] === undefined || typeof item["ca"] === "string")
  );
}
function destinations(value: unknown): readonly NetworkDestination[] {
  if (!object(value) || !exact(value, ["destinations"]) || !Array.isArray(value["destinations"]))
    throw new Error("invalid destination response");
  const items: readonly unknown[] = value["destinations"];
  if (!items.every(isDestination)) throw new Error("invalid destination response");
  return items;
}

function storedFlag(value: unknown): boolean {
  if (!object(value) || !exact(value, ["stored"]) || typeof value["stored"] !== "boolean")
    throw new Error("invalid credential response");
  return value["stored"];
}

export function pluginManagementMethods(
  call: (method: string, params: ControlObject) => Promise<unknown>,
): PluginManagementPeer {
  return {
    async listNetworkDestinations() {
      return destinations(await call("client.network.destinations.list", {}));
    },
    async setNetworkDestination(destination) {
      return destinations(await call("client.network.destinations.set", { destination }));
    },
    async removeNetworkDestination(id) {
      return destinations(await call("client.network.destinations.remove", { id }));
    },
    async setNetworkCredential(reference, value, scheme) {
      return storedFlag(await call("client.network.credential.set", { reference, value, scheme }));
    },
    async clearNetworkCredential(reference) {
      return storedFlag(await call("client.network.credential.clear", { reference }));
    },
    async networkCredentialStored(reference) {
      return storedFlag(await call("client.network.credential.status", { reference }));
    },
    async pluginResources() {
      return resources(await call("client.plugins.resources", {}));
    },
    async listPlugins() {
      return installed(await call("client.plugins.list", {}));
    },
    async reviewPlugin(artifactPath, sha256) {
      if (
        typeof artifactPath !== "string" ||
        !artifactPath.endsWith(".tgz") ||
        !/^sha256:[a-f0-9]{64}$/u.test(sha256)
      )
        throw new TypeError("invalid plugin artifact");
      // RPC objects have null prototypes; compare their JSON data, not parser prototypes.
      const value = structuredClone(await call("client.plugins.review", { artifactPath, sha256 }));
      if (
        !object(value) ||
        !exact(
          value,
          Object.hasOwn(value, "provisioning")
            ? [
                "reviewId",
                "label",
                "binding",
                "impact",
                "registry",
                "requestImpact",
                "provisioning",
              ]
            : ["reviewId", "label", "binding", "impact", "registry", "requestImpact"],
        ) ||
        !(
          value["provisioning"] === undefined ||
          (object(value["provisioning"]) &&
            exact(value["provisioning"], ["lines", "unavailable"]) &&
            [value["provisioning"]["lines"], value["provisioning"]["unavailable"]].every(
              (list) =>
                Array.isArray(list) &&
                list.length <= 64 &&
                list.every((line: unknown) => typeof line === "string" && line.length <= 2048),
            ))
        ) ||
        !isRegistryInspection(value["registry"]) ||
        !isRequestImpact(value["requestImpact"]) ||
        !isPluginHostId(value["reviewId"]) ||
        typeof value["label"] !== "string" ||
        !isApprovalBinding(value["binding"]) ||
        !object(value["impact"]) ||
        value["impact"]["status"] !== "inspection-only"
      )
        throw new Error("invalid plugin review response");
      // The impact reader's complete declaration graph is validated independently of its prose.
      const impact = value["impact"];
      const reviewedManifest = value["binding"].manifest;
      const declared = impact["declared"];
      if (
        !object(declared) ||
        !Array.isArray(declared["manifests"]) ||
        !declared["manifests"].every(isManifest)
      )
        throw new Error("invalid plugin impact response");
      const manifests = declared["manifests"];
      const graph = validatePluginManifestGraph(
        manifests,
        manifests.map(({ identity }) => identity),
      );
      const qualification = declared["qualification"];
      if (
        graph.status !== "disclosed" ||
        !exact(declared, ["status", "manifests", "impact", "qualification"]) ||
        declared["status"] !== "disclosed" ||
        !isDeepStrictEqual(declared["impact"], graph.impact) ||
        !object(qualification) ||
        !(qualification["status"] === "matched-supplied-inputs"
          ? exact(qualification, ["status"])
          : qualification["status"] === "unqualified" &&
            exact(qualification, ["status", "missing"]) &&
            Array.isArray(qualification["missing"]) &&
            qualification["missing"].every((entry: unknown) => typeof entry === "string")) ||
        !exact(impact, [
          "status",
          "metadataIdentity",
          "declared",
          "review",
          "installReady",
          "authorizesInstallation",
          "dependencyScope",
          "missing",
        ]) ||
        impact["installReady"] !== false ||
        impact["authorizesInstallation"] !== false ||
        impact["dependencyScope"] !== "declared-metadata-only" ||
        !Array.isArray(impact["missing"]) ||
        impact["missing"].length > 128 ||
        !impact["missing"].every(
          (entry: unknown) => typeof entry === "string" && entry.length <= 1024,
        ) ||
        !isDeepStrictEqual(impact["metadataIdentity"], {
          kind: "sha256-selected-declared-metadata",
          digest: `sha256:${createHash("sha256").update(JSON.stringify(declared)).digest("hex")}`,
        }) ||
        !isDeepStrictEqual(
          impact["review"],
          manifests.map((manifest) => ({
            identity: manifest.identity,
            signature: "unsigned",
            executionTrust:
              manifest.entry.kind === "process" ? "user-full-access" : "declarative-only",
            richRenderers: manifest.ui.richRenderers ?? [],
            permissions:
              manifest.permissionMode === "inherit-profile"
                ? { mode: "inherit-profile" }
                : { mode: "required", capabilities: manifest.requestedCapabilities },
          })),
        ) ||
        value["binding"].sha256 !== sha256 ||
        !manifests.some((manifest) => isDeepStrictEqual(manifest, reviewedManifest))
      )
        throw new Error("invalid plugin impact graph");
      // Funnel kept: impact and registry are checked by helpers that return boolean, not a type predicate for each nested interface.
      return checkedAs<PluginInstallReview>(value);
    },
    async approvePlugin(reviewId, options) {
      requireIds(reviewId);
      return installed(
        await call("client.plugins.approve", {
          reviewId,
          ...(options?.enable === false ? { enable: false } : {}),
        }),
      );
    },
    async setPluginEnabled(origin, packageId, scope, enabled) {
      requireIds(origin, packageId);
      if (
        !["profile", "project", "global"].includes(scope) ||
        (enabled !== null && typeof enabled !== "boolean")
      )
        throw new TypeError("invalid plugin enablement");
      return installed(
        await call("client.plugins.enabled.set", { origin, packageId, scope, enabled }),
      );
    },
    async restartPlugin(origin, packageId) {
      requireIds(origin, packageId);
      return installed(await call("client.plugins.restart", { origin, packageId }));
    },
    async answerPluginPermission(origin, packageId, choice) {
      requireIds(origin, packageId);
      if (choice !== "allow" && choice !== "deny") throw new TypeError("invalid permission answer");
      return installed(await call("client.plugins.permission", { origin, packageId, choice }));
    },
    updatePlugin(artifactPath, sha256) {
      return this.reviewPlugin(artifactPath, sha256);
    },
    async settlePluginUpdate(origin, packageId, mode) {
      requireIds(origin, packageId);
      if (mode !== "drain" && mode !== "cancel") throw new TypeError("invalid update mode");
      return installed(await call("client.plugins.update.settle", { origin, packageId, mode }));
    },
    async removePlugin(origin, packageId, mode, uninstall, purge = false) {
      requireIds(origin, packageId);
      if (
        !["drain", "cancel"].includes(mode) ||
        typeof uninstall !== "boolean" ||
        typeof purge !== "boolean" ||
        (purge && !uninstall)
      )
        throw new TypeError("invalid plugin removal");
      const value = await call("client.plugins.remove", {
        origin,
        packageId,
        mode,
        uninstall,
        purge,
      });
      if (
        !object(value) ||
        !exact(value, ["status", "remaining"]) ||
        !["removed", "removal-incomplete"].includes(String(value["status"])) ||
        !Array.isArray(value["remaining"]) ||
        value["remaining"].length > 128 ||
        !value["remaining"].every(
          (item: unknown) => typeof item === "string" && item.length <= 65536,
        ) ||
        (value["status"] === "removed") !== (value["remaining"].length === 0)
      )
        throw new Error("invalid plugin removal response");
      const remaining = value["remaining"].filter(
        (item): item is string => typeof item === "string",
      );
      return {
        status: value["status"] === "removed" ? "removed" : "removal-incomplete",
        remaining,
      };
    },
  };
}
