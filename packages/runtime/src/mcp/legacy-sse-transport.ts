import { Buffer } from "node:buffer";
import { createParser } from "eventsource-parser";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../../protocol/src/session-contract.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import {
  McpSubmissionDeniedError,
  McpHttpConnectionError,
  type StatelessHttpTransportOptions,
  authenticationHeaders,
  httpRequestError,
  type Deferred,
  deferred,
  asError,
  abortError,
  cancelReader,
  checkedEndpoint,
  checkedLimits,
  normalizeRpc,
  mediaType,
  RECEIVE_WINDOW_MS,
} from "./http-transport-shared.ts";

const checkedResponse = (response: Response, url: string) => {
  if (
    response.redirected ||
    response.type === "opaqueredirect" ||
    (response.url !== "" && response.url !== url)
  )
    throw new TypeError("Legacy MCP redirects are not supported");
  if (response.status === 401 || response.status === 403)
    throw new McpHttpConnectionError(response.status);
};
/** Legacy 2024 HTTP+SSE: endpoint discovery stays on the approved origin. */
export async function createLegacySseTransport(
  options: Omit<StatelessHttpTransportOptions, "protocolVersion" | "tools"> & {
    readonly protocolVersion: "2024-11-05";
  },
): Promise<CurrentMcpTransport> {
  options = Object.freeze({ ...options });
  if (options.protocolVersion !== "2024-11-05")
    throw new TypeError("Legacy HTTP+SSE requires MCP 2024-11-05");
  const endpoint = checkedEndpoint(options.endpoint);
  const authentication = options.authentication && Object.freeze({ ...options.authentication });
  const authHeaders = authenticationHeaders(endpoint, authentication);
  const limits = checkedLimits(options.limits);
  const controller = new AbortController();
  const discovered = deferred<string>();
  void discovered.promise.catch(() => {});
  const interrupted = deferred<never>();
  void interrupted.promise.catch(() => {});
  const raceStopped = <T>(work: Promise<T>): Promise<T> =>
    Promise.race([work, interrupted.promise]);
  const fenceResponse = (response: Response): Response => {
    if (stopped) void response.body?.cancel(stopped).catch(() => {});
    return response;
  };
  const queue: Uint8Array[] = [];
  const receivers: Deferred<Uint8Array>[] = [];
  let bytes = 0;
  let queuedBytes = 0;
  let frames = 0;
  let windowStart = performance.now();
  let posts = 0;
  let stopped: Error | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const stop = (reason: Error) => {
    if (stopped) return;
    stopped = reason;
    controller.abort(reason);
    if (reader) cancelReader(reader, reason);
    clearTimeout(timer);
    options.signal.removeEventListener("abort", abort);
    discovered.reject(reason);
    interrupted.reject(reason);
    for (const receiver of receivers.splice(0)) receiver.reject(reason);
    queue.length = 0;
  };
  const abort = () => stop(abortError(options.signal));
  const timer = setTimeout(
    () => stop(new Error("Legacy MCP transport lifetime exceeded")),
    limits.maxLifetimeMs,
  );
  const current = () => {
    if (stopped) throw stopped;
    try {
      if (options.signal.aborted || !Object.is(options.isCurrentAuthority(), true))
        throw new Error("Legacy MCP transport disabled or authority revoked");
    } catch (error) {
      stop(asError(error));
      throw stopped;
    }
  };
  options.signal.addEventListener("abort", abort, { once: true });
  const run = async () => {
    current();
    const response = await raceStopped(
      options
        .fetch(endpoint, {
          method: "GET",
          headers: { accept: "text/event-stream", ...authHeaders },
          credentials: "omit",
          redirect: "error",
          signal: controller.signal,
        })
        .catch((error: unknown) => {
          throw httpRequestError(error);
        })
        .then(fenceResponse),
    );
    try {
      current();
      checkedResponse(response, endpoint);
      if (response.status !== 200 || mediaType(response) !== "text/event-stream" || !response.body)
        throw new TypeError("Legacy MCP requires a successful SSE endpoint");
      reader = response.body.getReader();
    } catch (error) {
      void response.body?.cancel().catch(() => {});
      throw error;
    }
    let postEndpoint: string | undefined;
    const parser = createParser({
      maxBufferSize: limits.maxSseEventBytes,
      onError(error) {
        throw error;
      },
      onEvent(event) {
        current();
        if (Buffer.byteLength(event.data, "utf8") > limits.maxSseEventBytes)
          throw new RangeError("Legacy MCP SSE event limit exceeded");
        if (++frames > limits.maxReceivedFrames)
          throw new RangeError("Legacy MCP receive frame limit exceeded");
        if (event.event === "endpoint") {
          if (postEndpoint) throw new TypeError("Legacy MCP endpoint changed");
          const target = new URL(event.data, endpoint);
          // Session queries are allowed only on the same approved origin.
          if (
            target.origin !== new URL(endpoint).origin ||
            target.username ||
            target.password ||
            target.hash
          )
            throw new TypeError("Legacy MCP endpoint must remain on its approved origin");
          postEndpoint = target.href;
          discovered.resolve(postEndpoint);
          return;
        }
        if (event.event !== "message" && event.event !== undefined)
          throw new TypeError("Unsupported legacy MCP SSE event");
        if (!postEndpoint) throw new TypeError("Legacy MCP message preceded endpoint discovery");
        const { frame } = normalizeRpc(event.data, authentication);
        const receiver = receivers.shift();
        if (receiver) receiver.resolve(frame);
        else {
          queuedBytes += frame.byteLength;
          if (queue.length >= limits.maxQueuedFrames || queuedBytes > limits.maxQueuedBytes)
            throw new RangeError("Legacy MCP receive queue limit exceeded");
          queue.push(frame);
        }
      },
    });
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let lineBytes = 0;
    for (;;) {
      const chunk = await raceStopped(reader.read());
      current();
      if (chunk.done) throw new Error("Legacy MCP SSE stream closed");
      const now = performance.now();
      if (now - windowStart >= RECEIVE_WINDOW_MS) {
        windowStart = now;
        bytes = 0;
        frames = 0;
      }
      bytes += chunk.value.byteLength;
      if (bytes > limits.maxReceivedBytes)
        throw new RangeError("Legacy MCP receive byte limit exceeded");
      for (const byte of chunk.value) {
        lineBytes = byte === 10 || byte === 13 ? 0 : lineBytes + 1;
        if (lineBytes > limits.maxSseLineBytes)
          throw new RangeError("Legacy MCP SSE line limit exceeded");
      }
      parser.feed(decoder.decode(chunk.value, { stream: true }));
    }
  };
  void run().catch((error: unknown) => stop(asError(error)));
  try {
    const postEndpoint = await discovered.promise;
    current();
    return {
      async send(frame) {
        current();
        parseRpcEnvelope(frame);
        if (frame.byteLength > MAX_CONTROL_FRAME_BYTES || posts >= limits.maxActiveRequests)
          throw new RangeError("Legacy MCP submission limit exceeded");
        if (options.authorizeSubmission && !Object.is(options.authorizeSubmission(), true))
          throw new McpSubmissionDeniedError("Legacy MCP submission authority revoked");
        posts++;
        try {
          const response = await raceStopped(
            options
              .fetch(postEndpoint, {
                method: "POST",
                headers: { "content-type": "application/json", ...authHeaders },
                body: new TextDecoder("utf-8", { fatal: true }).decode(frame),
                credentials: "omit",
                redirect: "error",
                signal: controller.signal,
              })
              .catch((error: unknown) => {
                throw httpRequestError(error);
              })
              .then(fenceResponse),
          );
          current();
          checkedResponse(response, postEndpoint);
          void response.body?.cancel().catch(() => {});
          if (response.status !== 202)
            throw new TypeError("Legacy MCP POST requires a 202 acknowledgement");
        } catch (error) {
          stop(asError(error));
          throw error;
        } finally {
          posts--;
        }
      },
      receive() {
        current();
        const frame = queue.shift();
        if (frame) {
          queuedBytes -= frame.byteLength;
          return Promise.resolve(frame);
        }
        if (receivers.length >= limits.maxActiveRequests)
          throw new RangeError("Legacy MCP pending receive limit exceeded");
        const receiver = deferred<Uint8Array>();
        receivers.push(receiver);
        return receiver.promise;
      },
      close() {
        stop(new Error("Legacy MCP transport closed"));
      },
    };
  } catch (error) {
    stop(asError(error));
    throw error;
  }
}
