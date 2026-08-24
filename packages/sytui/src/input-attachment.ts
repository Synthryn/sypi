import { inputControllerMetadataFor, type UIElement } from "@sytui/jsx";
import type { AppSource } from "./public-types.ts";
import {
  dispatchInputController,
  normalizeInputBindings,
  type SytuiInputBinding,
  type SytuiTextInputController,
} from "./input-binding.ts";
import { cancelInputCompositions } from "./input-binding-composition.ts";

const ATTACHMENT_NODE_ID_START = 9_223_372_036_854_775_808n;
const MAX_SCENE_NODE_ID = 18_446_744_073_709_551_615n;
const MAX_ATTACHMENT_FAILURES = 16;
const ATTACHMENT_CLEANUP_FAILURE_MESSAGE = "SyTUI input attachment cleanup failed";
const ATTACHMENT_NOTIFICATION_FAILURE_MESSAGE = "SyTUI input attachment notification failed";

/** Controller contract required by the facade-owned attachment lifecycle. */
export interface SytuiInputAttachmentController extends SytuiTextInputController {
  subscribe(listener: () => void): () => void;
}

/** Options for a controller attachment created by the high-level facade. */
export interface SytuiInputAttachmentOptions {
  /** Set when the attached surface accepts newline insertion. */
  readonly multiline?: boolean;
}

/**
 * An app-local reference that gives one public input controller a stable
 * rendered identity without asking the caller to author a numeric scene ID.
 */
export interface SytuiInputAttachment {
  readonly controller: SytuiInputAttachmentController;
  readonly multiline?: boolean;
  attach(element: UIElement): UIElement;
}

interface AttachmentRecord {
  readonly attachment: SytuiInputAttachment;
  readonly controller: SytuiInputAttachmentController;
  readonly nodeId: bigint;
  readonly multiline: boolean | undefined;
}

interface DiscoveredAttachment {
  readonly record: AttachmentRecord;
  readonly element: UIElement;
}

interface SourceSubscription {
  readonly unsubscribe: () => void;
  active: boolean;
}

const attachmentByElement = new WeakMap<UIElement, AttachmentRecord>();
const recordByAttachment = new WeakMap<SytuiInputAttachment, AttachmentRecord>();
let nextAttachmentNodeId = ATTACHMENT_NODE_ID_START;

/** Create a facade-owned reference for one controlled Input, Editor, or composite input. */
export function createInputAttachment(
  controller: SytuiInputAttachmentController,
  options: SytuiInputAttachmentOptions = {},
): SytuiInputAttachment {
  const nodeId = allocateAttachmentNodeId();
  let attachment: SytuiInputAttachment;
  const record: AttachmentRecord = {
    get attachment(): SytuiInputAttachment {
      return attachment;
    },
    controller,
    nodeId,
    multiline: options.multiline,
  };
  attachment = Object.freeze({
    controller,
    ...(options.multiline === undefined ? {} : { multiline: options.multiline }),
    attach: (element: UIElement): UIElement => attachElement(element, record),
  });
  recordByAttachment.set(attachment, record);
  return attachment;
}

/** Familiar ref spelling for callers that prefer React-style terminology. */
export const createInputRef = createInputAttachment;

/**
 * Attach a facade-owned input reference without manually editing scene IDs.
 *
 * The element-first form is the canonical spelling. The ref-first overload is
 * accepted as well because it reads naturally at call sites that keep the ref
 * next to the controlled component. Both forms share the same guarded path.
 */
export function attachInput(element: UIElement, attachment: SytuiInputAttachment): UIElement;
export function attachInput(attachment: SytuiInputAttachment, element: UIElement): UIElement;
export function attachInput(
  first: UIElement | SytuiInputAttachment,
  second: UIElement | SytuiInputAttachment,
): UIElement {
  const firstRecord = inputAttachmentRecord(first);
  const secondRecord = inputAttachmentRecord(second);
  if (firstRecord !== undefined && secondRecord !== undefined) {
    throw new TypeError("attachInput expects one input element and one input attachment");
  }
  const record = firstRecord ?? secondRecord;
  if (record === undefined) {
    throw new TypeError("input attachment must be created by createInputAttachment");
  }
  const element = firstRecord === undefined ? first : second;
  if (!isUIElement(element) || findInputTarget(element) === undefined) {
    throw new TypeError(
      "input attachments can only be attached to an Input, Editor, or one-input composite",
    );
  }
  return attachElement(element, record);
}

function inputAttachmentRecord(
  value: UIElement | SytuiInputAttachment,
): AttachmentRecord | undefined {
  return isInputAttachment(value) ? recordByAttachment.get(value) : undefined;
}

function isInputAttachment(value: UIElement | SytuiInputAttachment): value is SytuiInputAttachment {
  return (
    typeof value === "object" &&
    value !== null &&
    "controller" in value &&
    "attach" in value &&
    typeof value.attach === "function"
  );
}

function isUIElement(value: UIElement | SytuiInputAttachment): value is UIElement {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    "props" in value &&
    "children" in value
  );
}

function attachElement(element: UIElement, record: AttachmentRecord): UIElement {
  const target = findInputTarget(element);
  if (target === undefined) {
    throw new TypeError(
      "input attachments can only be attached to an Input, Editor, or one-input composite",
    );
  }
  if (target.element.props.id !== undefined) {
    throw new TypeError("input attachments own the scene ID; remove id from the input element");
  }
  const attachedTarget = Object.freeze({
    ...target.element,
    props: Object.freeze({ ...target.element.props, id: record.nodeId }),
  });
  const attached = replaceInputTarget(element, target.path, attachedTarget);
  attachmentByElement.set(attached, record);
  return attached;
}

interface InputTarget {
  readonly element: UIElement;
  readonly path: readonly number[];
}

/**
 * Composite controls such as SecretInput own a wrapper around their native
 * input. Attach only when that wrapper contains exactly one input, so a ref
 * can never silently bind the wrong field in a multi-input surface.
 */
function findInputTarget(root: UIElement): InputTarget | undefined {
  const matches: InputTarget[] = [];
  const visited = new Set<UIElement>();
  visitInputTargets(root, [], matches, visited, 0);
  return matches.length === 1 ? matches[0] : undefined;
}

function visitInputTargets(
  element: UIElement,
  path: readonly number[],
  matches: InputTarget[],
  visited: Set<UIElement>,
  depth: number,
): void {
  if (depth > 256 || visited.has(element) || matches.length > 1) return;
  visited.add(element);
  if (element.kind === "input") {
    matches.push({ element, path });
    return;
  }
  for (const [index, child] of element.children.entries()) {
    visitInputTargets(child, [...path, index], matches, visited, depth + 1);
    if (matches.length > 1) return;
  }
}

function replaceInputTarget(
  element: UIElement,
  path: readonly number[],
  target: UIElement,
  depth = 0,
): UIElement {
  if (depth > 256) {
    throw new RangeError("input attachment nesting exceeds the supported depth");
  }
  if (path.length === 0) return target;
  const [childIndex, ...remaining] = path;
  const child = element.children[childIndex];
  if (child === undefined) {
    throw new TypeError("input attachment target disappeared while attaching");
  }
  const children = [...element.children];
  children[childIndex] = replaceInputTarget(child, remaining, target, depth + 1);
  return Object.freeze({
    ...element,
    children: Object.freeze(children),
  });
}

function allocateAttachmentNodeId(): bigint {
  if (nextAttachmentNodeId > MAX_SCENE_NODE_ID) {
    throw new RangeError("the facade input attachment ID budget is exhausted");
  }
  const allocated = nextAttachmentNodeId;
  nextAttachmentNodeId += 1n;
  return allocated;
}

/** Find all facade-owned input references retained by one rendered element tree. */
export function collectInputAttachments(root: UIElement): readonly SytuiInputBinding[] {
  const bindings: SytuiInputBinding[] = [];
  const visited = new Set<UIElement>();
  const attachments = new Set<SytuiInputAttachment>();
  visit(root, bindings, visited, attachments, 0);
  return Object.freeze(bindings);
}

function visit(
  element: UIElement,
  bindings: SytuiInputBinding[],
  visited: Set<UIElement>,
  attachments: Set<SytuiInputAttachment>,
  depth: number,
): void {
  if (depth > 256 || visited.has(element)) return;
  visited.add(element);
  const record = attachmentByElement.get(element);
  if (record !== undefined) {
    if (attachments.has(record.attachment)) {
      throw duplicateAttachmentError();
    }
    attachments.add(record.attachment);
    bindings.push(bindingForRecord(record, element));
  }
  for (const child of element.children) {
    visit(child, bindings, visited, attachments, depth + 1);
  }
}

/**
 * Tracks discovered attachments and subscribes them to facade invalidation.
 * Explicit numeric bindings remain in the same registry for advanced users.
 */
export interface SytuiInputAttachmentManager {
  readonly bindings: () => readonly SytuiInputBinding[];
  /** Materialize automatically retained inputs before scene projection. */
  readonly discover: (root: UIElement) => UIElement;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: () => void;
}

export function createInputAttachmentManager(
  explicitBindings: readonly SytuiInputBinding[],
): SytuiInputAttachmentManager {
  let currentBindings = explicitBindings;
  let currentAttachments = new Map<SytuiInputAttachment, DiscoveredAttachment>();
  const controllerUnsubscribers = new Map<SytuiInputAttachment, () => void>();
  const automaticAttachments = new WeakMap<object, SytuiInputAttachment>();
  const listeners = new Set<() => void>();
  let disposed = false;

  const manager: SytuiInputAttachmentManager = {
    bindings: (): readonly SytuiInputBinding[] => currentBindings,
    discover: (root): UIElement => {
      if (disposed) return root;
      const materialized = materializeRoot(root, explicitBindings, automaticAttachments);
      const nextRecords = recordsForRoot(materialized);
      const nextBindings = normalizeInputBindings(
        undefined,
        Object.freeze([
          ...explicitBindings,
          ...[...nextRecords.values()].map(({ record, element }) =>
            bindingForRecord(record, element),
          ),
        ]),
      );
      const addedSubscriptions = new Map<SytuiInputAttachment, () => void>();
      try {
        for (const [attachment, { record }] of nextRecords) {
          if (currentAttachments.has(attachment)) continue;
          const unsubscribe = record.controller.subscribe(() => notify());
          addedSubscriptions.set(attachment, unsubscribe);
        }
      } catch (cause: unknown) {
        const rollbackFailure = runCleanup(
          [...addedSubscriptions.values()],
          ATTACHMENT_CLEANUP_FAILURE_MESSAGE,
        );
        if (rollbackFailure === undefined) throw cause;
        throw combineFailure(cause, rollbackFailure, ATTACHMENT_CLEANUP_FAILURE_MESSAGE);
      }
      const removedSubscriptions: (() => void)[] = [];
      for (const [attachment, unsubscribe] of controllerUnsubscribers) {
        if (nextRecords.has(attachment)) continue;
        controllerUnsubscribers.delete(attachment);
        removedSubscriptions.push(unsubscribe);
      }
      const cleanupFailure = runCleanup(removedSubscriptions, ATTACHMENT_CLEANUP_FAILURE_MESSAGE);
      for (const [attachment, unsubscribe] of addedSubscriptions) {
        controllerUnsubscribers.set(attachment, unsubscribe);
      }
      currentAttachments = nextRecords;
      currentBindings = nextBindings;
      if (cleanupFailure !== undefined) throw cleanupFailure;
      return materialized;
    },
    subscribe: (listener): (() => void) => {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      const bindingsBeforeDispose = currentBindings;
      const subscriptions = [...controllerUnsubscribers.values()];
      controllerUnsubscribers.clear();
      currentAttachments = new Map<SytuiInputAttachment, DiscoveredAttachment>();
      currentBindings = explicitBindings;
      listeners.clear();
      const cleanupFailure = runCleanup(
        [
          () =>
            cancelInputCompositions(bindingsBeforeDispose, (binding) =>
              dispatchInputController(binding.controller, {
                kind: "command",
                commandId: "input.blur",
              }),
            ),
          ...subscriptions,
        ],
        ATTACHMENT_CLEANUP_FAILURE_MESSAGE,
      );
      if (cleanupFailure !== undefined) throw cleanupFailure;
    },
  };

  function notify(): void {
    if (disposed) return;
    notifyListeners(listeners, ATTACHMENT_NOTIFICATION_FAILURE_MESSAGE);
  }

  return Object.freeze(manager);
}

function materializeRoot(
  root: UIElement,
  explicitBindings: readonly SytuiInputBinding[],
  automaticAttachments: WeakMap<object, SytuiInputAttachment>,
): UIElement {
  const explicitControllers = new Set<object>(
    explicitBindings.map((binding) => binding.controller),
  );
  const visited = new Set<UIElement>();
  return materializeElement(root, explicitControllers, automaticAttachments, visited, 0);
}

function materializeElement(
  element: UIElement,
  explicitControllers: ReadonlySet<object>,
  automaticAttachments: WeakMap<object, SytuiInputAttachment>,
  visited: Set<UIElement>,
  depth: number,
): UIElement {
  if (depth > 256 || visited.has(element)) return element;
  visited.add(element);
  let current = element;
  if (element.kind === "input" && attachmentByElement.get(element) === undefined) {
    const metadata = inputControllerMetadataFor(element);
    if (metadata !== undefined && !explicitControllers.has(metadata.controller)) {
      const attachment = automaticAttachmentFor(metadata, automaticAttachments);
      current = attachment.attach(element);
    }
  }
  if (element.children.length === 0) return current;
  let changed = false;
  const children = element.children.map((child) => {
    const next = materializeElement(
      child,
      explicitControllers,
      automaticAttachments,
      visited,
      depth + 1,
    );
    changed ||= next !== child;
    return next;
  });
  if (!changed) return current;
  return Object.freeze({ ...current, children: Object.freeze(children) });
}

function automaticAttachmentFor(
  metadata: { readonly controller: object; readonly multiline?: boolean },
  automaticAttachments: WeakMap<object, SytuiInputAttachment>,
): SytuiInputAttachment {
  const existing = automaticAttachments.get(metadata.controller);
  if (existing !== undefined) return existing;
  const controller = asInputAttachmentController(metadata.controller);
  const attachment = createInputAttachment(
    controller,
    metadata.multiline === undefined ? {} : { multiline: metadata.multiline },
  );
  automaticAttachments.set(metadata.controller, attachment);
  return attachment;
}

function asInputAttachmentController(value: object): SytuiInputAttachmentController {
  if (!isInputAttachmentController(value)) {
    throw new TypeError("retained input controller must expose snapshot, dispatch, and subscribe");
  }
  return value;
}

function isInputAttachmentController(value: object): value is SytuiInputAttachmentController {
  try {
    return (
      typeof Reflect.get(value, "dispatch") === "function" &&
      typeof Reflect.get(value, "subscribe") === "function" &&
      typeof Reflect.get(value, "snapshot") === "object" &&
      Reflect.get(value, "snapshot") !== null
    );
  } catch {
    return false;
  }
}

function recordsForRoot(root: UIElement): Map<SytuiInputAttachment, DiscoveredAttachment> {
  const records = new Map<SytuiInputAttachment, DiscoveredAttachment>();
  const visited = new Set<UIElement>();
  collectRecords(root, records, visited, 0);
  return records;
}

function collectRecords(
  element: UIElement,
  records: Map<SytuiInputAttachment, DiscoveredAttachment>,
  visited: Set<UIElement>,
  depth: number,
): void {
  if (depth > 256 || visited.has(element)) return;
  visited.add(element);
  const record = attachmentByElement.get(element);
  if (record !== undefined) {
    if (records.has(record.attachment)) {
      throw duplicateAttachmentError();
    }
    records.set(record.attachment, { record, element });
  }
  for (const child of element.children) collectRecords(child, records, visited, depth + 1);
}

function duplicateAttachmentError(): TypeError {
  return new TypeError("an input attachment can only be used once in one rendered tree");
}

function bindingForRecord(record: AttachmentRecord, element: UIElement): SytuiInputBinding {
  const target = findInputTarget(element)?.element;
  const multiline = record.multiline ?? (target?.props.multiline === true ? true : undefined);
  return {
    nodeId: record.nodeId,
    controller: record.controller,
    ...(multiline === undefined ? {} : { multiline }),
  };
}

/** Wrap a source so discovered controllers invalidate it without manual subscriptions. */
export function createInputAwareSource<State>(
  source: AppSource<State>,
  manager: SytuiInputAttachmentManager,
): AppSource<State> {
  let disposed = false;
  const listeners = new Set<() => void>();
  const subscriptions = new Set<SourceSubscription>();
  const unsubscribeManager = manager.subscribe(() => {
    notifyListeners(listeners, ATTACHMENT_NOTIFICATION_FAILURE_MESSAGE);
  });
  return Object.freeze({
    getSnapshot: (): State => source.getSnapshot(),
    render: (state: State, context?: Parameters<AppSource<State>["render"]>[1]): UIElement =>
      source.render(state, context),
    subscribe: (listener: () => void): (() => void) => {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let unsubscribeSource: (() => void) | undefined;
      try {
        unsubscribeSource = source.subscribe(listener);
      } catch (cause: unknown) {
        listeners.delete(listener);
        throw cause;
      }
      const subscription: SourceSubscription = {
        unsubscribe: unsubscribeSource,
        active: true,
      };
      subscriptions.add(subscription);
      return (): void => {
        if (!subscription.active) return;
        subscription.active = false;
        subscriptions.delete(subscription);
        listeners.delete(listener);
        const cleanupFailure = runCleanup(
          [subscription.unsubscribe],
          ATTACHMENT_CLEANUP_FAILURE_MESSAGE,
        );
        if (cleanupFailure !== undefined) throw cleanupFailure;
      };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      const sourceSubscriptions = [...subscriptions];
      for (const subscription of sourceSubscriptions) subscription.active = false;
      subscriptions.clear();
      listeners.clear();
      const failures: unknown[] = [];
      runCleanup(
        sourceSubscriptions.map(({ unsubscribe }) => unsubscribe),
        ATTACHMENT_CLEANUP_FAILURE_MESSAGE,
        failures,
      );
      runCleanup([unsubscribeManager], ATTACHMENT_CLEANUP_FAILURE_MESSAGE, failures);
      runCleanup([() => manager.dispose()], ATTACHMENT_CLEANUP_FAILURE_MESSAGE, failures);
      runCleanup([() => source.dispose()], ATTACHMENT_CLEANUP_FAILURE_MESSAGE, failures);
      if (failures.length > 0) {
        throw new AggregateError(
          failures.slice(0, MAX_ATTACHMENT_FAILURES),
          ATTACHMENT_CLEANUP_FAILURE_MESSAGE,
        );
      }
    },
  });
}

function notifyListeners(listeners: ReadonlySet<() => void>, message: string): void {
  const failures: unknown[] = [];
  for (const listener of new Set<() => void>(listeners)) {
    try {
      listener();
    } catch (cause: unknown) {
      if (failures.length < MAX_ATTACHMENT_FAILURES) failures.push(cause);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, message);
}

function runCleanup(
  cleanups: readonly (() => void)[],
  message: string,
  failures: unknown[] = [],
): AggregateError | undefined {
  for (const cleanup of cleanups) {
    try {
      cleanup();
    } catch (cause: unknown) {
      if (failures.length < MAX_ATTACHMENT_FAILURES) failures.push(cause);
    }
  }
  return failures.length === 0 ? undefined : new AggregateError(failures, message);
}

function combineFailure(
  primary: unknown,
  cleanup: AggregateError,
  message: string,
): AggregateError {
  const cleanupFailures: unknown[] = [];
  for (const failure of cleanup.errors) cleanupFailures.push(failure);
  return new AggregateError(
    [primary, ...cleanupFailures].slice(0, MAX_ATTACHMENT_FAILURES),
    message,
  );
}
