import { TextInputController } from "sytui/ui";

export function createEditorController(): TextInputController {
  const editor = new TextInputController({
    value: "Select this text, then paste or compose",
    maxLength: 512,
    viewport: { width: 42, height: 4 },
  });
  const selection = editor.setSelection(0, "Select this".length);
  if (!selection.ok) throw new Error(selection.error.remedy);
  return editor;
}
