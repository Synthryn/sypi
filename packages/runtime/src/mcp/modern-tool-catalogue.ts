import { McpSubmissionDeniedError } from "./streamable-http-transport.ts";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import type { ModernHttpGeneration } from "./modern-http-generation.ts";
import {
  captureModernToolHeaders,
  projectModernToolHeaders,
  type ModernToolHeaders,
} from "./modern-http-headers.ts";
import {
  toolCallResult,
  type CurrentMcpCatalogue,
  type CurrentMcpCatalogueEntry,
  type CurrentMcpCatalogueScope,
} from "./tool-catalogue.ts";

type Invocation = Parameters<CurrentMcpCatalogue<"tools">["invokeTool"]>[0];
type Outcome = Awaited<ReturnType<CurrentMcpCatalogue<"tools">["invokeTool"]>>;
type ModernToolScope = Omit<CurrentMcpCatalogueScope, "createTransport">;

function object(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Private bridge for an explicitly captured generation, not activation or an authority grant. */
export class ModernToolCatalogue {
  readonly #generation: ModernHttpGeneration;
  readonly #scope: ModernToolScope;
  readonly #entries: readonly CurrentMcpCatalogueEntry<"tools">[];
  readonly #headers: ModernToolHeaders;
  readonly #timeoutMs: number;
  #busy = false;
  #invalidated = false;

  constructor(generation: ModernHttpGeneration, scope: ModernToolScope) {
    const timeoutMs = scope.timeoutMs ?? 10_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000)
      throw new RangeError("Modern MCP invocation timeout must be between 1 and 30000ms");
    if (generation.protocolVersion !== "2026-07-28")
      throw new TypeError("Modern MCP catalogue requires the captured 2026 generation");
    this.#generation = generation;
    this.#scope = Object.freeze({ ...scope });
    this.#timeoutMs = timeoutMs;
    this.#headers = captureModernToolHeaders(generation.modernToolSchemas);
    this.#entries = Object.freeze(
      generation.tools.map((descriptor) => {
        const name = descriptor["name"];
        if (typeof name !== "string" || !this.#headers.has(name))
          throw new TypeError("Modern MCP tool is outside its captured schema generation");
        return Object.freeze({
          descriptor,
          provenance: Object.freeze({
            source: scope.source,
            context: scope.context,
            account: scope.account,
            version: scope.version,
            generation: scope.generation,
            ...(scope.serverIdentity === undefined ? {} : { serverIdentity: scope.serverIdentity }),
            family: "tools" as const,
            name,
          }),
        });
      }),
    );
  }

  #current(): boolean {
    if (this.#invalidated || !this.#scope.enabled || this.#scope.signal.aborted) return false;
    try {
      const current =
        Object.is(this.#scope.isCurrentAuthority(), true) &&
        !this.#scope.signal.aborted &&
        !this.#invalidated;
      if (!current) this.#invalidated = true;
      return current;
    } catch {
      this.#invalidated = true;
      return false;
    }
  }

  get isBusy(): boolean {
    return this.#busy;
  }

  get entries(): readonly CurrentMcpCatalogueEntry<"tools">[] | undefined {
    return this.#current() ? this.#entries : undefined;
  }

  async invokeTool(input: Invocation): Promise<Outcome> {
    const current = () =>
      this.#current() && !input.signal?.aborted && this.#entries.includes(input.entry);
    const authorized = () => {
      try {
        return input.authorizeInvocation?.() === true && current();
      } catch {
        return false;
      }
    };
    if (this.#busy || !current()) return { status: "denied" };
    const id = randomUUID();
    let frame: Uint8Array;
    try {
      frame = encodeRpcRequest("tools/call", id, {
        name: input.entry.provenance.name,
        arguments: input.arguments,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": this.#generation.protocolVersion,
          "io.modelcontextprotocol/clientInfo": this.#generation.clientInfo,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      });
      const snapshot = parseRpcEnvelope(frame);
      if (snapshot.kind !== "request" || !object(snapshot.params)) return { status: "denied" };
      projectModernToolHeaders(
        this.#headers,
        input.entry.provenance.name,
        snapshot.params["arguments"],
      );
    } catch {
      return { status: "denied" };
    }
    if (!authorized() || this.#busy) return { status: "denied" };
    this.#busy = true;
    let transport: CurrentMcpTransport | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectStopped!: (reason: Error) => void;
    const stopped = new Promise<never>((_resolve, reject) => {
      rejectStopped = reject;
    });
    // The abort promise may settle before the exchange is attached.
    void stopped.catch(() => {});
    const stop = () => {
      rejectStopped(new Error("Modern MCP invocation stopped"));
      try {
        transport?.close();
      } catch {
        this.#invalidated = true;
      }
    };
    this.#scope.signal.addEventListener("abort", stop, { once: true });
    input.signal?.addEventListener("abort", stop, { once: true });
    let sent = false;
    let accepted: ControlObject | undefined;
    try {
      transport = this.#generation.createTransport(authorized);
      const ownedTransport = transport;
      if (!authorized()) return { status: "denied" };
      const deadline = performance.now() + this.#timeoutMs;
      timer = setTimeout(stop, this.#timeoutMs);
      // No await separates exact invocation authorization from the raw producer's POST.
      sent = true;
      const send = transport.send(frame);
      const receive = async () => {
        let bytes = frame.byteLength;
        for (let frames = 0; frames < 256; frames++) {
          const responseFrame = await ownedTransport.receive();
          bytes += responseFrame.byteLength;
          if (
            performance.now() >= deadline ||
            responseFrame.byteLength > MAX_CONTROL_FRAME_BYTES ||
            bytes > 4 * MAX_CONTROL_FRAME_BYTES ||
            !current()
          )
            throw new Error("Modern MCP invocation exceeded its live exchange boundary");
          const response = parseRpcEnvelope(responseFrame);
          if (response.kind === "notification") {
            if (response.method === "notifications/tools/list_changed") {
              this.#invalidated = true;
              throw new Error("Modern MCP captured tool generation changed");
            }
            if (frames % 16 === 15) await yieldToEventLoop();
            continue;
          }
          if (response.kind !== "response" || response.id !== id || !("result" in response))
            throw new TypeError("Modern MCP invocation requires its correlated result");
          const value = toolCallResult(response.result);
          if (
            !value ||
            (value["resultType"] !== undefined && value["resultType"] !== "complete") ||
            !authorized()
          )
            throw new TypeError("Modern MCP invocation has no authorized completed result");
          accepted = value;
          return;
        }
        throw new RangeError("Modern MCP invocation exceeded its frame limit");
      };
      await Promise.race([Promise.all([send, receive()]), stopped]);
      if (!accepted) {
        this.#invalidated = true;
        return { status: "unknown" };
      }
      return { status: "completed", value: accepted };
    } catch (error) {
      // Known completion is runtime accounting; the consumer separately authorizes projection.
      if (accepted) return { status: "completed", value: accepted };
      if (error instanceof McpSubmissionDeniedError) return { status: "denied" };
      if (sent) this.#invalidated = true;
      return { status: sent ? "unknown" : "denied" };
    } finally {
      clearTimeout(timer);
      this.#scope.signal.removeEventListener("abort", stop);
      input.signal?.removeEventListener("abort", stop);
      try {
        transport?.close();
      } catch {
        this.#invalidated = true;
      } finally {
        this.#busy = false;
      }
    }
  }
}
