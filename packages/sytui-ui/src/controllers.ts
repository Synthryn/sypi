import {
  AgentStreamController,
  ClipboardCapability,
  createClipboardCapability,
  createSynchronousClipboardAdapter,
  copyDocumentInputToClipboard,
  copyTextInputToClipboard,
  cutDocumentInputToClipboard,
  cutTextInputToClipboard,
  DEFAULT_CLIPBOARD_MAX_BYTES,
  DEFAULT_CLIPBOARD_TIMEOUT_MS,
  MAX_CLIPBOARD_BYTES,
  MAX_CLIPBOARD_TIMEOUT_MS,
  pasteDocumentInputFromClipboard,
  pasteTextInputFromClipboard,
  StructuredToolPartController,
  structuredToolPartActionForId,
  approvalActionId,
  approvalActionForId,
  ApprovalQueueController,
  questionActionForId,
  questionActionId,
  questionCustomInputActionId,
  questionCustomInputCancelActionId,
  questionOptionActionId,
  QuestionQueueController,
  type ApprovalQueueSnapshot,
  ComboboxController,
  type ComboboxControllerOptions,
  type ComboboxSnapshot,
  ContextMenuController,
  type ContextMenuControllerOptions,
  type ContextMenuSnapshot,
  DialogController,
  DocumentEditorController,
  DocumentEditorInputController,
  ListController,
  MenuController,
  type SelectionControllerOptions,
  SelectionController,
  TableController,
  TabsController,
  TranscriptController,
  TranscriptSearchController,
  TextInputController,
  ToastQueueController,
  TreeController,
  VirtualizationController,
  type Controller,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  type ClipboardCapabilityOptions,
  type ClipboardError,
  type ClipboardErrorCode,
  type ClipboardOperationContext,
  type ClipboardOperationOptions,
  type ClipboardPermission,
  type ClipboardPrivacy,
  type ClipboardPrivacyPolicy,
  type ClipboardReadReceipt,
  type ClipboardResult,
  type ClipboardRoute,
  type SynchronousClipboardAdapter,
  type ClipboardTextAdapter,
  type ClipboardTextReader,
  type ClipboardTextSanitization,
  type ClipboardTextWriter,
  type ClipboardWriteReceipt,
  type AgentStreamControllerOptions,
  type AgentStreamEntry,
  type AgentStreamEntryKind,
  type AgentStreamEntryStatus,
  type AgentStreamPatch,
  type AgentStreamSnapshot,
  type AgentStreamUpdate,
  type StructuredToolPart,
  type StructuredToolPartAction,
  type StructuredToolPartActionKind,
  type StructuredToolPartCommandId,
  type StructuredToolPartControllerOptions,
  type StructuredToolPartPatch,
  type StructuredToolPartSnapshot,
  type StructuredToolPartStatus,
  type ApprovalDecision,
  type ApprovalQueueOptions,
  type ApprovalRecord,
  type ApprovalRequest,
  type ApprovalRequestSnapshot,
  type ApprovalRisk,
  type QuestionAction,
  type QuestionActionKind,
  type QuestionAnswer,
  type QuestionCommandId,
  type QuestionCommandInput,
  type QuestionControllerInput,
  type QuestionHistoryEntry,
  type QuestionOption,
  type QuestionPrompt,
  type QuestionPromptSnapshot,
  type QuestionQueueOptions,
  type QuestionQueueSnapshot,
  type QuestionRecord,
  type QuestionRequest,
  type QuestionRequestSnapshot,
  type QuestionResolution,
  type DialogSnapshot,
  type DocumentEdit,
  type DocumentEditBatch,
  type DocumentEditorControllerOptions,
  type DocumentEditorInputClipboardWriter,
  type DocumentEditorInputControllerOptions,
  type DocumentEditorInputDispatch,
  type DocumentEditorInputSnapshot,
  type DocumentEditorOptions,
  type DocumentExpectation,
  MAX_TREE_DEPTH,
  type TreeControllerItem,
  type TreeControllerOptions,
  type SelectionSnapshot,
  type TextInputSnapshot,
  type ToastQueueControllerOptions,
  type ToastQueueItem,
  type ToastQueueSnapshot,
  type ToastQueueTone,
  type TranscriptSnapshot,
  type TranscriptActionDescriptor,
  type TranscriptActionId,
  type TranscriptSearchControllerOptions,
  type TranscriptSearchLimitReason,
  type TranscriptSearchMatch,
  type TranscriptSearchOptions,
  type TranscriptSearchOptionsPatch,
  type TranscriptSearchResult,
  type TranscriptSearchSnapshot,
  type TreeSnapshot,
  type VirtualizationSnapshot,
} from "@sytui/controllers";
import type { UIActionContext, UIKey } from "@sytui/jsx";
import { collectionActionIdForNode, collectionItemKeys } from "./component-utils.ts";

const UINT64_MAX = 18_446_744_073_709_551_615n;
const DECIMAL_IDENTIFIER = /^(?:0|[1-9][0-9]*)$/u;
const MAX_DERIVED_POINTER_DELTA = 65_536;

interface PointerActionMetadata {
  readonly axis?: unknown;
  readonly deltaRow?: unknown;
  readonly deltaColumn?: unknown;
  readonly dy?: unknown;
}

export {
  AgentStreamController,
  ClipboardCapability,
  createClipboardCapability,
  createSynchronousClipboardAdapter,
  copyDocumentInputToClipboard,
  copyTextInputToClipboard,
  cutDocumentInputToClipboard,
  cutTextInputToClipboard,
  DEFAULT_CLIPBOARD_MAX_BYTES,
  DEFAULT_CLIPBOARD_TIMEOUT_MS,
  MAX_CLIPBOARD_BYTES,
  MAX_CLIPBOARD_TIMEOUT_MS,
  pasteDocumentInputFromClipboard,
  pasteTextInputFromClipboard,
  StructuredToolPartController,
  structuredToolPartActionForId,
  ApprovalQueueController,
  questionActionForId,
  questionActionId,
  questionCustomInputActionId,
  questionCustomInputCancelActionId,
  questionOptionActionId,
  QuestionQueueController,
  ComboboxController,
  ContextMenuController,
  DialogController,
  DocumentEditorController,
  DocumentEditorInputController,
  ListController,
  MenuController,
  SelectionController,
  TableController,
  TabsController,
  TranscriptController,
  TranscriptSearchController,
  TextInputController,
  ToastQueueController,
  TreeController,
  VirtualizationController,
};
export { MAX_TREE_DEPTH };
export type {
  ClipboardCapabilityOptions,
  ClipboardError,
  ClipboardErrorCode,
  ClipboardOperationContext,
  ClipboardOperationOptions,
  ClipboardPermission,
  ClipboardPrivacy,
  ClipboardPrivacyPolicy,
  ClipboardReadReceipt,
  ClipboardRoute,
  SynchronousClipboardAdapter,
  ClipboardResult,
  ClipboardTextAdapter,
  ClipboardTextReader,
  ClipboardTextSanitization,
  ClipboardTextWriter,
  ClipboardWriteReceipt,
  AgentStreamControllerOptions,
  AgentStreamEntry,
  AgentStreamEntryKind,
  AgentStreamEntryStatus,
  AgentStreamPatch,
  AgentStreamSnapshot,
  AgentStreamUpdate,
  StructuredToolPart,
  StructuredToolPartAction,
  StructuredToolPartActionKind,
  StructuredToolPartCommandId,
  StructuredToolPartControllerOptions,
  StructuredToolPartPatch,
  StructuredToolPartSnapshot,
  StructuredToolPartStatus,
  ApprovalDecision,
  ApprovalQueueOptions,
  ApprovalQueueSnapshot,
  ApprovalRecord,
  ApprovalRequest,
  ApprovalRequestSnapshot,
  ApprovalRisk,
  QuestionAction,
  QuestionActionKind,
  QuestionAnswer,
  QuestionCommandId,
  QuestionCommandInput,
  QuestionControllerInput,
  QuestionHistoryEntry,
  QuestionOption,
  QuestionPrompt,
  QuestionPromptSnapshot,
  QuestionQueueOptions,
  QuestionQueueSnapshot,
  QuestionRecord,
  QuestionRequest,
  QuestionRequestSnapshot,
  QuestionResolution,
  Controller,
  ControllerDispatch,
  ControllerInput,
  ControllerResult,
  ControllerSnapshot,
  ComboboxControllerOptions,
  ComboboxSnapshot,
  ContextMenuControllerOptions,
  ContextMenuSnapshot,
  DialogSnapshot,
  DocumentEdit,
  DocumentEditBatch,
  DocumentEditorControllerOptions,
  DocumentEditorInputClipboardWriter,
  DocumentEditorInputControllerOptions,
  DocumentEditorInputDispatch,
  DocumentEditorInputSnapshot,
  DocumentEditorOptions,
  DocumentExpectation,
  SelectionControllerOptions,
  SelectionSnapshot,
  TextInputSnapshot,
  ToastQueueControllerOptions,
  ToastQueueItem,
  ToastQueueSnapshot,
  ToastQueueTone,
  TranscriptSnapshot,
  TranscriptActionDescriptor,
  TranscriptActionId,
  TranscriptSearchControllerOptions,
  TranscriptSearchLimitReason,
  TranscriptSearchMatch,
  TranscriptSearchOptions,
  TranscriptSearchOptionsPatch,
  TranscriptSearchResult,
  TranscriptSearchSnapshot,
  TreeControllerItem,
  TreeControllerOptions,
  TreeSnapshot,
  VirtualizationSnapshot,
};

/** Optional data needed when an action targets one item in a controller. */
export interface ControllerActionOptions {
  readonly index?: number;
  readonly delta?: number;
  readonly text?: string;
  /** Optional override for a controller command when a binding uses a custom ID. */
  readonly commandId?: string;
}

/**
 * Converts a registry action into the controller input contract. The renderer
 * remains unaware of controllers; applications can use this at the action
 * boundary and re-render from the controller snapshot.
 */
export function dispatchControllerAction<State extends ControllerSnapshot>(
  controller: Controller<State>,
  context: UIActionContext,
  options: ControllerActionOptions = {},
): ControllerResult<ControllerDispatch<State>> {
  const structuredToolPartInput = structuredToolPartActionInput(controller.snapshot, context);
  return controller.dispatch(
    structuredToolPartInput ?? controllerInput(controller.snapshot, context, options),
  );
}

function structuredToolPartActionInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
): ControllerInput | undefined {
  if (!isStructuredToolPartSnapshot(snapshot)) return undefined;
  const action = structuredToolPartActionForId(snapshot, context.actionId);
  if (action === undefined || action.commandId !== context.commandId) return undefined;
  return { kind: "command", commandId: action.commandId, text: action.partId };
}

function isStructuredToolPartSnapshot(
  snapshot: ControllerSnapshot,
): snapshot is StructuredToolPartSnapshot {
  return "kind" in snapshot && snapshot.kind === "structured-tool-parts";
}

/** Finds the selection index represented by an action's stable item ID. */
export function selectionIndexForAction(
  snapshot: SelectionSnapshot,
  actionId: UIKey,
  nodeId?: UIKey,
): number | undefined {
  const candidate = String(actionId);
  const index = snapshot.items.findIndex(
    (item) => item.id === candidate || canonicalIdentifier(item.id) === candidate,
  );
  if (index >= 0) return index;
  const itemKeys = collectionItemKeys(snapshot.items.map((item) => item.id));
  const collections = ["list-item", "table-row", "tab", "menu-item", "data-grid-row", "segment"];
  for (let itemIndex = 0; itemIndex < snapshot.items.length; itemIndex += 1) {
    const item = snapshot.items[itemIndex];
    if (item === undefined) continue;
    for (const collection of collections) {
      if (
        collectionActionMatches(
          String(actionId),
          nodeId,
          collection,
          itemKeys[itemIndex],
          itemIndex,
        )
      ) {
        return itemIndex;
      }
    }
  }
  return undefined;
}

/** Finds the queue index represented by a notification action identity. */
export function toastQueueIndexForAction(
  snapshot: ToastQueueSnapshot,
  actionId: UIKey,
): number | undefined {
  const candidate = String(actionId);
  const index = snapshot.items.findIndex(
    (item) => item.id === candidate || canonicalIdentifier(item.id) === candidate,
  );
  return index < 0 ? undefined : index;
}

/** Returns a selection snapshot only when its item identity matches the view. */
export function matchingSelectionSnapshot(
  snapshot: SelectionSnapshot,
  itemIds: readonly UIKey[],
): SelectionSnapshot | undefined {
  if (snapshot.items.length !== itemIds.length) return undefined;
  for (let index = 0; index < itemIds.length; index += 1) {
    if (snapshot.items[index]?.id !== String(itemIds[index])) return undefined;
  }
  return snapshot;
}

function controllerInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerActionOptions,
): ControllerInput {
  const approvalInput = approvalQueueInput(snapshot, context);
  if (approvalInput !== undefined) return approvalInput;
  const queueInput = toastQueueInput(snapshot, context, options);
  if (queueInput !== undefined) return queueInput;
  const selectionIndex =
    options.index ??
    (isSelectionSnapshot(snapshot)
      ? selectionIndexForAction(snapshot, context.actionId, context.nodeId)
      : undefined);
  const treeIndex =
    options.index ??
    (isTreeSnapshot(snapshot)
      ? treeIndexForAction(snapshot, context.actionId, context.nodeId)
      : undefined);
  const actionIndex = selectionIndex ?? treeIndex;
  if (context.inputRoute === "pointer") {
    const pointerDelta = pointerDeltaForContext(context, options);
    return {
      kind: "pointer",
      gesture: context.gesture ?? "activate",
      ...(actionIndex === undefined ? {} : { index: actionIndex }),
      ...(pointerDelta === undefined ? {} : { delta: pointerDelta }),
    };
  }
  if (context.inputRoute === "keyboard") {
    const stroke = context.sequence?.at(-1);
    const key = context.key ?? stroke?.key ?? "";
    if (
      (isSelectionSnapshot(snapshot) || isTreeSnapshot(snapshot)) &&
      actionIndex !== undefined &&
      isActivationKey(key)
    ) {
      return {
        kind: "command",
        commandId: isTreeSnapshot(snapshot) ? "tree.select" : "selection.select",
        index: actionIndex,
      };
    }
    return {
      kind: "keyboard",
      key,
      modifiers: context.modifiers ?? stroke?.modifiers,
    };
  }
  return {
    kind: "command",
    commandId: controllerCommandId(options.commandId ?? context.commandId, snapshot, actionIndex),
    ...(actionIndex === undefined ? {} : { index: actionIndex }),
    ...(options.delta === undefined ? {} : { amount: options.delta }),
    ...(options.text === undefined ? {} : { text: options.text }),
  };
}

function pointerDeltaForContext(
  context: UIActionContext,
  options: ControllerActionOptions,
): number | undefined {
  if (context.gesture !== "scroll") return options.delta;
  const metadata = verticalPointerMetadata(context);
  if (metadata === null) return undefined;
  if (options.delta !== undefined) return options.delta;
  return derivedPointerDelta(metadata);
}

function verticalPointerMetadata(
  context: UIActionContext,
): PointerActionMetadata | null | undefined {
  const candidate = (context as UIActionContext & { readonly pointer?: unknown }).pointer;
  if (candidate === undefined) return undefined;
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return null;
  }
  const metadata = candidate as PointerActionMetadata;
  if (metadata.axis !== undefined && metadata.axis !== "vertical") return null;
  if (metadata.deltaColumn !== undefined) {
    if (typeof metadata.deltaColumn !== "number" || !Number.isFinite(metadata.deltaColumn)) {
      return null;
    }
    if (Math.trunc(metadata.deltaColumn) !== 0) return null;
  }
  return metadata;
}

function derivedPointerDelta(metadata: PointerActionMetadata | undefined): number | undefined {
  if (metadata === undefined) return undefined;
  const raw = metadata.deltaRow ?? metadata.dy;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const delta = Math.trunc(raw);
  if (delta === 0) return undefined;
  return Math.min(MAX_DERIVED_POINTER_DELTA, Math.max(-MAX_DERIVED_POINTER_DELTA, delta));
}

function approvalQueueInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
): ControllerInput | undefined {
  if (!isApprovalQueueSnapshot(snapshot)) return undefined;
  const action = approvalActionForContext(snapshot, context.actionId);
  if (action === undefined) return undefined;
  const commandId =
    action.decision === "approved"
      ? "approval.approve"
      : action.decision === "rejected"
        ? "approval.reject"
        : "approval.defer";
  return {
    kind: "command",
    commandId,
    text: action.id,
    instanceToken: action.instanceToken,
  };
}

function approvalActionForContext(
  snapshot: ApprovalQueueSnapshot,
  actionId: string,
): ReturnType<typeof approvalActionForId> {
  const direct = approvalActionForId(snapshot, actionId);
  if (direct !== undefined) return direct;
  for (const request of snapshot.pending) {
    for (const decision of ["approved", "rejected", "deferred"] as const) {
      const rawActionId = approvalActionId(request, decision);
      if (matchesActionId(actionId, rawActionId)) {
        return approvalActionForId(snapshot, rawActionId);
      }
    }
  }
  return undefined;
}

function isApprovalQueueSnapshot(snapshot: ControllerSnapshot): snapshot is ApprovalQueueSnapshot {
  return "kind" in snapshot && (snapshot as { readonly kind?: unknown }).kind === "approval-queue";
}

function toastQueueInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerActionOptions,
): ControllerInput | undefined {
  if (!isToastQueueSnapshot(snapshot)) return undefined;
  const actionIndex = options.index ?? toastQueueIndexForAction(snapshot, context.actionId);
  if (context.inputRoute === "pointer") {
    return {
      kind: "pointer",
      gesture: context.gesture ?? "activate",
      ...(actionIndex === undefined ? {} : { index: actionIndex }),
      ...(options.delta === undefined ? {} : { delta: options.delta }),
    };
  }
  if (context.inputRoute === "keyboard") {
    const stroke = context.sequence?.at(-1);
    const key = context.key ?? stroke?.key ?? "";
    if (actionIndex !== undefined && (key === "Enter" || key === " " || key === "Escape")) {
      return { kind: "command", commandId: "toast-queue.dismiss", index: actionIndex };
    }
    return { kind: "keyboard", key, modifiers: context.modifiers ?? stroke?.modifiers };
  }
  return {
    kind: "command",
    commandId: options.commandId ?? context.commandId,
    ...(actionIndex === undefined ? {} : { index: actionIndex }),
    ...(options.delta === undefined ? {} : { amount: options.delta }),
    ...(options.text === undefined ? {} : { text: options.text }),
  };
}

function controllerCommandId(
  commandId: string,
  snapshot: ControllerSnapshot,
  actionIndex: number | undefined,
): string {
  switch (commandId) {
    case "tabs.select":
    case "list.select":
    case "table.select":
      return "selection.select";
    default:
      if (isSelectionSnapshot(snapshot) && actionIndex !== undefined) return "selection.select";
      if (isTreeSnapshot(snapshot) && actionIndex !== undefined && !commandId.startsWith("tree.")) {
        return "tree.select";
      }
      return commandId;
  }
}

function isSelectionSnapshot(snapshot: ControllerSnapshot): snapshot is SelectionSnapshot {
  return "kind" in snapshot && snapshot.kind === "selection";
}

function isTreeSnapshot(snapshot: ControllerSnapshot): snapshot is TreeSnapshot {
  return "kind" in snapshot && snapshot.kind === "tree";
}

function isToastQueueSnapshot(snapshot: ControllerSnapshot): snapshot is ToastQueueSnapshot {
  return "kind" in snapshot && snapshot.kind === "toast-queue";
}

function treeIndexForAction(
  snapshot: TreeSnapshot,
  actionId: UIKey,
  nodeId: string,
): number | undefined {
  const candidate = String(actionId);
  const index = snapshot.visibleItems.findIndex(
    (item) => item.id === candidate || canonicalIdentifier(item.id) === candidate,
  );
  if (index >= 0) return index;
  const nodeIndex = snapshot.visibleItems.findIndex(
    (item) =>
      canonicalIdentifier(item.id) === nodeId ||
      canonicalIdentifier(`${item.id}:tree-toggle`) === candidate ||
      canonicalIdentifier(`${item.id}:tree-expand`) === candidate ||
      canonicalIdentifier(`${item.id}:tree-collapse`) === candidate,
  );
  if (nodeIndex >= 0) return nodeIndex;
  const itemKeys = collectionItemKeys(snapshot.visibleItems.map((item) => item.id));
  for (let itemIndex = 0; itemIndex < snapshot.visibleItems.length; itemIndex += 1) {
    const item = snapshot.visibleItems[itemIndex];
    if (item === undefined) continue;
    for (const phase of ["select", "toggle", "expand", "collapse"] as const) {
      if (
        collectionActionMatches(
          String(actionId),
          nodeId,
          "tree-item",
          itemKeys[itemIndex],
          itemIndex,
          phase,
        )
      ) {
        return itemIndex;
      }
    }
  }
  return undefined;
}

function collectionActionMatches(
  actionId: string,
  nodeId: UIKey | undefined,
  collection: string,
  itemId: UIKey | undefined,
  index: number,
  phase: "select" | "toggle" | "expand" | "collapse" | "sort" = "select",
): boolean {
  if (
    matchesActionId(actionId, collectionActionIdForNode(nodeId, collection, itemId, index, phase))
  ) {
    return true;
  }
  return (
    nodeId !== undefined &&
    matchesActionId(
      actionId,
      collectionActionIdForNode(undefined, collection, itemId, index, phase),
    )
  );
}

function isActivationKey(key: string): boolean {
  return key === "Enter" || key === " ";
}

function matchesActionId(received: string, raw: string): boolean {
  return received === raw || received === canonicalIdentifier(raw);
}

/** Match the canonical action IDs emitted by the scene projector. */
function canonicalIdentifier(value: string): string {
  if (DECIMAL_IDENTIFIER.test(value)) return String(BigInt(value));
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}
