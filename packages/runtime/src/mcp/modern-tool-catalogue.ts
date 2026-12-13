import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ModernHttpGeneration } from "./modern-http-generation.ts";
import {
  captureModernToolHeaders,
  projectModernToolHeaders,
  type ModernToolHeaders,
} from "./modern-http-headers.ts";
import { toolCallResult } from "./catalogue-validation.ts";
import { type CurrentMcpCatalogueEntry, type CurrentMcpCatalogueScope } from "./tool-catalogue.ts";
import type { CurrentMcpInvocationResult, CurrentMcpToolInvocation } from "./invocation.ts";
import {
  type ModernMcpRequest,
  exchangeModernMcp,
  prepareModernMcpRequest,
} from "./modern-exchange.ts";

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
  invalidate(): void {
    this.#invalidated = true;
  }

  async invokeTool(input: CurrentMcpToolInvocation): Promise<CurrentMcpInvocationResult> {
    const current = () =>
      this.#current() && !input.signal?.aborted && this.#entries.includes(input.entry);
    if (this.#busy || !current()) return { status: "denied" };
    let request: ModernMcpRequest;
    try {
      request = prepareModernMcpRequest(this.#generation, "tools/call", {
        name: input.entry.provenance.name,
        arguments: input.arguments,
      });
      const snapshot = parseRpcEnvelope(request.frame);
      if (snapshot.kind !== "request" || !object(snapshot.params)) return { status: "denied" };
      projectModernToolHeaders(
        this.#headers,
        input.entry.provenance.name,
        snapshot.params["arguments"],
      );
    } catch {
      return { status: "denied" };
    }
    if (this.#busy || !current()) return { status: "denied" };
    this.#busy = true;
    try {
      return await exchangeModernMcp({
        generation: this.#generation,
        request,
        ownerSignal: this.#scope.signal,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        timeoutMs: this.#timeoutMs,
        current,
        authorize: () => input.authorizeInvocation?.() === true,
        validate: toolCallResult,
        notification: (method) => {
          if (method === "notifications/tools/list_changed") {
            this.#invalidated = true;
            throw new Error("Modern MCP captured tool generation changed");
          }
        },
        invalidate: () => {
          this.#invalidated = true;
        },
      });
    } finally {
      this.#busy = false;
    }
  }
}
