import type { AppSource, UIElement } from "./public-types.ts";
import {
  normalizeInputBindings,
  type SytuiInputBinding,
  type SytuiTextInputController,
} from "./input-binding.ts";

const ATTACHMENT_NODE_ID_START = 9_223_372_036_854_775_808n;
const MAX_SCENE_NODE_ID = 18_446_744_073_709_551_615n;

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

const attachmentByElement = new WeakMap<UIElement, AttachmentRecord>();
const recordByAttachment = new WeakMap<SytuiInputAttachment, AttachmentRecord>();
let nextAttachmentNodeId = ATTACHMENT_NODE_ID_START;

/** Create a facade-owned reference for one controlled Input or Editor. */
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
  if (!isInputElement(element)) {
    throw new TypeError("input attachments can only be attached to Input or Editor elements");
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

function isInputElement(value: UIElement | SytuiInputAttachment): value is UIElement {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "input" &&
    "props" in value &&
    "children" in value
  );
}

function attachElement(element: UIElement, record: AttachmentRecord): UIElement {
  if (element.kind !== "input") {
    throw new TypeError("input attachments can only be attached to Input or Editor elements");
  }
  if (element.props.id !== undefined) {
    throw new TypeError("input attachments own the scene ID; remove id from the input element");
  }
  const attached = Object.freeze({
    ...element,
    props: Object.freeze({ ...element.props, id: record.nodeId }),
  });
  attachmentByElement.set(attached, record);
  return attached;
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
  readonly discover: (root: UIElement) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: () => void;
}

export function createInputAttachmentManager(
  explicitBindings: readonly SytuiInputBinding[],
): SytuiInputAttachmentManager {
  let currentBindings = explicitBindings;
  let currentAttachments = new Map<SytuiInputAttachment, DiscoveredAttachment>();
  const controllerUnsubscribers = new Map<SytuiInputAttachment, () => void>();
  const listeners = new Set<() => void>();
  let disposed = false;

  const manager: SytuiInputAttachmentManager = {
    bindings: (): readonly SytuiInputBinding[] => currentBindings,
    discover: (root): void => {
      if (disposed) return;
      const nextRecords = recordsForRoot(root);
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
        for (const unsubscribe of addedSubscriptions.values()) unsubscribe();
        throw cause;
      }
      for (const [attachment, unsubscribe] of controllerUnsubscribers) {
        if (nextRecords.has(attachment)) continue;
        unsubscribe();
        controllerUnsubscribers.delete(attachment);
      }
      for (const [attachment, unsubscribe] of addedSubscriptions) {
        controllerUnsubscribers.set(attachment, unsubscribe);
      }
      currentAttachments = nextRecords;
      currentBindings = nextBindings;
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
      for (const unsubscribe of controllerUnsubscribers.values()) unsubscribe();
      controllerUnsubscribers.clear();
      currentAttachments = new Map<SytuiInputAttachment, DiscoveredAttachment>();
      currentBindings = explicitBindings;
      listeners.clear();
    },
  };

  function notify(): void {
    if (disposed) return;
    for (const listener of new Set<() => void>(listeners)) listener();
  }

  return Object.freeze(manager);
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
  const multiline = record.multiline ?? (element.props.multiline === true ? true : undefined);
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
  const unsubscribeManager = manager.subscribe(() => {
    for (const listener of new Set<() => void>(listeners)) listener();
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
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
        unsubscribeSource?.();
      };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      unsubscribeManager();
      manager.dispose();
      listeners.clear();
      source.dispose();
    },
  });
}
