import { channelFrameFault, hostJsonFault } from "../../protocol/src/plugin-host-codec.ts";
import {
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostEnvelope,
  type PluginHostLimits,
  type PluginHostMethod,
} from "../../protocol/src/plugin-host-contract.ts";
import { isRecord } from "./text.ts";

/** A request whose `params` the caller typed by its method; the host validates the pair. */
export interface HostRequestFrame {
  readonly jsonrpc: "2.0";
  readonly id: string;
  readonly method: PluginHostMethod;
  readonly params: unknown;
}

/** A reply whose `result` was read back as plain JSON. */
interface PlainResultFrame {
  readonly id: string;
  readonly result: Readonly<Record<string, unknown>>;
}

/** The `read-image` result inside a frame (`{operation, path, mimeType, data}`), if any. */
function imageIn(value: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!isRecord(value) || depth > 4) return undefined;
  if (value["operation"] === "read-image" && typeof value["data"] === "string") return value;
  for (const item of Object.values(value)) {
    const found = imageIn(item, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/**
 * Checks one outgoing frame (request, result, publish, state write) against the host-JSON rules
 * and throws at the call site, naming the offending path, instead of letting the host shut the
 * plugin down over a fraction, a nested-too-deep value or an oversized frame.
 */
export function checkHostFrame(
  frame: PluginHostEnvelope | HostRequestFrame | PlainResultFrame,
  limits: Pick<PluginHostLimits, "frameBytes" | "nesting"> = PLUGIN_HOST_BOOTSTRAP_LIMITS,
): string {
  const fault = hostJsonFault(frame, "$", limits.nesting) ?? channelFrameFault(frame);
  if (fault) throw new TypeError(`Host frame refused before sending: ${fault}`);
  const line = `${JSON.stringify(frame)}\n`;
  const bytes = Buffer.byteLength(line);
  if (bytes > limits.frameBytes) {
    const image = imageIn(frame);
    throw new RangeError(
      image
        ? `Host frame refused before sending: the read-image result "${String(image["path"])}" is ${bytes} bytes with its base64 data, over the ${limits.frameBytes} byte frame limit (about ${Math.floor(((limits.frameBytes - 1024) * 3) / 4 / 1024)} KB of raw image fits); shrink or re-encode the image`
        : `Host frame refused before sending: ${bytes} bytes exceeds the ${limits.frameBytes} byte frame limit`,
    );
  }
  return line;
}

/**
 * A `send` for plugin processes: validates, then writes the frame as one line. When it refuses a
 * completed result, the failure the plugin then sends for that call says `outputLost`: the handler
 * finished and only its output was lost, so the turn can go on.
 */
export function hostSender(
  write: (line: string) => unknown,
  limits?: () => Pick<PluginHostLimits, "frameBytes" | "nesting"> | undefined,
): (frame: PluginHostEnvelope | HostRequestFrame) => void {
  const undelivered = new Set<string>();
  return (frame) => {
    const result: Readonly<Record<string, unknown>> | undefined =
      "result" in frame && isRecord(frame.result) ? frame.result : undefined;
    const id = result && "id" in frame && typeof frame.id === "string" ? frame.id : undefined;
    if (!result || id === undefined) {
      write(checkHostFrame(frame, limits?.()));
      return;
    }
    const lost = undelivered.delete(id);
    const settled =
      lost && result["status"] === "failed"
        ? { ...frame, id, result: { ...result, effects: "known", outputLost: true } }
        : frame;
    let line: string;
    try {
      line = checkHostFrame(settled, limits?.());
    } catch (error) {
      if (result["status"] === "completed") undelivered.add(id);
      throw error;
    }
    write(line);
  };
}

/**
 * The `id` of an incoming host frame, read before the frame is decoded so the decoder can be told
 * which request a response answers; undefined when the frame carries no string id. Throws on text
 * that is not JSON, as the decoder would.
 */
export function hostFrameId(frame: string | Uint8Array): string | undefined {
  const parsed: unknown = JSON.parse(
    typeof frame === "string" ? frame : Buffer.from(frame).toString("utf8"),
  );
  const id = isRecord(parsed) ? parsed["id"] : undefined;
  return typeof id === "string" ? id : undefined;
}
