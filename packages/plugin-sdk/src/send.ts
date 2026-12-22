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
  frame: PluginHostEnvelope | HostRequestFrame,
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

/** A `send` for plugin processes: validates, then writes the frame as one line. */
export function hostSender(
  write: (line: string) => unknown,
  limits?: () => Pick<PluginHostLimits, "frameBytes" | "nesting"> | undefined,
): (frame: PluginHostEnvelope | HostRequestFrame) => void {
  return (frame) => void write(checkHostFrame(frame, limits?.()));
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
