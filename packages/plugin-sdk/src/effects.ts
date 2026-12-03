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

/** Effects that only read: running one changes nothing a failed call would leave behind. */
const READS: ReadonlySet<string> = new Set([
  "state.read",
  "original.read",
  "secret.read",
  "tool.catalog",
  "model.background",
  "session.read",
  "dialog.ask",
]);

const actionOf = (value: unknown): string | undefined =>
  isRecord(value) && typeof value["actionId"] === "string" ? value["actionId"] : undefined;

/**
 * Wraps a host request function and remembers which occurrences ran an effect that may have
 * changed something (or may have: a deadline leaves the outcome unknown). A failure of any other
 * occurrence happened before such an effect, so it is reported with `effects: "none"`; reads alone
 * never count.
 */
export function trackEffects(request: HostRequest) {
  const touched = new Set<string>();
  const reads = new Set<string>();
  const tracked: HostRequest = async (method, params) => {
    if (method === "host.effect.admit") {
      const admitted = await request(method, params);
      const action = actionOf(admitted);
      if (action !== undefined && "effect" in params && READS.has(params.effect.kind))
        reads.add(action);
      return admitted;
    }
    if (method !== "host.effect.execute") return request(method, params);
    const occurrenceId = occurrenceOf(params);
    const action = actionOf(params);
    if (action !== undefined && reads.delete(action)) return request(method, params);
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
