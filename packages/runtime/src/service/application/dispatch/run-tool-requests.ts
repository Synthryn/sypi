import { AddressError } from "../../../addresses/types.ts";
import { userAddressRun } from "../addresses.ts";
import type { AskAnswer } from "../../../tools/ask.ts";
import {
  objectParams,
  isRecord,
  exactKeys,
  identifier,
  rpcError,
  response,
} from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleRunToolRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call } = rpcRequest;
  const { runTools } = ctx;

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
  if (call.method === "client.address.read" || call.method === "client.address.list") {
    const reading = call.method === "client.address.read";
    const params = objectParams(call.params, [reading ? "address" : "kind"]);
    const value = params?.[reading ? "address" : "kind"];
    const runtime = runTools.addresses.runtime;
    if (!params || typeof value !== "string" || value.length > 4096 || runtime === undefined)
      return rpcError(call, -32602, "invalid address request");
    try {
      const run = userAddressRun(ctx, rpcRequest.connectionId);
      if (reading) return response(call, { text: await runtime.read(run, value) });
      return response(call, {
        kinds: [...runtime.kinds(run)],
        entries: value === "" ? [] : [...(await runtime.list(run, value))],
      });
    } catch (error) {
      return rpcError(call, -32008, error instanceof AddressError ? error.message : "unavailable");
    }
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
