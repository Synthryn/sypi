import type { ReactElement } from "react";
import { TextArea, useRenderContext, type KeyboardEvent as KeyEvent } from "sytui";
import { useNarrow } from "../../shell/responsive.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ListRow, SearchField, Segmented } from "../../ui/list.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Card, Chip, Toolbar } from "../../ui/surfaces.tsx";
import { matchesChord } from "../composer/model.ts";
import { windowOf } from "../library/order.ts";
import { ModalSheet } from "../modal-sheet.tsx";
import { filterTemplates, type Edit, type Library } from "./library.ts";
import { argumentHint, type PromptTemplate } from "./templates.ts";
import { fill } from "../../text/template.ts";

/** Rows the sheet's title, search field, preview, buttons and hint take away from the window. */
const CHROME_ROWS = 22;

interface Keys {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
}

function Field({
  label,
  value,
  onChange,
  onKeyDown,
  autoFocus,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onKeyDown: (event: KeyEvent) => void;
  readonly autoFocus?: boolean;
}): ReactElement {
  return (
    <div className="flex flex-row items-center gap-2">
      <span className="shrink-0 text-subtle" style={{ width: "6ch" }}>
        {label}
      </span>
      <div
        className={`flex-1 min-w-0 px-2 bg-surface focus-within:ring-2 focus-within:ring-ring rounded-field`}
        style={{ height: "1rem" }}
      >
        <TextArea
          data-testid={"prompts-field"}
          aria-label={label}
          autoFocus={autoFocus === true}
          className="h-full w-full text-ink"
          value={value}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}

/** The editor: where (for a new prompt), name, description, arguments and the text; Alt+S or Save writes it. */
function Editor({ library, edit, error }: { library: Library; edit: Edit; error?: string }) {
  const { config } = useEnvironment();
  const { rows } = useRenderContext().viewport;
  const ui = config.prompts;
  const keys = (event: KeyEvent, line: boolean): void => {
    const plain = event.modifiers.length === 0;
    if (plain && event.key === "Escape") {
      event.preventDefault();
      library.cancelEdit();
    } else if (matchesChord(event, "alt+s") || matchesChord(event, "ctrl+s")) {
      event.preventDefault();
      void library.save();
    } else if (line && plain && event.key === "Enter") event.preventDefault();
  };
  const where =
    edit.original === undefined && library.hasProject() ? (
      <Segmented
        label={ui.scopeLabel}
        value={edit.scope}
        onChange={(scope) => library.change({ scope: scope === "project" ? "project" : "global" })}
        segments={[
          { id: "global", label: ui.globalSource },
          { id: "project", label: ui.projectSource },
        ]}
      />
    ) : null;
  return (
    <div className="flex flex-col gap-1">
      {where}
      <Field
        label={ui.nameLabel}
        value={edit.name}
        onChange={(name) => library.change({ name })}
        onKeyDown={(e) => keys(e, true)}
        autoFocus
      />
      <Field
        label={ui.descriptionLabel}
        value={edit.description}
        onChange={(description) => library.change({ description })}
        onKeyDown={(e) => keys(e, true)}
      />
      <Field
        label={ui.hintLabel}
        value={edit.hint}
        onChange={(hint) => library.change({ hint })}
        onKeyDown={(e) => keys(e, true)}
      />
      <div
        className="px-2 bg-surface focus-within:ring-2 focus-within:ring-ring"
        style={{ height: `${Math.max(5, rows - 24)}rem` }}
      >
        <TextArea
          data-testid={"prompts-body"}
          aria-label={ui.bodyLabel}
          className="h-full w-full text-ink"
          value={edit.body}
          onChange={(body) => library.change({ body })}
          onKeyDown={(e) => keys(e, false)}
        />
      </div>
      {error !== undefined && <span className="text-danger">{error}</span>}
      <Toolbar label={ui.title}>
        <Button
          label={ui.saveLabel}
          icon="success"
          variant="primary"
          onPress={() => void library.save()}
        />
        <Button variant="cancel" label={ui.cancelLabel} onPress={library.cancelEdit} />
      </Toolbar>
    </div>
  );
}

/** What the chosen prompt is: its command with arguments, and the first lines of its text. */
function Preview({ template, prefix }: { template: PromptTemplate; prefix: string }) {
  const { config } = useEnvironment();
  const max = config.prompts.previewLines;
  const hint = argumentHint(template);
  const lines = template.body.trimEnd().split("\n");
  return (
    <Card compact>
      <span className="text-ink truncate">{`${prefix}${template.name}${hint === "" ? "" : ` ${hint}`}`}</span>
      <p className="text-subtle break-words">
        {lines.slice(0, max).join("\n") + (lines.length > max ? "\n…" : "")}
      </p>
    </Card>
  );
}

/**
 * The saved prompts manager: search, preview, use, and create, edit, duplicate or delete. Arrows
 * move, Enter uses, Alt+N/E/D/X act on the chosen one, Esc closes (or leaves the editor).
 */
export function PromptsSheet({
  library,
  use,
  openFile,
}: {
  readonly library: Library;
  readonly use: (template: PromptTemplate) => void;
  readonly openFile: (template: PromptTemplate) => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const state = useStore(library.state, (s) => s);
  const narrow = useNarrow();
  const metrics = useMetrics();
  const { rows: screen } = useRenderContext().viewport;
  if (!state.open) return null;
  const ui = config.prompts;
  const prefix = config.composer.slashPrefix;
  const shown = filterTemplates(state.list, state.query);
  const at = Math.min(state.at, Math.max(0, shown.length - 1));
  const target = shown[at];
  const rowRows = Math.max(3, metrics.buttonRows + 1);
  const fit = Math.max(3, Math.floor((screen - CHROME_ROWS) / rowRows)) * rowRows;
  const [first, end] = windowOf(
    shown.map(() => rowRows),
    at,
    fit,
  );
  const onKeyDown = (event: Keys): void => {
    const plain = event.modifiers.length === 0;
    const act = (run: () => void): void => {
      event.preventDefault();
      run();
    };
    if (plain && event.key === "Escape") {
      act(() => (state.confirming === undefined ? library.close() : library.cancelRemove()));
    } else if (plain && event.key === "ArrowDown") act(() => library.move(1));
    else if (plain && event.key === "ArrowUp") act(() => library.move(-1));
    else if (matchesChord(event, "alt+n")) act(() => library.startNew());
    else if (target === undefined) return;
    else if (plain && event.key === "Enter") {
      act(() => (state.confirming === undefined ? use(target) : void library.remove(target)));
    } else if (matchesChord(event, "alt+e")) act(() => library.startEdit(target));
    else if (matchesChord(event, "alt+d")) act(() => void library.duplicate(target));
    else if (matchesChord(event, "alt+x")) act(() => library.confirmRemove(target));
  };
  const confirming = target !== undefined && state.confirming === target.path;
  return (
    <ModalSheet label={ui.title} title={ui.title} onClose={() => library.close()} width={ui.width}>
      {state.edit !== undefined ? (
        <Editor
          library={library}
          edit={state.edit}
          {...(state.error === undefined ? {} : { error: state.error })}
        />
      ) : (
        <div className="flex flex-col gap-1">
          <SearchField
            label={ui.title}
            placeholder={ui.placeholder}
            value={state.query}
            onChange={library.setQuery}
            autoFocus
            onKeyDown={onKeyDown}
          />
          <div className="flex flex-col">
            {shown.length === 0 && (
              <span className="px-2 text-subtle">
                {state.list.length === 0 ? ui.empty : ui.noMatch}
              </span>
            )}
            {shown.slice(first, end).map((template, index) => {
              const hint = argumentHint(template);
              return (
                <ListRow
                  key={template.path}
                  title={`${prefix}${template.name}${hint === "" ? "" : ` ${hint}`}`}
                  subtitle={template.description}
                  icon="note"
                  tabStop={false}
                  selected={first + index === at}
                  accessory={
                    <Chip
                      text={
                        template.foreign !== undefined
                          ? fill(ui.foreignTag, { folder: template.foreign })
                          : template.source === "project"
                            ? ui.projectSource
                            : ui.globalSource
                      }
                      tone={
                        template.foreign === undefined && template.source === "project"
                          ? "info"
                          : "neutral"
                      }
                    />
                  }
                  onPress={() => library.select(first + index)}
                />
              );
            })}
          </div>
          {target !== undefined && <Preview template={target} prefix={prefix} />}
          {state.error !== undefined && <span className="text-danger">{state.error}</span>}
          {confirming ? (
            <Toolbar label={ui.deleteLabel}>
              <span className="text-warning">{fill(ui.confirmDelete, { name: target.name })}</span>
              <Button
                label={ui.confirmYes}
                icon="trash"
                variant="destructive"
                onPress={() => void library.remove(target)}
              />
              <Button variant="cancel" label={ui.cancelLabel} onPress={library.cancelRemove} />
            </Toolbar>
          ) : (
            <Toolbar label={ui.title} className="flex-wrap">
              {target !== undefined && (
                <Button
                  label={ui.useLabel}
                  icon="send"
                  variant="primary"
                  onPress={() => use(target)}
                />
              )}
              <Button label={ui.newLabel} icon="plus" onPress={() => library.startNew()} />
              {target !== undefined && (
                <>
                  <Button
                    label={ui.editLabel}
                    icon="edit"
                    onPress={() => library.startEdit(target)}
                  />
                  <Button
                    label={ui.duplicateLabel}
                    icon="copy"
                    onPress={() => void library.duplicate(target)}
                  />
                  {target.foreign === undefined && (
                    <Button
                      label={ui.deleteLabel}
                      icon="trash"
                      variant="destructive"
                      onPress={() => library.confirmRemove(target)}
                    />
                  )}
                  {!narrow && (
                    <Button
                      label={ui.openLabel}
                      icon="workspace"
                      onPress={() => openFile(target)}
                    />
                  )}
                </>
              )}
            </Toolbar>
          )}
          {ui.hints === "" || metrics.touch ? null : (
            <span className="px-2 text-subtle">{ui.hints}</span>
          )}
        </div>
      )}
    </ModalSheet>
  );
}
