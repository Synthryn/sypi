import type { HostCore } from "./process-host-state.ts";
import { parseControlFrame } from "../../../protocol/src/session-contract.ts";
import { decodePluginHostFrame } from "../../../protocol/src/plugin-host-codec.ts";
import { answerHostRequest } from "./process-host-requests.ts";
import type { PluginHostRequest } from "../../../protocol/src/plugin-host-contract.ts";
import type { ChannelFrame } from "./channels.ts";
import { EffectRefusal } from "./effects.ts";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import { viewViolation } from "./view-violation.ts";

export function receiveFrames(host: HostCore, bytes: Uint8Array): void {
  if (host.failed) return;
  try {
    for (const byte of bytes) {
      if (host.partial.length >= host.limits.frameBytes)
        throw new Error("plugin frame exceeded limit");
      host.partial.push(byte);
      if (byte !== 10) continue;
      let raw = Uint8Array.from(host.partial);
      host.partial = [];
      // The framer needs the correlated result schema; inspect only a bounded strict frame first.
      const value = parseControlFrame(raw).value as { id?: string };
      const method = value?.id ? host.correlations.get(value.id) : undefined;
      if (method === "plugin.invoke") raw = failInvalidOutput(host, raw, value);
      if (host.contributionMode && judgeView(host, value, host.contributionMode)) {
        host.lastTraffic = host.clock.now();
        continue;
      }
      const [frame] = host.framer.push(raw, {
        direction: "plugin-to-host",
        limits: host.limits,
        ...host.model.decodeContext,
        ...(host.contributionMode ? { contributionMode: host.contributionMode } : {}),
        ...(method ? { responseMethod: method } : {}),
      });
      if (!frame) throw new Error("missing plugin frame");
      const now = host.clock.now();
      if (host.model.phase === "starting") {
        const response = host.model.handshake(
          raw,
          { major: 0, minor: 1, patch: 0 },
          host.input.grants,
          now,
          new Set([
            "host.supervision.v1",
            ...(host.input.effects && host.input.captureOccurrence
              ? ["host.effects.v1" as const, "host.configuration.v1" as const]
              : []),
            ...(host.input.childWork && host.input.effects && host.input.captureOccurrence
              ? ["host.child-work.v1" as const]
              : []),
            ...(host.input.events &&
            host.input.captureObservation &&
            host.input.effects &&
            host.input.contributions
              ? ["host.observation.v1" as const]
              : []),
            ...(host.input.contributionMode && host.input.contributions
              ? ["host.contributions.v1" as const]
              : []),
          ]),
        );
        host.ops.write(response, "host.handshake");
        if ("result" in response && "limits" in response.result)
          host.limits = response.result.limits;
      } else if (host.model.phase === "negotiated") {
        const response = host.model.ready(raw, host.input.readiness, now);
        host.ops.write(response, "host.ready");
        if (
          !("result" in response) ||
          !("status" in response.result) ||
          response.result.status !== "validated"
        )
          throw new Error("plugin readiness rejected");
        host.model.activateModel();
        host.readyGate.resolve();
      } else {
        if (
          "method" in frame &&
          (frame.method === "host.configuration.read" ||
            frame.method.startsWith("host.effect.") ||
            frame.method.startsWith("host.events.") ||
            frame.method.startsWith("host.keepAlive") ||
            frame.method.startsWith("host.contributions."))
        ) {
          void answerHostRequest(host, frame as PluginHostRequest).catch((error: unknown) =>
            host.ops.fail(error),
          );
        } else if ("method" in frame && frame.method === "plugin.job.update") {
          const { instanceId, jobId, ...update } = frame.params;
          if (instanceId !== host.input.instance.instanceId)
            throw new Error("job report identity mismatch");
          host.input.jobs?.update(instanceId, jobId, update);
        } else if ("method" in frame && frame.method.startsWith("plugin.channel.")) {
          const channelFrame = frame as ChannelFrame;
          if (channelFrame.params.instanceId !== host.input.instance.instanceId)
            throw new Error("channel frame identity mismatch");
          host.input.channels?.(channelFrame);
        } else {
          host.model.receive(raw, now);
          if (!("method" in frame) && frame.id) {
            const callback = host.callbacks.get(frame.id);
            if (callback) {
              host.callbacks.delete(frame.id);
              if ("result" in frame) callback.resolve(frame.result);
              else callback.reject(new EffectRefusal(frame.error.data?.kind ?? "unavailable"));
            }
          }
        }
        if (!("method" in frame) && frame.id) {
          host.correlations.delete(frame.id);
          if (
            method === "plugin.invoke" &&
            "result" in frame &&
            "invocationId" in frame.result &&
            "output" in frame.result
          )
            host.outputs.set(
              frame.result.invocationId,
              host.input.scrub?.(frame.result.output) ?? frame.result.output,
            );
          if (
            method === "plugin.invoke" &&
            "result" in frame &&
            "invocationId" in frame.result &&
            "effects" in frame.result
          )
            host.failures.set(frame.result.invocationId, {
              effects: frame.result.effects,
              ...("reason" in frame.result
                ? {
                    reason: host.input.scrub?.(frame.result.reason) ?? frame.result.reason,
                  }
                : {}),
            });
        }
      }
      host.lastTraffic = now;
      host.ops.settle();
    }
  } catch (error) {
    host.ops.fail(error);
  }
}

/** A completed call whose output breaks the contract fails alone; the package keeps running. */
function failInvalidOutput(
  host: HostCore,
  raw: Uint8Array<ArrayBuffer>,
  frame: { id?: string; result?: unknown },
): Uint8Array<ArrayBuffer> {
  const result = frame.result as Record<string, unknown> | undefined;
  if (result?.["status"] !== "completed" || !("output" in result)) return raw;
  try {
    decodePluginHostFrame(raw, {
      direction: "plugin-to-host",
      responseMethod: "plugin.invoke",
      limits: host.limits,
      ...host.model.decodeContext,
    });
    return raw;
  } catch {
    // Only the output is replaced: a frame that is wrong elsewhere still fails the package.
    const { output: _output, ...rest } = result;
    const failed = {
      ...frame,
      result: {
        ...rest,
        status: "failed",
        effects: "known",
        reason: "The tool ran, but its output broke the plugin host contract and was not delivered",
        outputLost: true,
      },
    };
    return Uint8Array.from(Buffer.from(`${JSON.stringify(failed)}\n`));
  }
}

// A view that breaks the frame contract is refused alone: the package keeps its earlier view.
function judgeView(host: HostCore, frame: { id?: string }, mode: ContributionMode): boolean {
  const violation = viewViolation(frame, mode);
  if (violation === undefined) return false;
  const problem = violation ?? undefined;
  if (problem !== host.viewFailure) {
    host.viewFailure = problem;
    host.input.viewProblemChanged?.();
  }
  if (violation === null || !frame.id) return false;
  host.ops.write(
    {
      jsonrpc: "2.0",
      id: frame.id,
      error: {
        code: -32000,
        message: `view refused: ${problem ?? ""}`,
        data: { kind: "not-authorized" },
      },
    },
    "host.effect.admit",
  );
  return true;
}
