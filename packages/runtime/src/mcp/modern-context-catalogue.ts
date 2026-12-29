import { performance } from "node:perf_hooks";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
} from "../../../protocol/src/session-contract.ts";
import type { ModernHttpGeneration } from "./modern-http-generation.ts";
import {
  exchangeModernMcp,
  prepareModernMcpRequest,
  type ModernMcpRequest,
} from "./modern-exchange.ts";
import { captureMcpCatalogueEntry, contextCallResult } from "./catalogue-validation.ts";
import {
  type CurrentMcpCatalogueEntry,
  type CurrentMcpCatalogueScope,
  type CurrentMcpContextFamily,
} from "./tool-catalogue.ts";
import type { CurrentMcpContextInvocation, CurrentMcpInvocationResult } from "./invocation.ts";
import { isControlObject } from "../../../protocol/src/value-guards.ts";

const CONTEXT_FAMILIES = ["resources", "prompts"] as const;
interface ContextCatalogueState {
  revision: number;
  entries?: readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[];
}
type ModernMcpContextScope = Omit<CurrentMcpCatalogueScope, "createTransport">;
/** Context requests share the captured HTTP generation, never a competing legacy reader. */
export class ModernContextCatalogue {
  readonly #generation: ModernHttpGeneration;
  readonly #scope: ModernMcpContextScope;
  readonly #timeoutMs: number;
  readonly #callTimeoutMs: number;
  readonly #states: Record<CurrentMcpContextFamily, ContextCatalogueState> = {
    resources: { revision: 0 },
    prompts: { revision: 0 },
  };
  #busy = false;
  constructor(generation: ModernHttpGeneration, scope: ModernMcpContextScope) {
    if (scope.version !== "2026-07-28")
      throw new TypeError("Modern context requires explicit current revision");
    const timeout = scope.timeoutMs ?? 10_000;
    if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 30_000)
      throw new RangeError("MCP context timeout is outside the supported bound");
    this.#generation = generation;
    this.#scope = Object.freeze({ ...scope });
    this.#timeoutMs = timeout;
    this.#callTimeoutMs = scope.callTimeoutMs ?? timeout;
  }
  #current(): boolean {
    if (!this.#scope.enabled || this.#scope.signal.aborted) return false;
    try {
      return this.#scope.isCurrentAuthority();
    } catch {
      return false;
    }
  }
  get isBusy(): boolean {
    return this.#busy;
  }
  supportsFamily(family: CurrentMcpContextFamily): boolean {
    return this.#current() && isControlObject(this.#generation.capabilities[family]);
  }
  contextEntries(
    family: CurrentMcpContextFamily,
  ): readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[] | undefined {
    return this.#current() ? this.#states[family].entries : undefined;
  }
  invalidate(family: CurrentMcpContextFamily): void {
    this.#states[family].revision++;
    delete this.#states[family].entries;
  }
  #notification(method: string): void {
    for (const family of CONTEXT_FAMILIES) {
      const state = this.#states[family];
      const capability = this.#generation.capabilities[family];
      if (
        method === `notifications/${family}/list_changed` &&
        isControlObject(capability) &&
        capability["listChanged"] === true
      ) {
        state.revision++;
        delete state.entries;
      }
    }
  }
  async refreshContext(
    family: CurrentMcpContextFamily,
  ): Promise<readonly CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[]> {
    if (!this.supportsFamily(family))
      throw new Error("MCP context family is not advertised or current");
    if (this.#busy) throw new Error("MCP context discovery or invocation is busy");
    const state = this.#states[family];
    if (!state) throw new Error("MCP context family state is unavailable");
    this.#busy = true;
    delete state.entries;
    const revision = state.revision;
    const deadline = performance.now() + this.#timeoutMs;
    const entries: CurrentMcpCatalogueEntry<CurrentMcpContextFamily>[] = [];
    const identities = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let bytes = 0;
    let frames = 0;
    try {
      for (let page = 0; page < 32; page++) {
        if (!this.#current() || performance.now() >= deadline)
          throw new Error("MCP context discovery expired");
        const request = prepareModernMcpRequest(
          this.#generation,
          family === "resources" ? "resources/list" : "prompts/list",
          cursor === undefined ? {} : { cursor },
        );
        const result = await exchangeModernMcp({
          generation: this.#generation,
          request,
          ownerSignal: this.#scope.signal,
          timeoutMs: Math.max(1, Math.ceil(deadline - performance.now())),
          current: () => this.#current() && state.revision === revision,
          authorize: () => true,
          validate: (value) =>
            isControlObject(value) && Array.isArray(value[family]) ? value : undefined,
          notification: (method) => this.#notification(method),
          invalidate: () => {
            delete state.entries;
          },
          account: (size) => {
            bytes += size;
            frames++;
            if (
              bytes > 4 * MAX_CONTROL_FRAME_BYTES ||
              frames > 256 ||
              performance.now() >= deadline
            )
              throw new RangeError("MCP context discovery exceeded its aggregate bound");
          },
        });
        if (result.status !== "completed")
          throw new Error("MCP context discovery did not complete");
        const listed = result.value[family];
        if (!Array.isArray(listed) || entries.length + listed.length > 500)
          throw new RangeError("MCP context discovery exceeded its item bound");
        for (const value of listed) {
          const entry = captureMcpCatalogueEntry(family, value, {
            source: this.#scope.source,
            context: this.#scope.context,
            account: this.#scope.account,
            version: this.#scope.version,
            generation: this.#scope.generation,
            catalogueRevision: revision,
            ...(this.#scope.serverIdentity === undefined
              ? {}
              : { serverIdentity: this.#scope.serverIdentity }),
          });
          const identity =
            entry.provenance.family === "resources" ? entry.provenance.uri : entry.provenance.name;
          if (identities.has(identity))
            throw new TypeError("MCP context catalogue contains duplicate targets");
          identities.add(identity);
          entries.push(entry);
        }
        const next = result.value["nextCursor"];
        if (next === undefined) {
          if (!this.#current() || state.revision !== revision)
            throw new Error("MCP context generation changed");
          state.entries = Object.freeze(entries);
          return state.entries;
        }
        if (typeof next !== "string" || !next || cursors.has(next))
          throw new TypeError("MCP context cursor is invalid or repeated");
        cursors.add(next);
        cursor = next;
      }
      throw new RangeError("MCP context discovery exceeded its page bound");
    } finally {
      this.#busy = false;
    }
  }
  async invokeContext(input: CurrentMcpContextInvocation): Promise<CurrentMcpInvocationResult> {
    const family = input.entry.provenance.family;
    const state = this.#states[family];
    const current = () =>
      this.#current() && !input.signal?.aborted && state?.entries?.includes(input.entry) === true;
    if (
      this.#busy ||
      !current() ||
      !state ||
      Object.values(input.arguments).some((value) => typeof value !== "string") ||
      (family === "resources" && Object.keys(input.arguments).length !== 0)
    )
      return { status: "denied" };
    const provenance = input.entry.provenance;
    const params: ControlObject =
      provenance.family === "resources"
        ? { uri: provenance.uri }
        : { name: provenance.name, arguments: input.arguments };
    let request: ModernMcpRequest;
    try {
      request = prepareModernMcpRequest(
        this.#generation,
        family === "resources" ? "resources/read" : "prompts/get",
        params,
      );
    } catch {
      return { status: "denied" };
    }
    this.#busy = true;
    try {
      return await exchangeModernMcp({
        generation: this.#generation,
        request,
        ownerSignal: this.#scope.signal,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        timeoutMs: this.#callTimeoutMs,
        current,
        authorize: () => input.authorizeInvocation?.() === true,
        validate: (value) => contextCallResult(family, value),
        notification: (method) => this.#notification(method),
        invalidate: () => {
          delete state.entries;
        },
      });
    } finally {
      this.#busy = false;
    }
  }
}
