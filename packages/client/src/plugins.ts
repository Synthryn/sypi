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

export interface PluginManagementPeer {
  listPlugins(): Promise<InstalledPlugins>;
  reviewPlugin(artifactPath: string, sha256: string): Promise<PluginInstallReview>;
  approvePlugin(reviewId: string): Promise<InstalledPlugins>;
  setPluginEnabled(
    origin: string,
    packageId: string,
    scope: "project" | "global",
    enabled: boolean | null,
  ): Promise<InstalledPlugins>;
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function binding(value: unknown): value is ApprovalBinding {
  if (!object(value) || !object(value["manifest"]) || typeof value["sha256"] !== "string")
    return false;
  try {
    const input = value as unknown as ApprovalBinding;
    return (
      validatePluginManifestGraph([input.manifest], [input.manifest.identity]).status ===
        "disclosed" && isDeepStrictEqual(input, approvalBinding(input))
    );
  } catch {
    return false;
  }
}
function installed(value: unknown): InstalledPlugins {
  if (
    !object(value) ||
    typeof value["generation"] !== "string" ||
    !Array.isArray(value["packages"]) ||
    value["packages"].length > 128 ||
    !value["packages"].every(
      (item: unknown) =>
        object(item) &&
        binding(item["binding"]) &&
        typeof item["label"] === "string" &&
        typeof item["enabled"] === "boolean" &&
        ["project", "global", "inherit"].includes(String(item["source"])) &&
        (item["global"] === null || typeof item["global"] === "boolean") &&
        (item["project"] === null || typeof item["project"] === "boolean"),
    )
  )
    throw new Error("invalid installed plugin response");
  return value as unknown as InstalledPlugins;
}
export function pluginManagementMethods(
  call: (method: string, params: ControlObject) => Promise<unknown>,
): PluginManagementPeer {
  return {
    async listPlugins() {
      return installed(await call("client.plugins.list", {}));
    },
    async reviewPlugin(artifactPath, sha256) {
      const value = await call("client.plugins.review", { artifactPath, sha256 });
      if (
        !object(value) ||
        typeof value["reviewId"] !== "string" ||
        typeof value["label"] !== "string" ||
        !binding(value["binding"]) ||
        !object(value["impact"]) ||
        value["impact"]["status"] !== "inspection-only"
      )
        throw new Error("invalid plugin review response");
      // The impact reader's complete declaration graph is validated independently of its prose.
      const impact = value["impact"];
      const declared = impact["declared"];
      if (
        !object(declared) ||
        !Array.isArray(declared["manifests"]) ||
        !declared["manifests"].every((manifest) => object(manifest) && object(manifest["identity"]))
      )
        throw new Error("invalid plugin impact response");
      const manifests = declared["manifests"] as ApprovalBinding["manifest"][];
      if (
        validatePluginManifestGraph(
          manifests,
          manifests.map(({ identity }) => identity),
        ).status !== "disclosed"
      )
        throw new Error("invalid plugin impact graph");
      return value as unknown as PluginInstallReview;
    },
    async approvePlugin(reviewId) {
      return installed(await call("client.plugins.approve", { reviewId }));
    },
    async setPluginEnabled(origin, packageId, scope, enabled) {
      return installed(
        await call("client.plugins.enabled.set", { origin, packageId, scope, enabled }),
      );
    },
  };
}
