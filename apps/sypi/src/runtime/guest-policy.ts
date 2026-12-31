import type { PolicyResult, RuntimePolicy } from "./connect-shared.ts";
import { sendPolicy } from "./policy.ts";

/**
 * What a window on someone else's runtime (`--connect`) tells it: only what holds for its own
 * sessions, that they are private and which helper models were approved in them. The rest of the
 * policy (offline, redaction, limits, retries, the settings the agent reads) rules the whole
 * runtime, and model roles go into its profiles, so those stay its owner's. Silent while there is nothing to tell.
 */
export function guestPolicy(request: Parameters<typeof sendPolicy>[0]) {
  let told = false;
  return async ({ addresses, helperModels }: RuntimePolicy): Promise<PolicyResult> => {
    const { privateSessions } = addresses;
    if (!told && !privateSessions && helperModels === undefined) return { ok: true };
    const result = await sendPolicy(
      request,
      { privateSessions, ...(helperModels === undefined ? {} : { helperModels }) },
      "client.window.policy.set",
    );
    told ||= result.ok;
    return result;
  };
}
