import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Button } from "../../ui/button.tsx";
import { Field } from "../extensions/kit.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { parseRange, sourceOf, type Annotations } from "./notes.ts";

/** The note editor: the target's numbered lines, a line range and the note. Enter in the note adds it. */
export function EditorView({
  annotations,
}: {
  readonly annotations: Annotations;
}): ReactElement | null {
  const current = useStore(annotations.editor, (value) => value);
  const { config } = useEnvironment();
  if (current === undefined) return null;
  const ui = config.annotate;
  const close = (): void => annotations.editor.set(undefined);
  const { target } = current;
  const add = (): void => {
    const range = parseRange(current.range, target.lines.length);
    if (range === undefined) {
      return annotations.editor.set({
        ...current,
        problem: fill(ui.badRange, { count: target.lines.length }),
      });
    }
    const note = current.note.trim();
    if (note === "") return annotations.editor.set({ ...current, problem: ui.empty });
    const [from, to] = range;
    annotations.add(current.sessionId, {
      source: sourceOf(target, from, to),
      excerpt: target.lines.slice(from, to + 1),
      note,
    });
    close();
  };
  return (
    <ModalSheet
      label={ui.title}
      title={ui.title}
      onClose={close}
      width={72}
      footer={
        <>
          <Button label={ui.cancel} variant="cancel" iconOnly={false} onPress={close} />
          <Button label={ui.save} variant="primary" iconOnly={false} onPress={add} />
        </>
      }
    >
      <div className="flex flex-col gap-1">
        <span className="text-subtle truncate">{target.where}</span>
        <div
          className="flex flex-col shrink overflow-y-auto"
          style={{ maxHeight: `${ui.editorMaxRows}rem` }}
        >
          {target.lines.map((line, index) => (
            <span key={index} className="text-subtle truncate">
              {`${String(index + 1)} ${line}`}
            </span>
          ))}
        </div>
        <Field
          value={current.range}
          placeholder={ui.linesPlaceholder}
          onSubmit={add}
          onChange={(range) => annotations.editor.set({ ...current, range, problem: undefined })}
        />
        <Field
          autoFocus
          value={current.note}
          placeholder={ui.notePlaceholder}
          onSubmit={add}
          onChange={(note) => annotations.editor.set({ ...current, note, problem: undefined })}
        />
        {current.problem !== undefined && (
          <span className="text-danger break-words">{current.problem}</span>
        )}
      </div>
    </ModalSheet>
  );
}
