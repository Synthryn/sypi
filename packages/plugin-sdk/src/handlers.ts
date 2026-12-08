import { hostJsonFault } from "../../protocol/src/plugin-host-codec.ts";
import {
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostJson,
} from "../../protocol/src/plugin-host-contract.ts";
import { isRecord } from "./text.ts";
import {
  isPluginHookInput,
  isPluginObserverInput,
  type PluginControllerInput,
  type PluginObserverInput,
  type PluginTransformInput,
} from "../../protocol/src/plugin-hooks-contract.ts";
import type { PluginStreamWatchInput } from "../../protocol/src/plugin-stream-watch.ts";

/** The input of a transforming-hook handler (`plugin.invoke`), or a thrown error for any other value. */
export function transformInput(value: unknown): PluginTransformInput {
  if (
    isPluginHookInput(value) &&
    value.phase !== "run.before_settle" &&
    value.phase !== "stream.watch" &&
    "run" in value
  )
    return value;
  throw new TypeError("The host sent a hook handler input that is not a transform input");
}

/** The input of a controlling-hook handler (`run.before_settle`), or a thrown error for any other value. */
export function controllerInput(value: unknown): PluginControllerInput {
  if (isPluginHookInput(value) && value.phase === "run.before_settle") return value;
  throw new TypeError("The host sent a hook handler input that is not a controller input");
}

/** The input of a `stream.watch` handler, or a thrown error for any other value. */
export function streamWatchInput(value: unknown): PluginStreamWatchInput {
  if (isPluginHookInput(value) && value.phase === "stream.watch") return value;
  throw new TypeError("The host sent a hook handler input that is not a stream watch input");
}

/** The event of a `plugin.observe` request, or a thrown error for any other value. */
export function observerInput(value: unknown): PluginObserverInput {
  if (isPluginObserverInput(value)) return value;
  throw new TypeError("The host sent an observation that is not an observer input");
}

const isJson = (value: unknown, depth: number): value is PluginHostJson => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isSafeInteger(value);
  if (depth >= PLUGIN_HOST_BOOTSTRAP_LIMITS.nesting) return false;
  if (Array.isArray(value)) return value.every((item) => isJson(item, depth + 1));
  return isRecord(value) && Object.values(value).every((item) => isJson(item, depth + 1));
};

/**
 * `value` as host JSON (a handler's `output`, an effect's `value`): null, booleans, text, safe
 * integers, arrays and plain objects of those, within the bootstrap nesting limit (the rule
 * `hostSender` applies to every outgoing frame). Throws naming the offending path. Hook outputs
 * and plain data types cannot be assigned to `PluginHostJson` by shape alone, so this is how a
 * handler hands one to the host.
 */
export function toHostJson(value: unknown): PluginHostJson {
  if (isJson(value, 0)) return value;
  const fault = hostJsonFault(value, "$", PLUGIN_HOST_BOOTSTRAP_LIMITS.nesting);
  throw new TypeError(`Not host JSON: ${fault ?? "a value the host refuses"}`);
}
