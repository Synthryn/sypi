import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

/** A workspace remembers identity only, never a provider, credential, or draft. */
export function workspaceProfileSelection(stateDirectory: string, workspaceDirectory: string) {
  const workspace = createHash("sha256").update(realPath(workspaceDirectory)).digest("hex");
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
