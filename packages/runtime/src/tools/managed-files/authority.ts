import { resolve } from "node:path";
import {
  type ManagedFileOwnerPort,
  type ManagedFileUserPolicy,
  type PermissionGrant,
} from "./types.ts";
import { inside, nonEmptyText, relativeParts } from "./identity.ts";

export function permissionGrants(
  root: string,
  policy: ManagedFileUserPolicy,
): readonly PermissionGrant[] {
  return Object.freeze(
    policy.grants.map((grant) => {
      const id = nonEmptyText(grant.id, "permission grant id");
      const directoryParts = relativeParts(grant.directory, "permission directory", true);
      const directory = resolve(root, ...directoryParts);
      if (!inside(root, directory))
        throw new TypeError("permission directory must stay inside the managed root");
      const operations = new Set(grant.operations);
      if (
        operations.size === 0 ||
        [...operations].some((op) => op !== "read" && op !== "edit" && op !== "write")
      ) {
        throw new TypeError("permission grant must name supported file operations");
      }
      return Object.freeze({ id, directory, operations });
    }),
  );
}

export async function ownerIsRevoked(
  owner: ManagedFileOwnerPort,
  ...ids: readonly string[]
): Promise<boolean> {
  try {
    for (const id of ids) if (await owner.isRevoked(id)) return true;
    return false;
  } catch {
    return true;
  }
}

export function ownerHasCurrentAuthority(
  owner: ManagedFileOwnerPort,
  ...ids: readonly string[]
): boolean {
  try {
    return !owner.isRevokedNow(...ids);
  } catch {
    return false;
  }
}
