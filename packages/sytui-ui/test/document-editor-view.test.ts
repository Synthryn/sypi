import { describe, expect, it } from "vitest";

import {
  DocumentEditorController,
  DocumentEditorInputController,
  MAX_DOCUMENT_WINDOW_LENGTH,
} from "@sytui/controllers";
import type { UIElement } from "@sytui/jsx";
import { DocumentEditor, DocumentEditorView } from "../src/index.ts";

describe("@sytui/ui document editor view", () => {
  it("materializes only the requested line window and projects caret selection", () => {
    const controller = new DocumentEditorController("alpha\nbeta\ngamma\ndelta");
    const view = DocumentEditor({
      id: "editor",
      controller,
      viewport: { topLine: 1, leftColumn: 2, width: 20, height: 2 },
      caret: { line: 2, column: 3 },
      selection: {
        start: { line: 1, column: 1 },
        end: { line: 3, column: 0 },
      },
    });

    expect(view).toMatchObject({
      kind: "input",
      props: {
        value: "beta\ngamma",
        cursor: 8,
        selectionStart: 1,
        selectionEnd: 10,
        viewport: { topLine: 0, leftColumn: 2, width: 20, height: 2 },
        documentViewport: { topLine: 1, leftColumn: 2, width: 20, height: 2, endLine: 3 },
        documentLineStart: 1,
        documentLineEnd: 3,
        documentTotalLines: 4,
      },
    });
    expect(view.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "document-editor.undo",
          keyboardRoutes: [{ keys: ["Control+Z"] }],
        }),
        expect.objectContaining({
          commandId: "document-editor.redo",
          keyboardRoutes: [{ keys: ["Control+Y"] }, { keys: ["Control+Shift+Z"] }],
        }),
        expect.objectContaining({
          commandId: "document-editor.scroll",
          pointerRoutes: [{ gesture: "scroll", button: null }],
        }),
      ]),
    );
  });

  it("keeps custom action ids and the view alias on the same public surface", () => {
    const controller = new DocumentEditorController("one\ntwo");
    const view = DocumentEditorView({
      controller,
      viewport: { height: 1 },
      undoCommandId: "history.undo",
      redoCommandId: "history.redo",
      saveCommandId: "file.save",
      cancelCommandId: "file.cancel",
    });

    expect(view.kind).toBe("input");
    expect(view.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "history.undo" }),
        expect.objectContaining({ commandId: "history.redo" }),
        expect.objectContaining({ commandId: "file.save" }),
        expect.objectContaining({ commandId: "file.cancel" }),
      ]),
    );
  });

  it("projects the keyboard adapter caret into the visible window", () => {
    const input = new DocumentEditorInputController({
      editor: new DocumentEditorController("alpha\nbeta"),
      cursor: 7,
    });
    const view = DocumentEditor({ controller: input, viewport: { height: 2 } });

    expect(view).toMatchObject({
      kind: "input",
      props: {
        value: "alpha\nbeta",
        cursor: 7,
        selectionStart: 7,
        selectionEnd: 7,
      },
    });
    expect(view.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "input.focus",
          keyboardRoutes: [{ keys: ["Enter"] }],
        }),
        expect.objectContaining({ commandId: "input.undo", keyboardRoutes: [] }),
        expect.objectContaining({ commandId: "input.redo", keyboardRoutes: [] }),
        expect.objectContaining({
          commandId: "document-editor.scroll",
          keyboardRoutes: [],
          pointerRoutes: [{ gesture: "scroll", button: null }],
        }),
      ]),
    );
    expect(view.props.bindings).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "editor.focus" }),
        expect.objectContaining({ commandId: "document-editor.undo" }),
        expect.objectContaining({ commandId: "document-editor.redo" }),
      ]),
    );
  });

  it("keeps explicit undo and redo routes application-owned", () => {
    const input = new DocumentEditorInputController(new DocumentEditorController("alpha"));
    const view = DocumentEditor({
      controller: input,
      undoCommandId: "history.undo",
      redoCommandId: "history.redo",
    });

    expect(view.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "history.undo",
          keyboardRoutes: [{ keys: ["Control+Z"] }],
        }),
        expect.objectContaining({
          commandId: "history.redo",
          keyboardRoutes: [{ keys: ["Control+Y"] }, { keys: ["Control+Shift+Z"] }],
        }),
      ]),
    );
  });

  it("does not read the complete document for a virtual source", () => {
    let reads = 0;
    const controller = new DocumentEditorController({
      length: 1_000_000,
      lineCount: 100_000,
      readRange: ({ start, end }) => " ".repeat(end - start),
      readLine: (line) => {
        reads += 1;
        return `line ${String(line)}`;
      },
    });

    const view = DocumentEditor({
      controller,
      viewport: { topLine: 40_000, height: 3, width: 24 },
    });

    expect(view.props.value).toBe("line 40000\nline 40001\nline 40002");
    expect(reads).toBe(3);
    expect(view.props.documentLineStart).toBe(40_000);
  });

  it("keeps deep virtual line windows addressable", () => {
    const controller = new DocumentEditorController({
      length: 5_000_000,
      lineCount: 5_000_000,
      readRange: ({ start, end }) => " ".repeat(end - start),
      readLine: (line) => `line ${String(line)}`,
    });
    const view = DocumentEditor({
      controller,
      viewport: { topLine: 4_000_000, height: 2, width: 24 },
    });

    expect(view.props.value).toBe("line 4000000\nline 4000001");
    expect(view.props.documentLineStart).toBe(4_000_000);
  });

  it("renders an actionable error instead of silently truncating invalid windows", () => {
    const controller = new DocumentEditorController({
      text: "one\ntwo",
      maxWindowLines: 1,
    });
    const view = DocumentEditor({ controller, viewport: { height: 2 } });

    expect(view).toMatchObject({
      kind: "view",
      props: { semantics: { role: "alert", name: "document editor" } },
    });
    expect(textOf(view)).toContain("document-editor: invalid-input");
    expect(textOf(view)).toContain("visible lines");
  });

  it("rejects an oversized line window rather than clipping source content", () => {
    const oversized = "x".repeat(MAX_DOCUMENT_WINDOW_LENGTH + 1);
    const controller = new DocumentEditorController({
      length: oversized.length,
      lineCount: 1,
      readRange: ({ start, end }) => oversized.slice(start, end),
      readLine: () => oversized,
    });
    const view = DocumentEditor({ controller, viewport: { height: 1 } });

    expect(view.kind).toBe("view");
    expect(textOf(view)).toContain("request fewer lines or provide shorter source lines");
  });
});

function textOf(element: UIElement): string {
  const own = element.props.text;
  const text = typeof own === "string" ? own : "";
  return text + element.children.map((child) => textOf(child)).join("");
}
