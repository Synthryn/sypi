import type {
  PluginHostMethod,
  PluginHostMethodMap,
} from "../../protocol/src/plugin-host-contract.ts";
import { isRecord } from "./text.ts";

/** A plugin's request function to the host: one typed call per host method. */
export type HostRequest = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const occurrenceOf = (params: unknown): string | undefined =>
  isRecord(params) && typeof params["occurrenceId"] === "string"
    ? params["occurrenceId"]
    : undefined;

/** An `execute` answer that ran an effect, or may have. */
const ranEffect = (answer: unknown): boolean =>
  isRecord(answer) && (answer["status"] === "completed" || answer["effects"] !== "none");

/**
 * Wraps a host request function and remembers which occurrences ran an effect (or may have: a
 * deadline leaves the outcome unknown). A failure of any other occurrence happened before an
 * effect, so it is reported with `effects: "none"`.
 */
export function trackEffects(request: HostRequest) {
  const touched = new Set<string>();
  const tracked: HostRequest = async (method, params) => {
    if (method !== "host.effect.execute") return request(method, params);
    const occurrenceId = occurrenceOf(params);
    try {
      const result = await request(method, params);
      if (occurrenceId !== undefined && ranEffect(result)) touched.add(occurrenceId);
      return result;
    } catch (error) {
      if (occurrenceId !== undefined && String(error).includes("deadline"))
        touched.add(occurrenceId);
      throw error;
    }
  };
  return {
    request: tracked,
    effects: (occurrenceId = ""): "none" | "unknown" =>
      touched.has(occurrenceId) ? "unknown" : "none",
    finish: (occurrenceId = "") => void touched.delete(occurrenceId),
  };
}
