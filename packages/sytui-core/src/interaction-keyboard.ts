import { keySignature, normalizeKeyStroke, type CommandRegistry } from "./interaction-commands.ts";
import { displayKeySequence } from "./interaction-keymap.ts";
import {
  errorRecord,
  DEFAULT_COMPOSITE_TIMEOUT_MS,
  describeUnknown,
  failure,
  MAX_COMPOSITE_KEYS,
  MAX_COMPOSITE_TIMEOUT_MS,
  success,
  sourceRank,
  validIdentifier,
  type CommandContext,
  type CommandDefinition,
  type CommandInvocation,
  type InteractionResult,
  type KeyBinding,
  type KeyStroke,
  type NodeId,
} from "./interaction-shared.ts";
import type {
  EventDispatchResult,
  EventDispatcher,
  InteractionInput,
} from "./interaction-events.ts";

export interface KeyboardOutcome {
  readonly targetId: NodeId | null;
  readonly command: CommandInvocation | null;
  readonly event: EventDispatchResult | null;
  readonly handled: boolean;
}

export interface CompositeKeyProgress {
  readonly resolution: CompositeKeyResolution;
  /** The normalized sequence considered for this step. */
  readonly sequence: readonly KeyStroke[];
}

export type CompositeKeyClock = () => number;

export interface CompositeKeyRouterOptions {
  readonly maxContracts?: number;
  /** Milliseconds before an incomplete sequence is discarded. */
  readonly timeoutMs?: number;
  /** Inject a monotonic clock for deterministic hosts and tests. */
  readonly now?: CompositeKeyClock;
  /** Permit routes that overlap by exact sequence or prefix. */
  readonly allowOverlapping?: boolean;
}

export interface CompositeKeyDiagnostics {
  readonly contractCount: number;
  readonly pending: readonly KeyStroke[];
  readonly pendingSince: number | null;
  readonly pendingDeadline: number | null;
  readonly timeoutMs: number;
  readonly allowOverlapping: boolean;
  readonly conflicts: readonly CompositeKeyConflictDiagnostic[];
}

/** Stable, bounded inspection data for leader and multi-stroke routes. */
export interface CompositeKeyInspection extends CompositeKeyDiagnostics {
  readonly contracts: readonly CompositeKeyContractInspection[];
  readonly pendingDisplay: string | null;
}

export interface CompositeKeyContractInspection extends CompositeKeyContract {
  readonly signature: string;
  readonly display: string;
}

export interface CompositeKeyConflictDiagnostic {
  readonly kind: "exact" | "prefix";
  readonly signature: string;
  readonly conflictingSignature: string;
  readonly contractId: string;
  readonly conflictingContractId: string;
  readonly commandId: string;
  readonly conflictingCommandId: string;
}

function bindingSequence(binding: KeyBinding): readonly KeyStroke[] {
  return binding.sequence ?? binding.keys ?? [];
}

function keyboardCommandAllowed(definition: CommandDefinition, context: CommandContext): boolean {
  if (definition.disabled === true || (definition.keyboardRoutes?.length ?? 0) === 0) {
    return false;
  }
  if (definition.focusScopeId !== undefined) {
    const activeScope = context.focusScopeId ?? context.modalScopeId;
    if (activeScope !== definition.focusScopeId) return false;
  }
  if (context.modalScopeId !== null) {
    if (definition.source !== "host-safety" && definition.source !== "modal-scope") {
      const targetMatches =
        definition.targetId !== undefined &&
        definition.targetId !== null &&
        definition.targetId === context.focusedNodeId;
      if (!targetMatches) return false;
    }
  }
  return definition.targetId === undefined || definition.targetId === context.focusedNodeId;
}

/** Routes a normalized key sequence through the shared command and event paths. */
export class KeyboardRouter {
  readonly #commands: CommandRegistry;
  readonly #dispatcher: EventDispatcher;
  readonly #composite: CompositeKeyRouter | null;
  #compositeRevision = -1;
  #compositeScopeKey: string | null = null;

  constructor(
    commands: CommandRegistry,
    dispatcher: EventDispatcher,
    composite?: CompositeKeyRouter,
  ) {
    this.#commands = commands;
    this.#dispatcher = dispatcher;
    this.#composite = composite ?? null;
  }

  dispatch(
    input: Extract<InteractionInput, { readonly kind: "keyboard" }>,
    context: CommandContext,
  ): InteractionResult<KeyboardOutcome> {
    // The caller's context can be retained from a previous pointer or
    // programmatic dispatch. Predicate eligibility must observe the same
    // keyboard route that the final command dispatch receives.
    const keyboardContext: CommandContext = { ...context, inputRoute: "keyboard" };
    const composite = this.synchronizeCompositeRoutes();
    if (!composite.ok) return composite;
    if (this.#composite !== null) {
      const scopeKey = `${context.modalScopeId ?? ""}:${context.focusScopeId ?? ""}:${context.focusedNodeId?.toString() ?? ""}`;
      if (this.#compositeScopeKey !== null && this.#compositeScopeKey !== scopeKey) {
        this.#composite.clearPending();
      }
      this.#compositeScopeKey = scopeKey;
    }
    const focusedNodeId = context.focusedNodeId;
    if (!this.focusedTargetAvailable(focusedNodeId)) {
      this.#composite?.clearPending();
      return success(
        Object.freeze({
          targetId: focusedNodeId,
          command: null,
          event: null,
          handled: false,
        }),
      );
    }
    const normalized: KeyStroke[] = [];
    for (const stroke of input.sequence) {
      const result = normalizeKeyStroke(stroke);
      if (!result.ok) return result;
      normalized.push(result.value);
    }
    if (this.#composite !== null && normalized.length !== 1) {
      this.#composite.clearPending();
    }
    const pending = this.#composite?.pending ?? [];
    const eligibility = this.resolveEligibility(keyboardContext, normalized, pending);
    if (!eligibility.ok) return eligibility;
    const eligibleCommandIds = eligibility.value;
    let commandSequence = normalized;
    if (this.#composite !== null && normalized.length === 1) {
      const stroke = normalized[0];
      if (stroke === undefined) {
        return success(
          Object.freeze({
            targetId: context.focusedNodeId,
            command: null,
            event: null,
            handled: false,
          }),
        );
      }
      const progress = this.#composite.advance(stroke, new Set<string>(eligibleCommandIds));
      if (progress.resolution.status === "prefix") {
        return success(
          Object.freeze({
            targetId: context.focusedNodeId,
            command: null,
            event: null,
            handled: true,
          }),
        );
      }
      if (progress.resolution.status === "match") commandSequence = [...progress.sequence];
    }
    const command = this.#commands.dispatch(
      { kind: "keyboard", sequence: commandSequence, targetId: context.focusedNodeId },
      keyboardContext,
      { eligibleCommandIds: new Set<string>(eligibleCommandIds) },
    );
    if (!command.ok) {
      if (command.error.code === "interaction-command-missing") {
        return success(
          Object.freeze({
            targetId: context.focusedNodeId,
            command: null,
            event: null,
            handled: false,
          }),
        );
      }
      return command;
    }
    const targetId = command.value.targetId;
    if (targetId === null) {
      return success(
        Object.freeze({ targetId: null, command: command.value, event: null, handled: true }),
      );
    }
    const event = this.#dispatcher.dispatch(targetId, {
      kind: "keyboard",
      sequence: commandSequence,
    });
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        command: command.value,
        event: event.value,
        handled: true,
      }),
    );
  }

  private resolveEligibility(
    context: CommandContext,
    normalized: readonly KeyStroke[],
    pending: readonly KeyStroke[],
  ): InteractionResult<readonly string[]> {
    const hasPendingStroke = this.#composite !== null && normalized.length === 1;
    if (hasPendingStroke && pending.length > 0) {
      const stroke = normalized[0];
      if (stroke === undefined) return success(Object.freeze([]));

      // Prefer the pending sequence as a whole. A standalone retry route is
      // only relevant after the pending route has no eligible command; this
      // prevents a predicate for an unrelated retry key from poisoning a
      // valid multi-stroke command.
      const pendingResult = this.resolveKeyboardEligibility(context, [[...pending, stroke]], true);
      if (!pendingResult.ok || pendingResult.value.length > 0) return pendingResult;
      return this.resolveKeyboardEligibility(context, [normalized], true);
    }

    // Prefix eligibility only applies while a single stroke is being routed
    // through the composite state machine. An atomic multi-stroke input must
    // match its complete route; considering longer prefixes here can evaluate
    // an unrelated command predicate and poison dispatch.
    return this.resolveKeyboardEligibility(
      context,
      [normalized],
      this.prefixRoutingEnabled(normalized.length),
    );
  }

  /**
   * Resolve only routes that can consume the current sequence before running
   * untrusted context predicates. Exact routes win over longer prefixes, so
   * an unavailable prefix cannot poison an otherwise actionable key.
   */
  private resolveKeyboardEligibility(
    context: CommandContext,
    sequences: readonly (readonly KeyStroke[])[],
    allowPrefixes: boolean,
  ): InteractionResult<readonly string[]> {
    const signatures: string[] = [];
    for (const sequence of sequences) {
      const signature = keySignature(sequence);
      if (!signature.ok) return signature;
      signatures.push(signature.value);
    }

    const exact = new Map<string, CommandDefinition>();
    const prefixes = new Map<string, CommandDefinition>();
    for (const definition of this.#commands.list()) {
      if (!keyboardCommandAllowed(definition, context)) continue;
      let exactMatch = false;
      let prefixMatch = false;
      for (const binding of definition.keyboardRoutes ?? []) {
        const route = bindingSequence(binding);
        const signature = keySignature(route);
        if (!signature.ok) return signature;
        for (const requested of signatures) {
          if (signature.value === requested) {
            exactMatch = true;
            continue;
          }
          if (allowPrefixes && signature.value.startsWith(`${requested}>`)) {
            prefixMatch = true;
          }
        }
      }
      // Collect route matches before invoking any context predicate. A
      // command may expose both an exact and a longer route; exact precedence
      // is resolved below, while the same command's predicate is evaluated at
      // most once.
      if (exactMatch) exact.set(definition.id, definition);
      if (prefixMatch) prefixes.set(definition.id, definition);
    }

    const exactIds = new Set<string>(exact.keys());
    const exactResult = this.evaluatePredicates(
      [...exact.values()].toSorted(compareCommandPriority),
      context,
    );
    if (!exactResult.ok) return exactResult;
    if (exactResult.value.length > 0 || !allowPrefixes) return exactResult;

    const prefixDefinitions = [...prefixes.values()].filter(
      (definition) => !exactIds.has(definition.id),
    );
    return this.evaluatePredicates(prefixDefinitions.toSorted(compareCommandPriority), context);
  }

  private evaluatePredicates(
    definitions: Iterable<CommandDefinition>,
    context: CommandContext,
  ): InteractionResult<readonly string[]> {
    const ids: string[] = [];
    for (const definition of definitions) {
      if (definition.contextPredicate === undefined) {
        ids.push(definition.id);
        break;
      }
      try {
        if (definition.contextPredicate(context)) {
          // Dispatch selects one command by source precedence and stable ID.
          // Do not evaluate lower-precedence predicates after a match: a
          // broken command that cannot win this route must not poison it.
          ids.push(definition.id);
          break;
        }
      } catch (cause: unknown) {
        return failure(
          errorRecord(
            "interaction-command-invalid",
            "interaction.command.context",
            ["a non-throwing context predicate"],
            [describeUnknown(cause)],
            "repair the command context predicate before dispatch",
          ),
        );
      }
    }
    ids.sort((left, right) => left.localeCompare(right));
    return success(Object.freeze(ids));
  }

  private synchronizeCompositeRoutes(): InteractionResult<boolean> {
    if (this.#composite === null) return success(true);
    const revision = this.#commands.revision;
    if (revision === this.#compositeRevision) return success(true);
    const contracts: CompositeKeyContract[] = [];
    for (const definition of this.#commands.list()) {
      let routeIndex = 0;
      for (const route of definition.keyboardRoutes ?? []) {
        const sequence = route.sequence ?? route.keys ?? [];
        if (sequence.length === 0) continue;
        contracts.push({
          id: `${definition.id}:sequence:${routeIndex}`,
          commandId: definition.id,
          sequence,
        });
        routeIndex += 1;
      }
    }
    const replaced = this.#composite.replace(contracts);
    if (!replaced.ok) return replaced;
    this.#compositeRevision = revision;
    return success(true);
  }

  get compositeDiagnostics(): CompositeKeyDiagnostics | null {
    return this.#composite?.diagnostics() ?? null;
  }

  /** Return the immutable leader-key contract snapshot for help and diagnostics UIs. */
  get compositeInspection(): CompositeKeyInspection | null {
    return this.#composite?.inspect() ?? null;
  }

  private prefixRoutingEnabled(sequenceLength: number): boolean {
    if (this.#composite === null) return false;
    return sequenceLength === 1;
  }

  private focusedTargetAvailable(nodeId: NodeId | null): boolean {
    if (nodeId === null) return true;
    const target = this.#dispatcher.getTarget(nodeId);
    return target !== undefined && target.visible && target.focusable && !target.disabled;
  }
}

export interface CompositeKeyContract {
  readonly id: string;
  readonly sequence: readonly KeyStroke[];
  readonly commandId: string;
}

export type CompositeKeyResolution =
  | Readonly<{ readonly status: "none" }>
  | Readonly<{ readonly status: "prefix"; readonly contractId: string }>
  | Readonly<{ readonly status: "match"; readonly contractId: string; readonly commandId: string }>;

export class CompositeKeyRouter {
  #contracts = new Map<
    string,
    Readonly<{ readonly contract: CompositeKeyContract; readonly signature: string }>
  >();
  readonly #maxContracts: number;
  readonly #timeoutMs: number;
  readonly #now: CompositeKeyClock;
  readonly #allowOverlapping: boolean;
  #pending: readonly KeyStroke[] = Object.freeze([]);
  #pendingSince: number | null = null;
  #pendingDeadline: number | null = null;
  #lastNow = 0;

  constructor(options: CompositeKeyRouterOptions = {}) {
    this.#maxContracts = Math.min(
      MAX_COMPOSITE_KEYS,
      Math.max(1, Math.floor(options.maxContracts ?? MAX_COMPOSITE_KEYS)),
    );
    const timeoutMs = options.timeoutMs ?? DEFAULT_COMPOSITE_TIMEOUT_MS;
    this.#timeoutMs = Number.isFinite(timeoutMs)
      ? Math.min(MAX_COMPOSITE_TIMEOUT_MS, Math.max(0, timeoutMs))
      : DEFAULT_COMPOSITE_TIMEOUT_MS;
    this.#now = options.now ?? (() => performance.now());
    this.#allowOverlapping = options.allowOverlapping === true;
  }

  register(contract: CompositeKeyContract): InteractionResult<boolean> {
    if (!validIdentifier(contract.id) || !validIdentifier(contract.commandId)) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.composite.register",
          ["valid composite and command identifiers"],
          [contract.id, contract.commandId],
          "use bounded stable identifiers",
        ),
      );
    }
    if (this.#contracts.has(contract.id) || this.#contracts.size >= this.#maxContracts) {
      return failure(
        errorRecord(
          this.#contracts.has(contract.id)
            ? "interaction-command-invalid"
            : "interaction-limit-exceeded",
          "interaction.composite.register",
          [
            this.#contracts.has(contract.id)
              ? "an unused contract ID"
              : `at most ${this.#maxContracts} contracts`,
          ],
          [contract.id],
          "remove an existing contract or use a bounded registry",
        ),
      );
    }
    const signature = keySignature(contract.sequence);
    if (!signature.ok) return signature;
    const sequence: KeyStroke[] = [];
    for (const stroke of contract.sequence) {
      const normalized = normalizeKeyStroke(stroke);
      if (!normalized.ok) return normalized;
      sequence.push(cloneKeyStroke(normalized.value));
    }
    for (const existing of this.#contracts.values()) {
      const sameSequence = existing.signature === signature.value;
      const hasPrefixConflict =
        existing.signature.startsWith(`${signature.value}>`) ||
        signature.value.startsWith(`${existing.signature}>`);
      if (!this.#allowOverlapping && (sameSequence || hasPrefixConflict)) {
        return failure(
          errorRecord(
            "interaction-command-conflict",
            "interaction.composite.register",
            ["non-overlapping composite key sequences"],
            [signature.value, existing.signature],
            "choose a distinct sequence or remove the existing contract",
          ),
        );
      }
    }
    this.#contracts.set(
      contract.id,
      Object.freeze({
        contract: Object.freeze({ ...contract, sequence: Object.freeze(sequence) }),
        signature: signature.value,
      }),
    );
    return success(true);
  }

  /**
   * Atomically replace the bounded contract set used by a live host.
   *
   * A rendered scene can change its command routes between frames. Building a
   * candidate router first keeps the previous keymap usable when a new scene
   * contains an invalid or conflicting sequence.
   */
  replace(contracts: readonly CompositeKeyContract[]): InteractionResult<boolean> {
    const candidate = new CompositeKeyRouter({
      maxContracts: this.#maxContracts,
      timeoutMs: this.#timeoutMs,
      now: this.#now,
      allowOverlapping: this.#allowOverlapping,
    });
    for (const contract of contracts) {
      const registered = candidate.register(contract);
      if (!registered.ok) return registered;
    }
    this.#contracts = candidate.#contracts;
    this.clearPending();
    return success(true);
  }

  resolve(
    sequence: readonly KeyStroke[],
    eligibleCommandIds?: ReadonlySet<string>,
  ): CompositeKeyResolution {
    const signature = keySignature(sequence);
    if (!signature.ok) return Object.freeze({ status: "none" });
    const eligible = (entry: Readonly<{ readonly contract: CompositeKeyContract }>): boolean =>
      eligibleCommandIds === undefined || eligibleCommandIds.has(entry.contract.commandId);
    const prefixSignature = `${signature.value}>`;
    let exact:
      | Readonly<{ readonly contract: CompositeKeyContract; readonly signature: string }>
      | undefined;
    let prefix:
      | Readonly<{ readonly contract: CompositeKeyContract; readonly signature: string }>
      | undefined;
    for (const entry of this.#contracts.values()) {
      if (!eligible(entry)) continue;
      if (entry.signature === signature.value) {
        if (exact === undefined || compareStableText(entry.contract.id, exact.contract.id) < 0) {
          exact = entry;
        }
        continue;
      }
      if (
        entry.signature.startsWith(prefixSignature) &&
        (prefix === undefined || compareStableText(entry.contract.id, prefix.contract.id) < 0)
      ) {
        prefix = entry;
      }
    }
    if (exact !== undefined) {
      return Object.freeze({
        status: "match",
        contractId: exact.contract.id,
        commandId: exact.contract.commandId,
      });
    }
    return prefix === undefined
      ? Object.freeze({ status: "none" })
      : Object.freeze({ status: "prefix", contractId: prefix.contract.id });
  }

  /**
   * Consume one normalized key stroke while retaining only a bounded prefix.
   * A mismatch clears the old prefix and retries the stroke as a new sequence.
   */
  advance(stroke: KeyStroke, eligibleCommandIds?: ReadonlySet<string>): CompositeKeyProgress {
    const checked = normalizeKeyStroke(stroke);
    if (!checked.ok) {
      this.clearPending();
      return Object.freeze({
        resolution: Object.freeze({ status: "none" }),
        sequence: Object.freeze([]),
      });
    }
    const now = this.readNow();
    this.expirePending(now);
    if (checked.value.key === "escape" && (checked.value.modifiers?.length ?? 0) === 0) {
      this.clearPending();
      return Object.freeze({
        resolution: Object.freeze({ status: "none" }),
        sequence: Object.freeze([checked.value]),
      });
    }
    const candidate = Object.freeze([...this.#pending, checked.value]);
    const resolution = this.resolve(candidate, eligibleCommandIds);
    if (resolution.status === "prefix") {
      this.setPending(candidate, now);
      return Object.freeze({ resolution, sequence: candidate });
    }
    if (resolution.status === "match") {
      this.clearPending();
      return Object.freeze({ resolution, sequence: candidate });
    }
    const single = Object.freeze([checked.value]);
    const retry = this.resolve(single, eligibleCommandIds);
    if (retry.status === "prefix") {
      this.setPending(single, now);
    } else this.clearPending();
    return Object.freeze({ resolution: retry, sequence: single });
  }

  get pending(): readonly KeyStroke[] {
    this.expirePending(this.readNow());
    return Object.freeze([...this.#pending]);
  }

  diagnostics(): CompositeKeyDiagnostics {
    this.expirePending(this.readNow());
    return Object.freeze({
      contractCount: this.#contracts.size,
      pending: Object.freeze([...this.#pending]),
      pendingSince: this.#pendingSince,
      pendingDeadline: this.#pendingDeadline,
      timeoutMs: this.#timeoutMs,
      allowOverlapping: this.#allowOverlapping,
      conflicts: this.conflicts(),
    });
  }

  /**
   * Return one immutable snapshot for keymap UIs and diagnostics consumers.
   *
   * Contracts are copied in stable ID order and retain normalized strokes, so
   * callers never observe mutable router state or caller-owned key arrays.
   */
  inspect(): CompositeKeyInspection {
    const diagnostics = this.diagnostics();
    const contracts = this.contracts().map((contract) => {
      const signature = keySignature(contract.sequence);
      if (!signature.ok) return null;
      return Object.freeze({
        ...contract,
        signature: signature.value,
        display: displayKeySequence(contract.sequence),
      });
    });
    return Object.freeze({
      ...diagnostics,
      contracts: Object.freeze(
        contracts.filter(
          (contract): contract is CompositeKeyContractInspection => contract !== null,
        ),
      ),
      pendingDisplay:
        diagnostics.pending.length === 0 ? null : displayKeySequence(diagnostics.pending),
    });
  }

  /** Return the current contracts for keymap inspection and legend generation. */
  contracts(): readonly CompositeKeyContract[] {
    const contracts = [...this.#contracts.values()]
      .toSorted((left, right) => compareStableText(left.contract.id, right.contract.id))
      .map((entry) =>
        Object.freeze({
          ...entry.contract,
          sequence: Object.freeze(entry.contract.sequence.map(cloneKeyStroke)),
        }),
      );
    return Object.freeze(contracts);
  }

  /**
   * Report exact and leader-prefix overlaps even when the router is configured
   * to permit them. Hosts can surface these diagnostics without changing the
   * deterministic exact-match-first dispatch policy.
   */
  conflicts(): readonly CompositeKeyConflictDiagnostic[] {
    const entries = [...this.#contracts.values()].toSorted((left, right) =>
      compareStableText(left.contract.id, right.contract.id),
    );
    const conflicts: CompositeKeyConflictDiagnostic[] = [];
    for (let leftIndex = 0; leftIndex < entries.length; leftIndex += 1) {
      const left = entries[leftIndex];
      if (left === undefined) continue;
      for (let rightIndex = leftIndex + 1; rightIndex < entries.length; rightIndex += 1) {
        const right = entries[rightIndex];
        if (right === undefined) continue;
        if (left.signature === right.signature) {
          conflicts.push(
            Object.freeze({
              kind: "exact",
              signature: left.signature,
              conflictingSignature: right.signature,
              contractId: left.contract.id,
              conflictingContractId: right.contract.id,
              commandId: left.contract.commandId,
              conflictingCommandId: right.contract.commandId,
            }),
          );
          continue;
        }
        const shorter = compositeShorterPrefix(left.signature, right.signature);
        if (shorter === null) continue;
        const shortEntry = shorter === left.signature ? left : right;
        const longEntry = shorter === left.signature ? right : left;
        conflicts.push(
          Object.freeze({
            kind: "prefix",
            signature: shortEntry.signature,
            conflictingSignature: longEntry.signature,
            contractId: shortEntry.contract.id,
            conflictingContractId: longEntry.contract.id,
            commandId: shortEntry.contract.commandId,
            conflictingCommandId: longEntry.contract.commandId,
          }),
        );
      }
    }
    conflicts.sort(
      (left, right) =>
        compareStableText(left.signature, right.signature) ||
        conflictKindRank(left.kind) - conflictKindRank(right.kind) ||
        compareStableText(left.conflictingSignature, right.conflictingSignature) ||
        compareStableText(left.contractId, right.contractId) ||
        compareStableText(left.conflictingContractId, right.conflictingContractId),
    );
    return Object.freeze(conflicts);
  }

  clearPending(): void {
    this.#pending = Object.freeze([]);
    this.#pendingSince = null;
    this.#pendingDeadline = null;
  }

  clear(): void {
    this.#contracts.clear();
    this.clearPending();
  }

  private readNow(): number {
    const value = this.#now();
    if (!Number.isFinite(value)) return this.#lastNow;
    const normalized = Math.max(0, value);
    if (normalized > this.#lastNow) this.#lastNow = normalized;
    return this.#lastNow;
  }

  private expirePending(now: number): void {
    if (this.#pendingDeadline !== null && now >= this.#pendingDeadline) {
      this.clearPending();
    }
  }

  private setPending(sequence: readonly KeyStroke[], now: number): void {
    this.#pending = sequence;
    this.#pendingSince = now;
    const deadline = now + this.#timeoutMs;
    this.#pendingDeadline = Number.isFinite(deadline) ? deadline : Number.MAX_VALUE;
  }
}

function compositeShorterPrefix(left: string, right: string): string | null {
  if (right.startsWith(`${left}>`)) return left;
  if (left.startsWith(`${right}>`)) return right;
  return null;
}

function cloneKeyStroke(stroke: KeyStroke): KeyStroke {
  return Object.freeze({
    key: stroke.key,
    modifiers: Object.freeze([...(stroke.modifiers ?? [])]),
  });
}

function conflictKindRank(kind: CompositeKeyConflictDiagnostic["kind"]): number {
  return kind === "exact" ? 0 : 1;
}

function compareStableText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareCommandPriority(left: CommandDefinition, right: CommandDefinition): number {
  const rank = sourceRank(right.source) - sourceRank(left.source);
  return rank === 0 ? compareStableText(left.id, right.id) : rank;
}
