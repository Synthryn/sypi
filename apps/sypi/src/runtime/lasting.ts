import { LastingFailure } from "../../../../packages/client/src/lasting-failure.ts";
import { PrivateRuntimeRpcError } from "../../../../packages/client/src/remote-profile-peer/wire.ts";
import { FOLDER_REFUSED } from "../../../../packages/protocol/src/private-stream.ts";
import { UsageError } from "../cli/usage.ts";

/**
 * Whether connecting failed for a reason that stays until the person does something, so that trying
 * again is no use. Everything not known to be one may pass: the line, or a runtime just starting.
 */
export function isLasting(error: unknown): boolean {
  for (let at = error; at instanceof Error; at = at.cause) {
    if (at instanceof LastingFailure || at instanceof UsageError) return true;
    if (at instanceof PrivateRuntimeRpcError && at.code === FOLDER_REFUSED) return true;
    if ("code" in at && (at.code === "EACCES" || at.code === "EPERM")) return true;
  }
  return false;
}
