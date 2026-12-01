import { channelFrameFault, hostJsonFault } from "../../protocol/src/plugin-host-codec.ts";
import {
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostEnvelope,
  type PluginHostLimits,
} from "../../protocol/src/plugin-host-contract.ts";

/**
 * Checks one outgoing frame (request, result, publish, state write) against the host-JSON rules
 * and throws at the call site, naming the offending path, instead of letting the host shut the
 * plugin down over a fraction, a nested-too-deep value or an oversized frame.
 */
export function checkHostFrame(
  frame: PluginHostEnvelope,
  limits: Pick<PluginHostLimits, "frameBytes" | "nesting"> = PLUGIN_HOST_BOOTSTRAP_LIMITS,
): string {
  const fault = hostJsonFault(frame, "$", limits.nesting) ?? channelFrameFault(frame);
  if (fault) throw new TypeError(`Host frame refused before sending: ${fault}`);
  const line = `${JSON.stringify(frame)}\n`;
  const bytes = Buffer.byteLength(line);
  if (bytes > limits.frameBytes)
    throw new RangeError(
      `Host frame refused before sending: ${bytes} bytes exceeds the ${limits.frameBytes} byte frame limit`,
    );
  return line;
}

/** A `send` for plugin processes: validates, then writes the frame as one line. */
export function hostSender(
  write: (line: string) => unknown,
  limits?: () => Pick<PluginHostLimits, "frameBytes" | "nesting"> | undefined,
): (frame: PluginHostEnvelope) => void {
  return (frame) => void write(checkHostFrame(frame, limits?.() ?? undefined));
}
