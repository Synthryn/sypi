import { AccountResets, SavedResetError } from "../../account-resets.ts";
import { identifier, objectParams, response, rpcError } from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

/**
 * Saved rate-limit resets. Listing is read-only. Spending is a person's act: it needs a connection
 * that authenticated as a user client window (`controllingUsers`; the router's `userOnly` keeps
 * plugin and model principals out), because internal paths (wake, plugin channel, queued run, command callbacks) re-enter
 * dispatch as "user" on synthetic connection ids that never join that set.
 */
export async function handleAccountResetRequest(
  ctx: RuntimeContext,
  { call, connectionId }: DispatchRequest,
): Promise<DispatchResult> {
  if (call.method !== "client.account.resets" && call.method !== "client.account.spendReset")
    return UNHANDLED;
  const spending = call.method === "client.account.spendReset";
  if (spending && !ctx.controllingUsers.has(connectionId))
    return rpcError(call, -32001, "spending a saved reset requires a person's client window");
  const params = objectParams(
    call.params,
    spending ? ["accountId", "creditId", "confirm"] : ["accountId"],
  );
  const accountId = params?.["accountId"];
  const creditId = params?.["creditId"];
  if (
    !params ||
    !identifier(accountId) ||
    (spending && (!identifier(creditId) || params["confirm"] !== true))
  )
    return rpcError(
      call,
      -32602,
      spending
        ? "spendReset needs accountId, creditId and confirm: true"
        : "resets needs accountId",
    );
  const resets = new AccountResets(ctx.accounts.auth, ctx.accounts.fetcher);
  try {
    return response(
      call,
      spending && identifier(creditId)
        ? { accountId, creditId, outcome: await resets.spend(accountId, creditId) }
        : await resets.list(accountId),
    );
  } catch (error) {
    if (error instanceof SavedResetError) return rpcError(call, -32010, error.message);
    throw error;
  }
}
