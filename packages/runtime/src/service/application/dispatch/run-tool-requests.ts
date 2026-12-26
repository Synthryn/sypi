import { MAX_ACTIVITY_TEXT } from "../../../../../protocol/src/event-contract.ts";
import { isRecord } from "../../../../../protocol/src/value-guards.ts";
import { AddressError } from "../../../addresses/types.ts";
import { builtinRedact } from "../../../tools/har/query.ts";
import { userAddressRun } from "../addresses.ts";
import type { AskAnswer } from "../../../tools/ask.ts";
import { objectParams, exactKeys, identifier, rpcError, response } from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleRunToolRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call } = rpcRequest;
  const { runTools } = ctx;

  if (call.method === "client.ask.hold") {
    const params = objectParams(call.params, ["askId"]);
    if (!params || !identifier(params["askId"])) return rpcError(call, -32602, "invalid question");
    return runTools.asks.hold(params["askId"])
      ? response(call, { status: "ok" })
      : rpcError(call, -32008, "that question is no longer waiting");
  }
  if (call.method === "client.ask.answer") {
    const params = objectParams(call.params, ["askId", "answer"]);
    const answer = params?.["answer"];
    const shape =
      isRecord(answer) &&
      exactKeys(answer, ["selected", "text"]) &&
      typeof answer["text"] === "string" &&
      Array.isArray(answer["selected"]) &&
      answer["selected"].every((label) => typeof label === "string");
    if (!params || !identifier(params["askId"]) || (answer !== null && !shape))
      return rpcError(call, -32602, "invalid answer");
    const verdict = runTools.asks.answer(
      params["askId"],
      answer === null ? null : (answer as unknown as AskAnswer),
    );
    if (verdict === "invalid") return rpcError(call, -32602, "invalid answer");
    return verdict === "accepted"
      ? response(call, { status: "ok" })
      : rpcError(call, -32008, "that question is no longer waiting");
  }
  if (call.method === "client.address.read") {
    const params = objectParams(call.params, ["address"]);
    const address = params?.["address"];
    const runtime = runTools.addresses.runtime;
    if (!params || typeof address !== "string" || address.length > 4096 || runtime === undefined)
      return rpcError(call, -32602, "invalid address request");
    try {
      const run = userAddressRun(ctx, rpcRequest.connectionId);
      // The person sees what the agent would: the same masks, and never a write.
      const text = await runtime.read(run, address);
      return response(call, { text: runTools.redactor.text("transcript", builtinRedact(text)) });
    } catch (error) {
      return rpcError(call, -32008, error instanceof AddressError ? error.message : "unavailable");
    }
  }
  if (call.method === "client.address.kinds") {
    const runtime = runTools.addresses.runtime;
    if (objectParams(call.params, []) === undefined || runtime === undefined)
      return rpcError(call, -32602, "invalid address request");
    try {
      // Core kinds and the live packages' own: what an address in a reply may name right now.
      return response(call, { kinds: runtime.kinds(userAddressRun(ctx, rpcRequest.connectionId)) });
    } catch (error) {
      return rpcError(call, -32008, error instanceof AddressError ? error.message : "unavailable");
    }
  }
  if (call.method === "client.jobs.state") {
    if (objectParams(call.params, []) === undefined)
      return rpcError(call, -32602, "invalid parameters");
    // Jobs belong to the workspace's runtime, not to the session a window shows.
    const jobs = runTools.jobs.listAll().map(({ sessionKey, job, unseen }) => ({
      sessionId: (JSON.parse(sessionKey) as [string, string, string])[2],
      ...job,
      unseen,
      tail: job.tail.slice(-MAX_ACTIVITY_TEXT),
    }));
    return response(call, { jobs });
  }
  if (call.method === "client.job.cancel") {
    const params = objectParams(call.params, ["jobId"]);
    if (!params || !identifier(params["jobId"])) return rpcError(call, -32602, "invalid job");
    const owner = runTools.jobs.owner(params["jobId"]);
    if (owner !== undefined && runTools.jobs.cancel(owner, params["jobId"]))
      return response(call, { status: "cancelling" });
    // A package's job without a stop handler is still running; it just has nothing to stop it with.
    return rpcError(
      call,
      -32008,
      runTools.jobs.get(owner ?? "", params["jobId"])?.status === "running"
        ? "that job has no stop; its package ends it"
        : "that job is not running",
    );
  }
  if (call.method === "client.job.output") {
    const params = objectParams(call.params, ["jobId", "offset", "limit"]);
    const { offset, limit } = params ?? {};
    if (
      !params ||
      !identifier(params["jobId"]) ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof limit !== "number" ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 256 * 1024
    )
      return rpcError(call, -32602, "invalid job output range");
    const owner = runTools.jobs.owner(params["jobId"]);
    const range =
      owner === undefined
        ? undefined
        : runTools.jobs.output(owner, params["jobId"], { offset, limit });
    return range ? response(call, range) : rpcError(call, -32008, "that job is gone");
  }
  return UNHANDLED;
}
