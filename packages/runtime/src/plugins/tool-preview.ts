import { randomUUID } from "node:crypto";
import type {
  PluginHostHandler,
  PluginHostJson,
  PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { BoundHost } from "./dispatch.ts";
import type { DispatchState } from "./dispatch-state.ts";

const PREVIEW_MS = 5000;
const PREVIEW_MAX = 4000;

/**
 * What the package says the call would do, for its approval card, or nothing: a preview that fails,
 * is late or is too long leaves the plain card. Its handler runs under an operation with an empty
 * permission ceiling, so the host refuses every effect; only reading its settings works.
 */
export async function toolPreview(
  d: DispatchState,
  call: {
    readonly operation: Parameters<DispatchState["operations"]["set"]>[1];
    readonly host: BoundHost["host"];
    readonly handler: PluginHostHandler;
    readonly input: PluginHostJson;
    readonly signal: AbortSignal;
  },
): Promise<string | undefined> {
  if (call.signal.aborted) return undefined;
  const invocationId = randomUUID();
  const scope: PluginHostScope = { ...call.operation.scope, operationId: randomUUID() };
  d.operations.set(scope.operationId, {
    ...call.operation,
    scope,
    owner: { ...call.operation.owner, permissionCeiling: [] },
  });
  let settle: ((none: undefined) => void) | undefined;
  const gaveUp = new Promise<undefined>((resolve) => {
    settle = resolve;
  });
  const give = () => {
    call.host.cancel(invocationId, scope);
    settle?.(undefined);
  };
  const timer = setTimeout(give, PREVIEW_MS);
  call.signal.addEventListener("abort", give, { once: true });
  try {
    const result = await Promise.race([
      // The host's own deadline is later: a plugin that misses it is stopped altogether.
      call.host.invoke(invocationId, scope, call.handler, call.input, PREVIEW_MS * 2),
      gaveUp,
    ]);
    const said = result?.status === "completed" ? result.output : undefined;
    return typeof said === "string" && said.trim() !== "" && said.length <= PREVIEW_MAX
      ? said
      : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    call.signal.removeEventListener("abort", give);
    d.operations.delete(scope.operationId);
  }
}
