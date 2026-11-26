import { createHash } from "node:crypto";
import { realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";

/** A workspace remembers identity only, never a provider, credential, or draft. */
export function workspaceProfileSelection(stateDirectory: string, workspaceDirectory: string) {
  const workspace = createHash("sha256").update(realpathSync(workspaceDirectory)).digest("hex");
  const path = join(
    openPrivateSubdirectory(stateDirectory, workspaceDirectory, "selection"),
    `${workspace}.json`,
  );
  return {
    read(): string | undefined {
      const value = readPrivateJson(path, 4096);
      if (value === undefined) return undefined;
      if (
        value === null ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        Object.keys(value).length !== 2 ||
        !("version" in value) ||
        value.version !== 1 ||
        !("profileId" in value) ||
        typeof value.profileId !== "string" ||
        !value.profileId ||
        value.profileId.length > 256 ||
        value.profileId.includes("\0")
      )
        throw new TypeError(`Invalid workspace profile selection; restore or remove ${path}.`);
      return value.profileId;
    },
    remember(profileId: string): void {
      writePrivateJsonAtomic(path, { version: 1, profileId }, 4096);
    },
  };
}

export interface RememberedModel {
  readonly profileId: string;
  readonly credentialReference: string;
  readonly modelReference: string;
  /** The JSON text of the model controls (effort/thinking), absent when none were set. */
  readonly modelControls?: string;
}

const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= limit && !value.includes("\0");

/**
 * The model a workspace's session chose without saving it to the profile, kept so a runtime
 * restart resumes on it. Saving or discarding the profile draft forgets it. Identity and
 * references only; never a credential.
 */
export function workspaceModelSelection(stateDirectory: string, workspaceDirectory: string) {
  const workspace = createHash("sha256").update(realpathSync(workspaceDirectory)).digest("hex");
  const path = join(
    openPrivateSubdirectory(stateDirectory, workspaceDirectory, "selection"),
    `${workspace}.model.json`,
  );
  return {
    read(profileId: string): RememberedModel | undefined {
      let value: unknown;
      try {
        value = readPrivateJson(path, 8192);
      } catch {
        return undefined; // a damaged memory must never stop the runtime; the choice is asked again
      }
      if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
      const record = value as Record<string, unknown>;
      const { version, credentialReference, modelReference, modelControls } = record;
      return record["profileId"] === profileId &&
        version === 1 &&
        text(credentialReference, 256) &&
        text(modelReference, 256) &&
        (modelControls === undefined || text(modelControls, 2048))
        ? {
            profileId,
            credentialReference,
            modelReference,
            ...(modelControls === undefined ? {} : { modelControls }),
          }
        : undefined;
    },
    remember(model: RememberedModel): void {
      writePrivateJsonAtomic(path, { version: 1, ...model }, 8192);
    },
    forget(profileId: string): void {
      if (this.read(profileId) !== undefined) rmSync(path, { force: true });
    },
  };
}
