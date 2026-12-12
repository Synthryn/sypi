import { randomUUID } from "node:crypto";
import {
  capturePluginHookOutput,
  isPluginHookInput,
  type PluginControllerInput,
  type PluginHookTool,
  type PluginRunScope,
  type PluginTextMessage,
  type PluginTransformInput,
} from "../../../protocol/src/plugin-hooks-contract.ts";
import type { PluginMessageCollapse } from "../../../protocol/src/plugin-message-collapse.ts";
import {
  MAX_STREAM_WATCH_CHARS,
  type PluginStreamWatchInput,
} from "../../../protocol/src/plugin-stream-watch.ts";
import type {
  PluginHostJson,
  PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import { text as isHookText } from "../../../protocol/src/plugin-hook-guards.ts";
import { isUnattendedSubmission } from "../sessions/admission-ceiling.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { PluginCommandDispatcher } from "./dispatch.ts";
import type { PluginEventPublisher } from "./hooks.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
type Binding = NonNullable<Admitted["customization"]>["bindings"][number];
type Phase = "message.before_request" | "model.before_request" | "tool.before_effect";

/** Bounded wait for one transform; a slow hook aborts its phase rather than being skipped. */
const REQUEST_TRANSFORM_DEADLINE_MS = 5_000;

/**
 * A transform refused or failed. Requests are not sent and tools do not run; there is no
 * silent fallback to the untransformed value.
 */
export class RequestTransformRefusal extends Error {
  readonly phase: Phase;
  readonly reason: "refused" | "failed";
  /** A refused tool call: who stopped it and what they said (bounded, not yet redacted). */
  readonly by:
    | { readonly packageId: string; readonly source: string; readonly message: string }
    | undefined;
  constructor(phase: Phase, reason: "refused" | "failed", by?: RequestTransformRefusal["by"]) {
    super(
      reason === "refused"
        ? `A plugin ${phase} transform refused this operation.`
        : `A plugin ${phase} transform failed; the operation was not run.`,
    );
    this.phase = phase;
    this.reason = reason;
    this.by = by;
  }
}

interface BoundTransform {
  /** The package's display name: what the user is told stopped the request. */
  readonly source: string;
  readonly origin: string;
  readonly packageId: string;
  readonly run: (
    input: PluginTransformInput | PluginControllerInput | PluginStreamWatchInput,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  /** The manifest declared `includeResults`: the hook is given tool results and request text in pieces. */
  readonly results?: true;
}
const transforms = new WeakMap<Admitted, Record<Phase, BoundTransform[]>>();
/** The `run.before_settle` controllers of a root run, in the admission's captured order. */
const settlers = new WeakMap<Admitted, BoundTransform[]>();
/** The `stream.watch` controllers of a run, in the admission's captured order. */
const watchers = new WeakMap<Admitted, BoundTransform[]>();
const settleEvents = new WeakMap<Admitted, Pick<PluginEventPublisher, "idle">>();
/** How long a turn waits for observers to hear what happened before asking whether it may end. */
const OBSERVER_DRAIN_MS = 3_000;
/** A turn-end hook may run commands; the plugin is given this long to answer. */
const SETTLE_DEADLINE_MS = 30_000;
/** A watcher is given this long to answer one question; the stream never waits for it. */
const WATCH_DEADLINE_MS = 4_000;
const refusals = new WeakMap<Admitted, string>();
const MAX_REFUSAL_REASON = 200;
/** A refused tool call shows its refusal on a card, which has room for more than the request notice. */
const MAX_CARD_MESSAGE = 400;

/**
 * What a request hook said when it kept a request from going out, attributed to its package and
 * taken once: the failed turn shows it instead of a wording about the session itself.
 */
export function takeRequestRefusal(admitted: Admitted): string | undefined {
  const text = refusals.get(admitted);
  refusals.delete(admitted);
  return text;
}

/** Makes the turn that ends now show `text`, as a hook's refusal would. */
export function recordRequestRefusal(admitted: Admitted, text: string): void {
  refusals.set(admitted, text.slice(0, MAX_CARD_MESSAGE));
}

/** Absence leaves every request and tool call exactly as built by the core. */
export function bindRequestTransforms(
  admitted: Admitted,
  dispatcher: PluginCommandDispatcher,
  events?: Pick<PluginEventPublisher, "idle">,
  settles = true,
): void {
  const runId = admitted.execution.runId;
  const selected: Record<Phase, Binding[]> = {
    "message.before_request": [],
    "model.before_request": [],
    "tool.before_effect": [],
  };
  // Bindings are already in the admission's captured execution order.
  const controllers: Binding[] = [];
  const watching: Binding[] = [];
  const wantsResults = new Set<Binding>();
  for (const binding of admitted.customization?.bindings ?? []) {
    const descriptor = dispatcher.customizationDescriptor(runId, {
      registrationId: binding.registrationId,
      expectedRevision: binding.revision,
    });
    if (descriptor?.kind === "controller")
      (descriptor.phase === "stream.watch" ? watching : controllers).push(binding);
    if (descriptor?.kind !== "transforming-hook" || descriptor.phase === "tool.after_result")
      continue;
    selected[descriptor.phase].push(binding);
    if (descriptor.includeResults === true) wantsResults.add(binding);
  }
  if (
    Object.values(selected).every((list) => list.length === 0) &&
    controllers.length === 0 &&
    watching.length === 0
  )
    return;
  const graph = (() => {
    try {
      return dispatcher.generations.current().graph;
    } catch {
      return undefined;
    }
  })();
  const packages = graph?.packages ?? [];
  const owner = {
    identity: admitted.admission.scope.identity,
    profileId: admitted.execution.profileId,
    configRevision: admitted.execution.configRevision,
    clientId: admitted.admission.scope.clientId,
    submissionId: admitted.admission.scope.submissionId,
    admittedConfig: admitted.admission.profile as unknown as PluginHostJson,
    // Hooks may refresh their own panels and status, keep their own saved state, read the run's
    // tool list and ask the background model a question; the dispatcher refuses everything else.
    permissionCeiling: [
      "presentation.publish",
      "state.read",
      "state.write",
      "tool.catalog",
      "model.background",
    ] as const,
  };
  const invoke = (binding: Binding, mode: "transform" | "settle" | "watch"): BoundTransform => ({
    origin: binding.key.origin,
    packageId: binding.key.packageId,
    source:
      packages.find(
        ({ review: { manifest } }) =>
          manifest.identity.origin === binding.key.origin &&
          manifest.identity.id === binding.key.packageId,
      )?.review.manifest.displayName ?? binding.key.packageId,
    ...(wantsResults.has(binding) ? { results: true as const } : {}),
    run: async (input, signal) => {
      const limit =
        mode === "settle"
          ? SETTLE_DEADLINE_MS
          : mode === "watch"
            ? WATCH_DEADLINE_MS
            : REQUEST_TRANSFORM_DEADLINE_MS;
      const deadline = AbortSignal.timeout(limit);
      const outcome = await dispatcher.invokeCustomization(
        { registrationId: binding.registrationId, expectedRevision: binding.revision },
        input as unknown as PluginHostJson,
        owner,
        runId,
        mode === "transform" ? "transform" : "settle",
        signal ? AbortSignal.any([signal, deadline]) : deadline,
        undefined,
        mode === "transform" ? undefined : limit,
      );
      if (outcome.status !== "completed") throw new Error("transform did not complete");
      return outcome.output;
    },
  });
  // A child run never settles on a plugin's say-so: only the user's own turn can be kept going. A
  // turn a package submitted is not the user's either: the package awaits its answer, and a nudge
  // from any plugin would replace the reply it reads.
  if (settles && runScopeOf(admitted).kind === "root" && controllers.length > 0) {
    settlers.set(
      admitted,
      controllers.map((binding) => invoke(binding, "settle")),
    );
    if (events) settleEvents.set(admitted, events);
  }
  if (watching.length > 0)
    watchers.set(
      admitted,
      watching.map((binding) => invoke(binding, "watch")),
    );
  transforms.set(admitted, {
    "message.before_request": selected["message.before_request"].map((binding) =>
      invoke(binding, "transform"),
    ),
    "model.before_request": selected["model.before_request"].map((binding) =>
      invoke(binding, "transform"),
    ),
    "tool.before_effect": selected["tool.before_effect"].map((binding) =>
      invoke(binding, "transform"),
    ),
  });
}

function scopeOf(admitted: Admitted, operationId: string): PluginHostScope {
  return {
    ...admitted.admission.scope.identity,
    ...admitted.execution,
    operationId,
  };
}

/** A child run is told apart from the user's run by its admission, never by what it was asked. */
function runScopeOf(admitted: Admitted): PluginRunScope {
  const role = admitted.admission.receipt.queue?.enqueue.child?.snapshot.role;
  return role === undefined
    ? { kind: "root" }
    : {
        kind: "child",
        owner: {
          origin: role.origin,
          packageId: role.packageId,
          contributionId: role.contributionId,
        },
      };
}

/** A hook that did not answer cleanly still keeps the request back; the user is told which one. */
function failure(admitted: Admitted, phase: Phase, transform: BoundTransform) {
  if (phase !== "tool.before_effect")
    refusals.set(admitted, `Stopped by ${transform.source}: its hook failed, so nothing was sent.`);
  return new RequestTransformRefusal(
    phase,
    "failed",
    phase === "tool.before_effect"
      ? {
          packageId: transform.packageId,
          source: transform.source,
          message: "its hook failed, so the call was not run.",
        }
      : undefined,
  );
}

/**
 * One hook call: the output to apply, or undefined when the hook left the input as it was. A hook
 * that failed or refused throws, because the request or call must not go on without it.
 */
async function callHook(
  admitted: Admitted,
  phase: Phase,
  transform: BoundTransform,
  request: PluginTransformInput,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | undefined> {
  const failed = () => failure(admitted, phase, transform);
  // A stopped turn starts no further hooks; the dispatcher cancels the one in flight.
  if (signal?.aborted) throw new RequestTransformRefusal(phase, "failed");
  // Values outside the hook contract (for example oversized text) are never delivered.
  if (!isPluginHookInput(request)) throw failed();
  let output: unknown;
  try {
    output = capturePluginHookOutput(request, await transform.run(request, signal));
  } catch {
    throw signal?.aborted ? new RequestTransformRefusal(phase, "failed") : failed();
  }
  if (!output || typeof output !== "object" || !("status" in output)) throw failed();
  if (output.status === "unchanged") return undefined;
  if (output.status === "refused") {
    const said = ("message" in output && typeof output.message === "string" ? output.message : "")
      .replace(/\s+/gu, " ")
      .trim();
    if (phase !== "tool.before_effect")
      refusals.set(
        admitted,
        `Stopped by ${transform.source}: ${said === "" ? "it refused this request." : said.slice(0, MAX_REFUSAL_REASON)}`,
      );
    throw new RequestTransformRefusal(
      phase,
      "refused",
      phase === "tool.before_effect"
        ? {
            packageId: transform.packageId,
            source: transform.source,
            message: said.slice(0, MAX_CARD_MESSAGE) || "it refused this call.",
          }
        : undefined,
    );
  }
  if (!("value" in output)) throw failed();
  return output;
}

async function apply<T>(
  admitted: Admitted,
  phase: Phase,
  operationId: string,
  input: (scope: PluginHostScope, current: T) => PluginTransformInput,
  read: (value: Record<string, unknown>) => T,
  initial: T,
  signal?: AbortSignal,
  collapses?: PluginMessageCollapse[],
): Promise<T> {
  const list = transforms.get(admitted)?.[phase] ?? [];
  let current = initial;
  for (const transform of list) {
    const output = await callHook(
      admitted,
      phase,
      transform,
      input(scopeOf(admitted, operationId), current),
      signal,
    );
    if (output === undefined) continue;
    if (output["status"] === "collapsed" && collapses?.length === 0) {
      // Later hooks still see the full list; a second claim on the same request is refused.
      collapses.push(...(output["value"] as readonly PluginMessageCollapse[]));
      continue;
    }
    if (output["status"] !== "replaced") throw failure(admitted, phase, transform);
    current = read(output["value"] as Record<string, unknown>);
  }
  return current;
}

/** A tool result string, offered with the messages to a hook that declared `includeResults`. */
export interface RequestResultText {
  readonly id: string;
  readonly text: string;
}
/** Pieces stay well inside the hook text limit and the frame, so one result never sinks a request. */
const PIECE_CHARS = 4000;
const BATCH_CHARS = 12_000;
const BATCH_PIECES = 64;

/** Cuts after a line break when one is near the end, and never inside a surrogate pair. */
function cutPieces(value: string): string[] {
  const parts: string[] = [];
  for (let at = 0; at < value.length;) {
    let end = Math.min(at + PIECE_CHARS, value.length);
    if (end < value.length) {
      const lineEnd = value.lastIndexOf("\n", end - 1);
      if (lineEnd >= at + PIECE_CHARS / 2) end = lineEnd + 1;
      else if ((value.charCodeAt(end) & 0xfc00) === 0xdc00) end--;
    }
    parts.push(value.slice(at, end));
    at = end;
  }
  return parts;
}

/**
 * Gives a hook that declared `includeResults` every text of the request, a few pieces per call.
 * A piece the hook contract cannot carry (a NUL, a lone surrogate) is not offered and stays as is.
 */
async function transformPieces(
  admitted: Admitted,
  requestId: string,
  transform: BoundTransform,
  messages: readonly PluginTextMessage[],
  results: readonly RequestResultText[],
  signal?: AbortSignal,
): Promise<{
  readonly messages: readonly PluginTextMessage[];
  readonly results: readonly RequestResultText[];
}> {
  const units = [...messages, ...results].map((unit) => cutPieces(unit.text));
  type Slot = { readonly parts: string[]; readonly index: number; readonly id: string };
  const offered: Slot[] = units.flatMap((parts, unit) =>
    parts.flatMap((part, index) =>
      isHookText(part) ? [{ parts, index, id: `${unit}.${index}` }] : [],
    ),
  );
  for (let first = 0; first < offered.length;) {
    let last = first;
    for (let size = 0; last < offered.length; last++) {
      size += offered[last]?.parts[offered[last]?.index ?? 0]?.length ?? 0;
      if (last > first && (size > BATCH_CHARS || last - first >= BATCH_PIECES)) break;
    }
    const batch = offered.slice(first, last);
    first = last;
    const output = await callHook(
      admitted,
      "message.before_request",
      transform,
      {
        phase: "message.before_request",
        scope: scopeOf(admitted, requestId),
        run: runScopeOf(admitted),
        messages: [],
        results: batch.map(({ id, parts, index }) => ({ id, text: parts[index] ?? "" })),
      },
      signal,
    );
    if (output === undefined) continue;
    const value = output["value"] as { readonly results?: readonly PluginTextMessage[] };
    if (output["status"] !== "replaced" || value.results === undefined)
      throw failure(admitted, "message.before_request", transform);
    value.results.forEach((piece, at) => {
      const slot = batch[at];
      if (slot) slot.parts[slot.index] = piece.text;
    });
  }
  const joined = units.map((parts) => parts.join(""));
  return {
    messages: messages.map((message, at) => ({ ...message, text: joined[at] ?? message.text })),
    results: results.map((result, at) => ({
      ...result,
      text: joined[messages.length + at] ?? result.text,
    })),
  };
}

/**
 * Applies message transforms in order; ids and roles are fixed by the contract check. A hook may
 * instead name a run of turns to collapse into a report; the caller applies it to this request only.
 * A hook that declared `includeResults` is given `results` too (and every text in pieces); any
 * other hook sees the messages exactly as before and never the results.
 */
export async function transformRequestMessages(
  admitted: Admitted,
  requestId: string,
  messages: readonly PluginTextMessage[],
  signal?: AbortSignal,
  results: readonly RequestResultText[] = [],
): Promise<{
  readonly messages: readonly PluginTextMessage[];
  /** Only when results were offered. */
  readonly results?: readonly RequestResultText[];
  readonly collapses: readonly PluginMessageCollapse[];
}> {
  const collapses: PluginMessageCollapse[] = [];
  let current = { messages, results };
  for (const transform of transforms.get(admitted)?.["message.before_request"] ?? []) {
    if (transform.results) {
      current = await transformPieces(
        admitted,
        requestId,
        transform,
        current.messages,
        current.results,
        signal,
      );
      continue;
    }
    const output = await callHook(
      admitted,
      "message.before_request",
      transform,
      {
        phase: "message.before_request",
        scope: scopeOf(admitted, requestId),
        run: runScopeOf(admitted),
        messages: current.messages,
      },
      signal,
    );
    if (output === undefined) continue;
    if (output["status"] === "collapsed" && collapses.length === 0) {
      // Later hooks still see the full list; a second claim on the same request is refused.
      collapses.push(...(output["value"] as readonly PluginMessageCollapse[]));
      continue;
    }
    if (output["status"] !== "replaced")
      throw failure(admitted, "message.before_request", transform);
    current = {
      ...current,
      messages: (output["value"] as { readonly messages: readonly PluginTextMessage[] }).messages,
    };
  }
  return results.length > 0 ? { ...current, collapses } : { messages: current.messages, collapses };
}

export function transformRequestInstructions(
  admitted: Admitted,
  requestId: string,
  instructions: readonly string[],
  signal?: AbortSignal,
): Promise<readonly string[]> {
  return apply(
    admitted,
    "model.before_request",
    requestId,
    (scope, current) => ({
      phase: "model.before_request",
      scope,
      run: runScopeOf(admitted),
      requestId,
      instructions: current,
    }),
    (value) => value["instructions"] as readonly string[],
    instructions,
    signal,
  );
}

/**
 * Returns the operation to execute. Kind and call identity are fixed by the contract; the
 * transformed operation still goes through normal authorization, so any approval binds to
 * what actually runs.
 */
export function transformToolCall(
  admitted: Admitted,
  batchId: string,
  tool: PluginHookTool,
  signal?: AbortSignal,
): Promise<PluginHookTool> {
  return apply(
    admitted,
    "tool.before_effect",
    tool.callId,
    (scope, current) => ({
      phase: "tool.before_effect",
      scope,
      run: runScopeOf(admitted),
      batchId,
      tool: current,
    }),
    (value) => value["tool"] as PluginHookTool,
    tool,
    signal,
  );
}

/** Whether any message hook of this run declared `includeResults`. */
export function wantsRequestResults(admitted: Admitted): boolean {
  return transforms.get(admitted)?.["message.before_request"].some((item) => item.results) === true;
}

export function hasRequestTransforms(admitted: Admitted, phase: Phase): boolean {
  return (transforms.get(admitted)?.[phase].length ?? 0) > 0;
}

export function hasSettleControllers(admitted: Admitted): boolean {
  return (settlers.get(admitted)?.length ?? 0) > 0;
}

/** A plugin's request that the agent carry on instead of settling. */
interface SettleContinuation {
  readonly instruction: string;
  /** Why, in the plugin's words, for the transcript marker. */
  readonly reason: string;
  /** The package's display name. */
  readonly source: string;
  readonly origin: string;
  readonly packageId: string;
}

/** A controller that could not be asked, so the turn ended without its say. */
interface SettleSkipped {
  readonly source: string;
  readonly why: string;
}

/**
 * Asks each `run.before_settle` controller, in order, whether the turn may settle; the first that
 * wants more work wins. A controller that fails, times out or answers badly lets the turn settle
 * (a broken plugin never keeps a turn open), but it is reported in `skipped` so the person is told.
 * Observers are given a bounded wait to hear the turn's events first, so the controller sees them.
 */
export async function consultSettleControllers(
  admitted: Admitted,
  requestId: string,
  continuations: number,
  signal?: AbortSignal,
  openTodos: readonly string[] = [],
): Promise<{ next?: SettleContinuation; skipped: SettleSkipped[] }> {
  const skipped: SettleSkipped[] = [];
  const events = settleEvents.get(admitted);
  const heard = events === undefined || (await events.idle(OBSERVER_DRAIN_MS, signal));
  for (const [ordinal, controller] of (settlers.get(admitted) ?? []).entries()) {
    if (signal?.aborted) return { skipped };
    const skip = (why: string) => skipped.push({ source: controller.source, why });
    const continuationId = randomUUID();
    const request: PluginControllerInput = {
      phase: "run.before_settle",
      scope: scopeOf(admitted, continuationId),
      cause: { kind: "provider-complete", requestId },
      continuationId,
      depth: Math.min(continuations, 8),
      ordinal: Math.min(ordinal, 32),
      attended: !isUnattendedSubmission(admitted),
      openTodos: openTodos.slice(0, 32),
    };
    if (!isPluginHookInput(request)) {
      skip("its request could not be built");
      continue;
    }
    // Asking while observers are still busy would be refused as reentry: say why, do not guess.
    if (!heard) {
      skip("it was still processing earlier events");
      continue;
    }
    let output: unknown;
    try {
      output = capturePluginHookOutput(request, await controller.run(request, signal));
    } catch {
      if (!signal?.aborted) skip("it did not answer in time or failed");
      continue;
    }
    if (
      output !== null &&
      typeof output === "object" &&
      "decision" in output &&
      output.decision === "continue" &&
      "instruction" in output &&
      typeof output.instruction === "string"
    ) {
      const said = "reason" in output && typeof output.reason === "string" ? output.reason : "";
      const reason = (said || output.instruction).replace(/\s+/gu, " ").trim();
      return {
        next: {
          instruction: output.instruction,
          reason: reason.slice(0, MAX_REFUSAL_REASON),
          source: controller.source,
          origin: controller.origin,
          packageId: controller.packageId,
        },
        skipped,
      };
    }
  }
  return { skipped };
}

/** A reply a `stream.watch` plugin asked to have stopped. */
export interface StreamAbort {
  readonly source: string;
  readonly reason: string;
  readonly instruction: string;
}

/** What a request's stream is fed to; see `watchStream`. */
export interface StreamWatch {
  /** The reply's text so far. */
  readonly text: (text: string) => void;
  /** The next piece of the arguments of the tool calls being streamed. */
  readonly toolInput: (piece: string) => void;
  /** After the stream: waits out the question in flight and asks about what was not yet asked. */
  readonly finish: () => Promise<void>;
}

/** New characters that make a source worth asking about again. */
const WATCH_EVERY = 16;
/** What the next question repeats of the last one, so a match across the join is not missed. */
const WATCH_OVERLAP = 256;
/** Questions asked per request: the cost bound for a very long stream. */
const WATCH_MAX_ASKS = 64;
/** What each source remembers of its own tail. */
const WATCH_KEEP = 16_384;

interface Watched {
  buffer: string;
  total: number;
  asked: number;
}

/**
 * Asks the run's `stream.watch` plugins about a request's stream as it arrives. Never blocks it:
 * at most one question is in flight, each carries only the newest `MAX_STREAM_WATCH_CHARS`
 * characters, and a plugin that fails or is slow is dropped for the rest of the request.
 * `onAbort` is called once, with the first plugin that asked for the reply to stop.
 * shortcut: more than ~4000 new characters between two questions leaves the middle unwatched.
 */
export function watchStream(
  admitted: Admitted,
  requestId: string,
  onAbort: (abort: StreamAbort) => void,
  signal?: AbortSignal,
): StreamWatch | undefined {
  const list = watchers.get(admitted);
  if (list === undefined || list.length === 0) return undefined;
  const sources: Record<PluginStreamWatchInput["source"], Watched> = {
    text: { buffer: "", total: 0, asked: 0 },
    "tool-input": { buffer: "", total: 0, asked: 0 },
  };
  const dropped = new Set<BoundTransform>();
  let asks = 0;
  let aborted = false;
  let inflight: Promise<void> | undefined;

  const pick = (min: number): PluginStreamWatchInput["source"] | undefined => {
    let best: PluginStreamWatchInput["source"] | undefined;
    let most = min - 1;
    for (const name of ["text", "tool-input"] as const) {
      const growth = sources[name].total - sources[name].asked;
      if (growth > most) {
        best = name;
        most = growth;
      }
    }
    return best;
  };
  const ask = async (source: PluginStreamWatchInput["source"]): Promise<void> => {
    const seen = sources[source];
    const size = Math.min(MAX_STREAM_WATCH_CHARS, seen.total - seen.asked + WATCH_OVERLAP);
    const input: PluginStreamWatchInput = {
      phase: "stream.watch",
      scope: scopeOf(admitted, randomUUID()),
      requestId,
      source,
      // Hook text is well-formed and has no NUL; streamed pieces can be cut anywhere.
      text: seen.buffer
        .slice(-size)
        .replace(/\p{Cs}/gu, "")
        .replaceAll("\u0000", ""),
      offset: seen.total,
    };
    seen.asked = seen.total;
    if (!isPluginHookInput(input)) return;
    for (const watcher of list) {
      if (aborted || signal?.aborted || dropped.has(watcher)) continue;
      try {
        const output = capturePluginHookOutput(input, await watcher.run(input, signal));
        if (output === null || typeof output !== "object" || !("decision" in output)) continue;
        if (output.decision === "abort" && "reason" in output && !aborted) {
          aborted = true;
          onAbort({
            source: watcher.source,
            reason: output.reason.replace(/\s+/gu, " ").trim().slice(0, MAX_REFUSAL_REASON),
            instruction: output.instruction,
          });
        }
      } catch {
        dropped.add(watcher);
      }
    }
  };
  const next = (min: number): boolean => {
    if (aborted || inflight !== undefined || asks >= WATCH_MAX_ASKS || signal?.aborted)
      return false;
    const source = pick(min);
    if (source === undefined) return false;
    asks++;
    inflight = ask(source).finally(() => {
      inflight = undefined;
      next(WATCH_EVERY);
    });
    return true;
  };
  const fed = (name: PluginStreamWatchInput["source"], buffer: string, total: number) => {
    const seen = sources[name];
    // A shorter text is a new block: count from its start again.
    if (total < seen.total) seen.asked = 0;
    seen.buffer = buffer;
    seen.total = total;
    next(WATCH_EVERY);
  };
  return {
    text: (text) => fed("text", text, text.length),
    toolInput: (piece) => {
      const seen = sources["tool-input"];
      const buffer = seen.buffer + piece;
      fed(
        "tool-input",
        buffer.length > 2 * WATCH_KEEP ? buffer.slice(-WATCH_KEEP) : buffer,
        seen.total + piece.length,
      );
    },
    finish: async () => {
      for (;;) {
        if (inflight !== undefined) await inflight;
        else if (!next(1)) return;
      }
    },
  };
}
