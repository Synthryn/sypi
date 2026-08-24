import {
  type ClipboardCapability,
  type ClipboardError,
  type ClipboardOperationOptions,
  type ClipboardWriteReceipt,
} from "./clipboard.ts";
import type {
  DocumentEditorInputController,
  DocumentEditorInputSnapshot,
} from "./document-editor-input.ts";
import {
  errorRecord,
  failure as controllerFailure,
  invalidInput,
  success as controllerSuccess,
  type ControllerError,
  type ControllerResult,
} from "./shared.ts";
import type { TextInputController, TextInputSnapshot } from "./text-input.ts";
import {
  documentError,
  failure as documentFailure,
  success as documentSuccess,
  type DocumentError,
  type DocumentResult,
} from "./document-source.ts";

/** Writes a text-input selection through the injected clipboard boundary. */
export async function copyTextInputToClipboard(
  controller: TextInputController,
  clipboard: ClipboardCapability,
  options: ClipboardOperationOptions = {},
): Promise<ControllerResult<ClipboardWriteReceipt>> {
  const copied = controller.copy();
  if (!copied.ok) return controllerFailure(copied.error);
  try {
    const written = await clipboard.writeText(copied.value, options);
    if (!written.ok)
      return controllerFailure(clipboardControllerError("input.copy-clipboard", written.error));
    return controllerSuccess(written.value);
  } catch (cause: unknown) {
    return controllerFailure(clipboardControllerThrown("input.copy-clipboard", cause));
  }
}

/** Reads one bounded clipboard payload into a text input as one history unit. */
export async function pasteTextInputFromClipboard(
  controller: TextInputController,
  clipboard: ClipboardCapability,
  options: ClipboardOperationOptions = {},
): Promise<ControllerResult<TextInputSnapshot>> {
  const before = controller.snapshot;
  if (before.composition !== null) {
    return controllerFailure(
      invalidInput(
        "input.paste-clipboard",
        "active composition",
        "end or cancel composition first",
      ),
    );
  }
  let read: Awaited<ReturnType<ClipboardCapability["readText"]>>;
  try {
    read = await clipboard.readText(options);
  } catch (cause: unknown) {
    return controllerFailure(clipboardControllerThrown("input.paste-clipboard", cause));
  }
  if (!read.ok)
    return controllerFailure(clipboardControllerError("input.paste-clipboard", read.error));
  if (controller.snapshot.revision !== before.revision) {
    return controllerFailure(
      invalidInput(
        "input.paste-clipboard",
        "editor changed during clipboard read",
        "an unchanged editor snapshot",
      ),
    );
  }
  return controller.paste(read.value.text);
}

/** Copies and removes a text-input selection after host clipboard acceptance. */
export async function cutTextInputToClipboard(
  controller: TextInputController,
  clipboard: ClipboardCapability,
  options: ClipboardOperationOptions = {},
): Promise<ControllerResult<TextInputSnapshot>> {
  const before = controller.snapshot;
  if (before.composition !== null) {
    return controllerFailure(
      invalidInput("input.cut-clipboard", "active composition", "end or cancel composition first"),
    );
  }
  if (before.selectionStart === before.selectionEnd) return controllerSuccess(before);
  const copied = controller.copy();
  if (!copied.ok) return controllerFailure(copied.error);
  let written: Awaited<ReturnType<ClipboardCapability["writeText"]>>;
  try {
    written = await clipboard.writeText(copied.value, options);
  } catch (cause: unknown) {
    return controllerFailure(clipboardControllerThrown("input.cut-clipboard", cause));
  }
  if (!written.ok)
    return controllerFailure(clipboardControllerError("input.cut-clipboard", written.error));
  const current = controller.snapshot;
  if (
    current.revision !== before.revision ||
    current.selectionStart !== before.selectionStart ||
    current.selectionEnd !== before.selectionEnd
  ) {
    return controllerFailure(
      invalidInput(
        "input.cut-clipboard",
        "editor changed during clipboard write",
        "an unchanged editor selection",
      ),
    );
  }
  return controller.cut(() => true);
}

/** Writes a document-input selection through the injected clipboard boundary. */
export async function copyDocumentInputToClipboard(
  controller: DocumentEditorInputController,
  clipboard: ClipboardCapability,
  options: ClipboardOperationOptions = {},
): Promise<DocumentResult<ClipboardWriteReceipt>> {
  const copied = controller.copy();
  if (!copied.ok) return documentFailure(copied.error);
  try {
    const written = await clipboard.writeText(copied.value, options);
    if (!written.ok) {
      return documentFailure(documentClipboardError("editor-input.copy-clipboard", written.error));
    }
    return documentSuccess(written.value);
  } catch (cause: unknown) {
    return documentFailure(documentClipboardThrown("editor-input.copy-clipboard", cause));
  }
}

/** Reads one bounded clipboard payload into a document input as one edit. */
export async function pasteDocumentInputFromClipboard(
  controller: DocumentEditorInputController,
  clipboard: ClipboardCapability,
  options: ClipboardOperationOptions = {},
): Promise<DocumentResult<DocumentEditorInputSnapshot>> {
  const before = controller.snapshot;
  if (before.composition !== null) {
    return documentFailure(
      documentError(
        "invalid-input",
        "editor-input.paste-clipboard",
        ["no active composition"],
        ["active composition"],
        "end or cancel the composition before pasting",
      ),
    );
  }
  let read: Awaited<ReturnType<ClipboardCapability["readText"]>>;
  try {
    read = await clipboard.readText(options);
  } catch (cause: unknown) {
    return documentFailure(documentClipboardThrown("editor-input.paste-clipboard", cause));
  }
  if (!read.ok)
    return documentFailure(documentClipboardError("editor-input.paste-clipboard", read.error));
  const current = controller.snapshot;
  if (current.generation !== before.generation || current.revision !== before.revision) {
    return documentFailure(
      documentError(
        "stale-revision",
        "editor-input.paste-clipboard",
        [String(before.revision)],
        [String(current.revision)],
        "refresh the editor input after an unrelated edit",
      ),
    );
  }
  const inserted = controller.dispatch({
    kind: "command",
    commandId: "input.paste",
    text: read.value.text,
  });
  if (!inserted.ok) return documentFailure(inserted.error);
  return documentSuccess(inserted.value.snapshot);
}

/** Copies and removes a document-input selection after host acceptance. */
export async function cutDocumentInputToClipboard(
  controller: DocumentEditorInputController,
  clipboard: ClipboardCapability,
  options: ClipboardOperationOptions = {},
): Promise<DocumentResult<DocumentEditorInputSnapshot>> {
  const before = controller.snapshot;
  if (before.composition !== null) {
    return documentFailure(
      documentError(
        "invalid-input",
        "editor-input.cut-clipboard",
        ["no active composition"],
        ["active composition"],
        "end or cancel the composition before cutting",
      ),
    );
  }
  const copied = controller.copy();
  if (!copied.ok) return copied;
  if (before.selectedLength === 0) return documentSuccess(before);
  let written: Awaited<ReturnType<ClipboardCapability["writeText"]>>;
  try {
    written = await clipboard.writeText(copied.value, options);
  } catch (cause: unknown) {
    return documentFailure(documentClipboardThrown("editor-input.cut-clipboard", cause));
  }
  if (!written.ok)
    return documentFailure(documentClipboardError("editor-input.cut-clipboard", written.error));
  const current = controller.snapshot;
  if (
    current.generation !== before.generation ||
    current.revision !== before.revision ||
    current.cursor !== before.cursor ||
    current.selectionStart !== before.selectionStart ||
    current.selectionEnd !== before.selectionEnd
  ) {
    return documentFailure(
      documentError(
        "stale-revision",
        "editor-input.cut-clipboard",
        [String(before.revision)],
        [String(current.revision)],
        "refresh the editor input after an unrelated edit",
      ),
    );
  }
  const cut = controller.cut(() => true);
  if (!cut.ok) return documentFailure(cut.error);
  return documentSuccess(cut.value);
}

function clipboardControllerError(operation: string, error: ClipboardError): ControllerError {
  return errorRecord(
    error.code === "clipboard-limit-exceeded"
      ? "controller-limit-exceeded"
      : "controller-invalid-input",
    operation,
    ["an accepted clipboard operation"],
    [`clipboard:${error.code}`],
    error.remedy,
  );
}

function clipboardControllerThrown(operation: string, cause: unknown): ControllerError {
  const received = cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
  return errorRecord(
    "controller-invalid-input",
    operation,
    ["a non-throwing clipboard capability"],
    [received],
    "repair the clipboard capability before retrying",
  );
}

function documentClipboardError(operation: string, error: ClipboardError): DocumentError {
  const code =
    error.code === "clipboard-limit-exceeded"
      ? "limit-exceeded"
      : error.code === "clipboard-unavailable"
        ? "unsupported"
        : "source-failed";
  return documentError(
    code,
    operation,
    ["an accepted clipboard operation"],
    [`clipboard:${error.code}`],
    error.remedy,
  );
}

function documentClipboardThrown(operation: string, cause: unknown): DocumentError {
  const received = cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
  return documentError(
    "source-failed",
    operation,
    ["a non-throwing clipboard capability"],
    [received],
    "repair the clipboard capability before retrying",
  );
}
