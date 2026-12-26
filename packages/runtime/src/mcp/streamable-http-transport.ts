import { createParser } from "eventsource-parser";
import {
  encodeRpcNotification,
  parseRpcEnvelope,
  type RpcEnvelope,
  type RpcId,
} from "../../../protocol/src/rpc-envelope.ts";
import {
  isMcpProtocolVersion,
  MCP_SESSION_RESTARTED,
  type CurrentMcpTransport,
} from "./current-lifecycle.ts";
import {
  McpSubmissionDeniedError,
  McpHttpConnectionError,
  McpResultTooLargeError,
  errorReplyFrame,
  isMcpNotice,
  MODERN_PROTOCOL_VERSION,
  VERSION_META,
  CAPABILITIES_META,
  type StatelessHttpTransportOptions,
  authenticationHeaders,
  httpRequestError,
  type Deferred,
  deferred,
  asError,
  abortError,
  cancelReader,
  rpcIdKey,
  checkedEndpoint,
  checkedLimits,
  normalizeRpc,
  mediaType,
  headerValue,
  objectValue,
  parameterHeaders,
  mirrorParameters,
  RECEIVE_WINDOW_MS,
} from "./http-transport-shared.ts";

/** No lifecycle, discovery or replay: callers drive the protocol. */
const LISTENER_RETRY_MS = 1_000;

export function createStatelessHttpTransport(
  options: StatelessHttpTransportOptions,
): CurrentMcpTransport {
  const { protocolVersion, signal, isCurrentAuthority, fetch, authorizeSubmission } = options;
  const modern = protocolVersion === MODERN_PROTOCOL_VERSION;
  if (!["2025-11-25", "2025-06-18", "2025-03-26"].includes(protocolVersion) && !modern) {
    throw new TypeError("MCP HTTP transport requires an explicit supported protocol selection");
  }
  if (!signal || typeof isCurrentAuthority !== "function") {
    throw new TypeError("MCP HTTP transport requires live authority and abort inputs");
  }
  const endpoint = checkedEndpoint(options.endpoint);
  const authentication = options.authentication && Object.freeze({ ...options.authentication });
  const authHeaders = authenticationHeaders(endpoint, authentication);
  const limits = checkedLimits(options.limits);
  const toolHeaders = modern ? parameterHeaders(options.tools) : undefined;
  const queue: Uint8Array[] = [];
  const receivers: Deferred<Uint8Array>[] = [];
  const readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
  const clientRequestIds = new Set<string>();
  const clientRequests = new Set<string>();
  const clientResponses = new Set<string>();
  const serverRequests = new Set<string>();
  const requestController = new AbortController();
  let queuedBytes = 0;
  let receivedFrames = 0;
  let receivedBytes = 0;
  let windowStart = performance.now();
  let activePosts = 0;
  let activeControlPosts = 0;
  let stopped: Error | undefined;
  let rejectStopped!: (error: Error) => void;
  const stoppedPromise = new Promise<never>((_resolve, reject) => {
    rejectStopped = reject;
  });
  void stoppedPromise.catch(() => undefined);

  const terminate = (error: Error) => {
    if (stopped) return;
    stopped = error;
    clearTimeout(lifetime);
    signal.removeEventListener("abort", onAbort);
    requestController.abort(error);
    for (const reader of readers) cancelReader(reader, error);
    readers.clear();
    clientRequestIds.clear();
    requestIds.clear();
    queue.length = 0;
    queuedBytes = 0;
    clientRequests.clear();
    clientResponses.clear();
    serverRequests.clear();
    activePosts = 0;
    activeControlPosts = 0;
    for (const receiver of receivers.splice(0)) receiver.reject(error);
    rejectStopped(error);
  };
  const onAbort = () => terminate(abortError(signal));
  const lifetime = setTimeout(
    () => terminate(new Error("MCP HTTP transport exceeded its lifetime")),
    limits.maxLifetimeMs,
  );
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();

  const raceStopped = <T>(promise: Promise<T>): Promise<T> =>
    Promise.race([promise, stoppedPromise]);
  const assertCurrent = () => {
    if (stopped) throw stopped;
    if (signal.aborted) {
      const error = abortError(signal);
      terminate(error);
      throw error;
    }
    let current = false;
    try {
      current = isCurrentAuthority();
    } catch {
      current = false;
    }
    if (!current) {
      const error = new Error("MCP HTTP transport authority is no longer current");
      terminate(error);
      throw error;
    }
  };
  const stopWith = (error: Error): never => {
    terminate(error);
    throw error;
  };

  let negotiated: string = protocolVersion;
  let sessionId: string | undefined;
  let initialization: { readonly id: RpcId; readonly body: string } | undefined;
  let renewing: Promise<void> | undefined;
  let listening = false;
  const requestIds = new Map<string, RpcId>();

  const deliver = (frame: Uint8Array, notice = false) => {
    assertCurrent();
    const now = performance.now();
    if (now - windowStart >= RECEIVE_WINDOW_MS) {
      windowStart = now;
      receivedFrames = 0;
      receivedBytes = 0;
    }
    // Notices count only against bytes, and are dropped rather than fatal when nobody keeps up.
    // They get half the queue at most, so a flood leaves room for the reply behind it.
    if (
      notice &&
      !receivers.length &&
      (queue.length >= limits.maxQueuedFrames / 2 ||
        queuedBytes + frame.byteLength > limits.maxQueuedBytes / 2)
    )
      return;
    if (
      (!notice && receivedFrames + 1 > limits.maxReceivedFrames) ||
      receivedBytes + frame.byteLength > limits.maxReceivedBytes
    ) {
      stopWith(new RangeError("MCP HTTP transport exceeded its received-frame budget"));
    }
    if (!notice) receivedFrames++;
    receivedBytes += frame.byteLength;
    const receiver = receivers.shift();
    if (receiver) {
      receiver.resolve(frame);
      return;
    }
    if (
      queue.length + 1 > limits.maxQueuedFrames ||
      queuedBytes + frame.byteLength > limits.maxQueuedBytes
    ) {
      stopWith(new RangeError("MCP HTTP transport exceeded its queued-frame budget"));
    }
    queue.push(frame);
    queuedBytes += frame.byteLength;
  };

  const acceptMessage = (message: RpcEnvelope, frame: Uint8Array, ownerRequest: string) => {
    assertCurrent();
    if (ownerRequest === "" && message.kind !== "notification")
      stopWith(new TypeError("MCP HTTP listener accepts notifications only"));
    if (modern && clientResponses.has(ownerRequest)) {
      stopWith(new TypeError("MCP HTTP stream sent a message after its final response"));
    }
    if (message.kind === "response") {
      const key = rpcIdKey(message.id);
      if (
        key !== ownerRequest ||
        !clientRequestIds.has(key) ||
        !clientRequests.has(key) ||
        clientResponses.has(key)
      ) {
        stopWith(new TypeError("MCP HTTP response ID was unsolicited, duplicate, or mismatched"));
      }
      clientResponses.add(key);
      if (initialization && key === rpcIdKey(initialization.id) && "result" in message) {
        // The server may answer with an older revision; later requests speak that one.
        const offered = objectValue(message.result)?.["protocolVersion"];
        if (!modern && isMcpProtocolVersion(offered)) negotiated = offered;
      }
    } else if (message.kind === "request") {
      if (modern) {
        stopWith(new TypeError("Modern MCP HTTP does not accept independent server requests"));
      }
      const key = rpcIdKey(message.id);
      if (serverRequests.has(key) || serverRequests.size >= limits.maxActiveRequests) {
        stopWith(
          new TypeError("MCP HTTP server request ID was duplicate or over the active limit"),
        );
      }
      serverRequests.add(key);
    } else if (message.kind !== "notification") {
      stopWith(new TypeError("MCP HTTP server sent an unmatched JSON-RPC error"));
    }
    deliver(frame, isMcpNotice(message));
  };

  const readBoundedBody = async (body: ReadableStream<Uint8Array> | null): Promise<Uint8Array> => {
    if (!body) return new Uint8Array();
    const reader = body.getReader();
    readers.add(reader);
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const next = await raceStopped(reader.read());
        if (next.done) break;
        assertCurrent();
        if (total + next.value.byteLength > limits.maxResponseBytes) {
          throw new McpResultTooLargeError("MCP HTTP response exceeded its raw byte limit");
        }
        total += next.value.byteLength;
        chunks.push(next.value.slice());
      }
    } catch (error) {
      cancelReader(reader, asError(error));
      throw error;
    } finally {
      readers.delete(reader);
      try {
        reader.releaseLock();
      } catch {
        // A concurrent close may still own the pending read.
      }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  };

  const reopenListener = () => {
    // A failed reopen is left for the next request, which finds out about the session.
    setTimeout(() => {
      if (!stopped) void openListener().catch(() => undefined);
    }, LISTENER_RETRY_MS).unref();
  };

  const consumeSse = async (
    body: ReadableStream<Uint8Array>,
    ownerRequest: string,
    subscription: boolean,
  ): Promise<void> => {
    const reader = body.getReader();
    readers.add(reader);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let rawBytes = 0;
    let rawStart = performance.now();
    let lineBytes = 0;
    let eventBytes = 0;
    let previousWasCr = false;
    let lastTextCharacter = "";
    let parserError: Error | undefined;
    const parser = createParser({
      maxBufferSize: limits.maxSseEventBytes,
      onEvent(event) {
        if (parserError) return;
        try {
          assertCurrent();
          if (event.event !== undefined && event.event !== "message") {
            throw new TypeError("MCP HTTP SSE event used an unsupported event name");
          }
          if (event.data === "") return;
          const normalized = normalizeRpc(event.data, authentication);
          acceptMessage(normalized.message, normalized.frame, ownerRequest);
        } catch (error) {
          parserError = asError(error);
        }
      },
      onError(error) {
        if (error.type === "max-buffer-size-exceeded") {
          parserError = new McpResultTooLargeError("MCP HTTP SSE event exceeded its parser limit");
        }
      },
    });
    const countSseBytes = (text: string) => {
      for (const character of text) {
        if (character === "\n" && previousWasCr) {
          previousWasCr = false;
          lastTextCharacter = character;
          continue;
        }
        if (character === "\r" || character === "\n") {
          if (lineBytes === 0) eventBytes = 0;
          else eventBytes++;
          lineBytes = 0;
          previousWasCr = character === "\r";
        } else {
          previousWasCr = false;
          const codePoint = character.codePointAt(0) ?? 0;
          const byteLength =
            codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
          lineBytes += byteLength;
          eventBytes += byteLength;
          if (lineBytes > limits.maxSseLineBytes || eventBytes > limits.maxSseEventBytes) {
            throw new McpResultTooLargeError("MCP HTTP SSE line or event exceeded its byte limit");
          }
        }
        if (eventBytes > limits.maxSseEventBytes) {
          throw new McpResultTooLargeError("MCP HTTP SSE event exceeded its byte limit");
        }
        lastTextCharacter = character;
      }
    };
    const feed = (text: string) => {
      if (text === "") return;
      countSseBytes(text);
      parser.feed(text);
      if (parserError) throw parserError;
    };

    try {
      while (true) {
        const next = await raceStopped(reader.read());
        if (next.done) {
          feed(decoder.decode());
          if (lastTextCharacter === "\r") {
            parser.feed("\n");
            if (parserError) throw parserError;
          }
          if (lineBytes > 0) {
            throw new TypeError("MCP HTTP SSE ended with an unfinished line");
          }
          if (ownerRequest === "") {
            // A server with sessions may close this stream at will: open another.
            if (sessionId !== undefined) return reopenListener();
            throw new Error("MCP HTTP notification stream ended unexpectedly");
          }
          if (!clientResponses.has(ownerRequest)) {
            throw new TypeError("MCP HTTP SSE ended without its correlated JSON-RPC response");
          }
          clientRequests.delete(ownerRequest);
          clientResponses.delete(ownerRequest);
          return;
        }
        assertCurrent();
        // A subscription stream never ends, so its byte limit is per window.
        if (subscription && performance.now() - rawStart >= RECEIVE_WINDOW_MS) {
          rawStart = performance.now();
          rawBytes = 0;
        }
        if (rawBytes + next.value.byteLength > limits.maxResponseBytes) {
          throw new McpResultTooLargeError("MCP HTTP response exceeded its raw byte limit");
        }
        rawBytes += next.value.byteLength;
        feed(decoder.decode(next.value, { stream: true }));
        if (modern && clientResponses.has(ownerRequest)) {
          cancelReader(reader, new Error("MCP HTTP request response completed"));
          clientRequests.delete(ownerRequest);
          clientResponses.delete(ownerRequest);
          return;
        }
      }
    } catch (error) {
      if (ownerRequest === "" && sessionId !== undefined && !stopped) return reopenListener();
      if (ownerRequest === "" || !(error instanceof McpResultTooLargeError))
        stopWith(asError(error));
      cancelReader(reader, asError(error));
      refuseResult(ownerRequest, asError(error));
    } finally {
      readers.delete(reader);
      if (ownerRequest !== "" && activePosts > 0) activePosts--;
      try {
        reader.releaseLock();
      } catch {
        // Closing the transport can race the pending read.
      }
    }
  };

  /** Answers one request with an error in place of a result that was too large to take. */
  const refuseResult = (ownerRequest: string, error: Error) => {
    const id = requestIds.get(ownerRequest);
    if (id === undefined || clientResponses.has(ownerRequest)) stopWith(error);
    else deliver(errorReplyFrame(id, `${error.message}; the result was discarded`));
    clientRequests.delete(ownerRequest);
    clientResponses.delete(ownerRequest);
  };

  const validateResponse = (response: Response, initializing: boolean) => {
    if (
      response.redirected ||
      response.type === "opaqueredirect" ||
      (response.url !== "" && response.url !== endpoint)
    ) {
      throw new TypeError("MCP HTTP redirects are not supported");
    }
    // The session ID is a secret: it is never put into an error or a log line.
    const issued = response.headers.get("mcp-session-id");
    if (issued !== null && issued !== sessionId) {
      if (modern || !initializing || !/^[\x21-\x7e]{1,1024}$/u.test(issued))
        throw new TypeError("MCP HTTP server issued an unsupported session ID");
      sessionId = issued;
    }
    const peerVersion = response.headers.get("mcp-protocol-version");
    if (!initializing && peerVersion !== null && peerVersion !== negotiated) {
      throw new TypeError("MCP HTTP server returned a different protocol version");
    }
  };

  const fenceResponse = (response: Response): Response => {
    if (stopped) void response.body?.cancel(stopped).catch(() => undefined);
    return response;
  };

  const post = async (body: string, headers: Record<string, string>): Promise<Response> => {
    const response = await raceStopped(
      fetch(endpoint, {
        method: "POST",
        headers,
        body,
        credentials: "omit",
        redirect: "error",
        signal: requestController.signal,
      })
        .catch((error: unknown) => {
          throw httpRequestError(error);
        })
        .then(fenceResponse),
    );
    if (response === undefined) {
      throw new TypeError("MCP HTTP request did not return a response");
    }
    if (response.status === 401 || response.status === 403)
      throw new McpHttpConnectionError(response.status);
    return response;
  };

  const sessionHeaders = (): Record<string, string> => ({
    "mcp-protocol-version": negotiated,
    ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
  });

  /** A forgotten session is initialised again with the same request the client first sent. */
  const renewSession = (): Promise<void> => {
    renewing ??= (async () => {
      const first = initialization;
      if (!first) throw new Error("MCP HTTP server forgot a session that was never initialised");
      sessionId = undefined;
      const headers = {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...authHeaders,
      };
      const response = await post(first.body, {
        ...headers,
        "mcp-protocol-version": protocolVersion,
      });
      if (!response.ok) throw new TypeError("MCP HTTP server refused a new session");
      validateResponse(response, true);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await readBoundedBody(response.body),
      );
      let reply: RpcEnvelope | undefined;
      const inspect = (data: string) => {
        const { message } = normalizeRpc(data, authentication);
        if (message.kind === "response") reply = message;
      };
      if (response.headers.get("content-type")?.startsWith("text/event-stream")) {
        createParser({ onEvent: (event) => event.data && inspect(event.data) }).feed(text);
      } else inspect(text);
      if (
        !reply ||
        !("result" in reply) ||
        objectValue(reply.result)?.["protocolVersion"] !== negotiated
      )
        throw new TypeError("MCP HTTP server did not restart the session");
      const ready = await post(
        new TextDecoder().decode(encodeRpcNotification("notifications/initialized")),
        { ...headers, ...sessionHeaders() },
      );
      if (ready.status !== 202) throw new TypeError("MCP HTTP server refused a new session");
      await readBoundedBody(ready.body);
      if (listening) await openListener();
    })().finally(() => {
      renewing = undefined;
    });
    return renewing;
  };

  const send = async (frame: Uint8Array): Promise<void> => {
    assertCurrent();
    const message = parseRpcEnvelope(frame);
    const body = new TextDecoder("utf-8", { fatal: true }).decode(frame);
    if (
      message.kind !== "request" &&
      message.kind !== "notification" &&
      message.kind !== "response"
    ) {
      throw new TypeError("MCP HTTP transport cannot send a JSON-RPC error envelope");
    }
    const headers: Record<string, string> = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...sessionHeaders(),
      ...authHeaders,
    };
    if (modern) {
      // Per-request cancellation is deliberately refused; close/abort never claims remote rollback.
      if (message.kind !== "request" || message.method === "initialize") {
        throw new TypeError(
          "Modern MCP HTTP requires requests, not legacy initialization or control",
        );
      }
      const params = objectValue(message.params);
      const meta = objectValue(params?.["_meta"]);
      if (meta?.[VERSION_META] !== protocolVersion || !objectValue(meta[CAPABILITIES_META])) {
        throw new TypeError(
          "Modern MCP HTTP requires matching version and client capabilities metadata",
        );
      }
      if (!/^[\t\x20-\x7e]+$/u.test(message.method) || message.method.trim() !== message.method) {
        throw new TypeError("MCP HTTP method cannot be represented as a plain ASCII header");
      }
      headers["mcp-method"] = message.method;
      if (
        message.method === "tools/call" ||
        message.method === "prompts/get" ||
        message.method === "resources/read"
      ) {
        const name = params?.[message.method === "resources/read" ? "uri" : "name"];
        if (typeof name !== "string") {
          throw new TypeError("MCP HTTP mirrored name must be a string");
        }
        headers["mcp-name"] = headerValue(name);
        if (message.method === "tools/call") {
          mirrorParameters(headers, toolHeaders?.get(name) ?? [], params?.["arguments"]);
        }
      }
    }

    let requestKey: string | undefined;
    let serverResponseKey: string | undefined;
    if (message.kind === "request") {
      requestKey = rpcIdKey(message.id);
      if (clientRequestIds.has(requestKey) || clientRequests.size >= limits.maxActiveRequests) {
        stopWith(new RangeError("MCP HTTP transport exceeded or reused its active request IDs"));
      }
      clientRequestIds.add(requestKey);
      clientRequests.add(requestKey);
      requestIds.set(requestKey, message.id);
      if (message.method === "initialize") initialization = { id: message.id, body };
    } else if (message.kind === "response") {
      serverResponseKey = rpcIdKey(message.id);
      if (!serverRequests.has(serverResponseKey)) {
        throw new TypeError("MCP HTTP client response did not match a server request");
      }
    }
    const requestPost = message.kind === "request";
    if (requestPost) {
      if (activePosts >= limits.maxActiveRequests) {
        stopWith(new RangeError("MCP HTTP transport exceeded its active request limit"));
      }
      activePosts++;
    } else {
      if (activeControlPosts >= limits.maxActiveRequests) {
        stopWith(new RangeError("MCP HTTP transport exceeded its active response POST limit"));
      }
      activeControlPosts++;
    }
    let responseStreamOwnsPost = false;
    let response: Response | undefined;
    try {
      assertCurrent();
      if (authorizeSubmission) {
        const authorized: unknown = authorizeSubmission();
        if (authorized !== true)
          throw new McpSubmissionDeniedError("MCP submission authority is no longer current");
      }
      response = await post(body, headers);
      assertCurrent();
      const forgotten = response.status === 404 && headers["mcp-session-id"] !== undefined;
      if (forgotten) {
        void response.body?.cancel().catch(() => undefined);
        await renewSession();
        if (message.kind !== "request") return;
        // The server may have restarted with other tools: have them listed again.
        if (!message.method.endsWith("/list"))
          deliver(encodeRpcNotification(MCP_SESSION_RESTARTED));
        // A call is not repeated: what it names may not be what the user approved.
        if (message.method === "tools/call") {
          if (requestKey !== undefined) clientRequests.delete(requestKey);
          deliver(
            errorReplyFrame(
              message.id,
              "The MCP session expired and was restarted. The call was not run; try it again.",
            ),
          );
          return;
        }
        response = await post(body, { ...headers, ...sessionHeaders() });
        assertCurrent();
      }
      validateResponse(response, message.kind === "request" && message.method === "initialize");

      if (message.kind !== "request") {
        if (response.status !== 202) {
          throw new TypeError("MCP HTTP notifications and client responses require an empty 202");
        }
        const acknowledgement = await readBoundedBody(response.body);
        if (acknowledgement.byteLength !== 0) {
          throw new TypeError("MCP HTTP 202 acknowledgement had a nonempty body");
        }
        if (serverResponseKey !== undefined) serverRequests.delete(serverResponseKey);
        return;
      }
      const modernHttpError = modern && (response.status === 400 || response.status === 404);
      if (response.status !== 200 && !modernHttpError) {
        throw new TypeError("MCP HTTP request did not receive a 200 response");
      }
      if (requestKey === undefined) {
        throw new TypeError("MCP HTTP request response has no correlated request ID");
      }

      const type = mediaType(response);
      if (type === "application/json") {
        const bytes = await readBoundedBody(response.body);
        assertCurrent();
        let text: string;
        try {
          text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch (error) {
          throw new TypeError("MCP HTTP JSON response was not valid UTF-8", { cause: error });
        }
        const normalized = normalizeRpc(text, authentication);
        if (
          modernHttpError &&
          (normalized.message.kind !== "response" ||
            !("error" in normalized.message) ||
            !(response.status === 400
              ? [-32020, -32021, -32022].includes(normalized.message.error.code)
              : normalized.message.error.code === -32601))
        ) {
          throw new TypeError("MCP HTTP error response was not a recognized modern error");
        }
        acceptMessage(normalized.message, normalized.frame, requestKey);
        if (!clientResponses.has(requestKey)) {
          throw new TypeError("MCP HTTP JSON response omitted its correlated result");
        }
        clientRequests.delete(requestKey);
        clientResponses.delete(requestKey);
        return;
      }
      if (modernHttpError) {
        throw new TypeError("MCP HTTP error response requires correlated JSON");
      }
      if (type !== "text/event-stream" || !response.body) {
        throw new TypeError("MCP HTTP server returned an unsupported response media type");
      }
      responseStreamOwnsPost = true;
      const processing = consumeSse(
        response.body,
        requestKey,
        message.method === "subscriptions/listen",
      ).catch((error: unknown) => {
        if (!stopped) terminate(asError(error));
      });
      void processing;
    } catch (error) {
      if (response?.body && !response.body.locked) {
        void response.body.cancel(asError(error)).catch(() => undefined);
      }
      if (
        !stopped &&
        requestKey !== undefined &&
        response?.ok &&
        error instanceof McpResultTooLargeError
      ) {
        refuseResult(requestKey, error);
        return;
      }
      if (!stopped) terminate(asError(error));
      throw stopped ?? asError(error);
    } finally {
      if (requestPost && !responseStreamOwnsPost && activePosts > 0) activePosts--;
      if (!requestPost && activeControlPosts > 0) activeControlPosts--;
    }
  };

  const openListener = async (): Promise<void> => {
    assertCurrent();
    const response = await raceStopped(
      fetch(endpoint, {
        method: "GET",
        headers: { accept: "text/event-stream", ...sessionHeaders(), ...authHeaders },
        credentials: "omit",
        redirect: "error",
        signal: requestController.signal,
      }).then(fenceResponse),
    );
    assertCurrent();
    validateResponse(response, false);
    if (response.status !== 200 || mediaType(response) !== "text/event-stream" || !response.body) {
      await response.body?.cancel();
      throw new Error("MCP server advertised updates but its notification stream is unavailable");
    }
    void consumeSse(response.body, "", true).catch((error: unknown) => terminate(asError(error)));
  };

  return {
    send,
    async listen() {
      if (modern) throw new TypeError("Modern MCP uses subscriptions/listen");
      listening = true;
      await openListener();
    },
    receive() {
      assertCurrent();
      const queued = queue.shift();
      if (queued) {
        queuedBytes -= queued.byteLength;
        return Promise.resolve(queued);
      }
      if (modern && receivers.length >= limits.maxActiveRequests) {
        stopWith(new RangeError("MCP HTTP transport exceeded its pending receive limit"));
      }
      const receiver = deferred<Uint8Array>();
      receivers.push(receiver);
      return raceStopped(receiver.promise).catch((error: unknown) => {
        const index = receivers.indexOf(receiver);
        if (index >= 0) receivers.splice(index, 1);
        throw error;
      });
    },
    close() {
      // The owner aborts its signal before closing, so a stopped transport still ends its session.
      const ending =
        sessionId === undefined || !isCurrentAuthority() ? undefined : sessionHeaders();
      sessionId = undefined;
      terminate(new Error("MCP HTTP transport closed"));
      // Best effort: the server drops the session by itself if this never arrives.
      if (ending)
        void fetch(endpoint, {
          method: "DELETE",
          headers: { ...ending, ...authHeaders },
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.timeout(2_000),
        })
          .then((response) => response.body?.cancel())
          .catch(() => undefined);
    },
  };
}
