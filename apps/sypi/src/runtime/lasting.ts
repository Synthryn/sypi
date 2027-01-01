import { LastingFailure } from "../../../../packages/client/src/lasting-failure.ts";
import { PrivateRuntimeRpcError } from "../../../../packages/client/src/remote-profile-peer/wire.ts";
import { FOLDER_REFUSED } from "../../../../packages/protocol/src/private-stream.ts";
import { SignInRefused } from "../../../../packages/client/src/sign-in-refused.ts";
import { UsageError } from "../cli/usage.ts";

/** Which credential the runtime said it does not accept, when `error` is about that. */
export function refusedCredential(error: unknown): string | undefined {
  for (let at = error; at instanceof Error; at = at.cause)
    if (at instanceof SignInRefused) return at.credential;
  return undefined;
}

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
