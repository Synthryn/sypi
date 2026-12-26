import type { ChildRoleBinding } from "../../../protocol/src/child-work-contract.ts";
import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const READ_TOOLS = ["read", "search", "workspace_search", "glob"];

/**
 * Enabling a package whose manifest suggests child roles, in a profile that binds none of its
 * roles, binds the suggestions to the profile's own model. `read` brings the other read-only
 * file tools with it, and applies only where the host already holds a read grant. Explicit bindings are never touched.
 */
export function withDefaultChildRoles(
  stored: unknown,
  manifest: Pick<PluginManifest, "identity" | "childRoles">,
  auth: unknown,
  readGrantIds: readonly string[],
): unknown {
  const suggestions = manifest.childRoles ?? [];
  if (suggestions.length === 0 || !record(auth)) return stored;
  const { credentialReference, modelReference } = auth;
  if (typeof credentialReference !== "string" || typeof modelReference !== "string") return stored;
  const { origin, id: packageId } = manifest.identity;
  const base = record(stored) ? stored : {};
  const existing = Array.isArray(base["roles"]) ? (base["roles"] as ChildRoleBinding[]) : [];
  if (existing.some((role) => role.origin === origin && role.packageId === packageId))
    return stored;
  const files = readGrantIds.length > 0;
  const roles = suggestions.flatMap(({ contributionIds, tools, ...role }) =>
    contributionIds.map((contributionId): ChildRoleBinding => ({
      origin,
      packageId,
      contributionId,
      roleId: role.roleId,
      label: role.label,
      instructions: role.instructions,
      revision: "default-1",
      credentialReference,
      modelReference,
      effort: null,
      tools: tools
        .flatMap((tool) => (tool !== "read" ? [tool] : files ? READ_TOOLS : []))
        .map((id) => ({ kind: "core" as const, id })),
      fileGrantIds: files && tools.includes("read") ? [...readGrantIds] : [],
    })),
  );
  return { ...base, roles: [...existing, ...roles] };
}
