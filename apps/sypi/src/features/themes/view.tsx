import { useRef, type ReactElement, type Ref, type RefObject } from "react";
import {
  Dialog,
  Modal,
  ModalOverlay,
  TextArea,
  useRenderContext,
  type DirectHandle,
  type KeyboardEvent as KeyEvent,
} from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MINIMUM_TEXT_CONTRAST } from "../../theme/derive.ts";
import { matchesChord } from "../composer/model.ts";
import { fill } from "../session-commands/model.ts";
import { KeyHints } from "../key-hints.tsx";
import { Button, Refocus } from "../ui.tsx";
import { FLAT, GROUPS, failing, pairsOf, warned } from "./model.ts";
import { Preview } from "./preview.tsx";
import type { Studio } from "./studio.ts";

const CLIP = "overflow-hidden whitespace-nowrap text-ellipsis";

function Field({
  label,
  value,
  onChange,
  onKeyDown,
  handle,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onKeyDown: (event: KeyEvent) => void;
  readonly handle?: Ref<DirectHandle>;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-row items-center gap-2">
      <span className="shrink-0 text-subtle" style={{ width: "7ch" }}>
        {label}
      </span>
      <div
        className={`flex-1 min-w-0 px-2 bg-raised ${theme.radius.control}`}
        style={{ height: "1rem" }}
      >
        <TextArea
          {...(handle === undefined ? {} : { ref: handle })}
          className="h-full w-full text-ink"
          value={value}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}

/** The token list of one group, the selected token's colour field, its contrast pairs and the actions. */
function Editor({
  studio,
  hexField,
}: {
  readonly studio: Studio;
  readonly hexField: RefObject<DirectHandle | null>;
}): ReactElement | null {
  const { theme: chrome, config } = useEnvironment();
  const text = config.studio.text;
  const state = useStore(studio.state, (s) => s);
  const { draft, theme, selected } = state;
  if (draft === undefined || theme === undefined) return null;
  const row = FLAT[selected];
  const group = GROUPS.find((g) => g.id === row?.group) ?? GROUPS[0];
  const flagged = warned(theme);
  const pairs = row === undefined ? [] : pairsOf(theme, row.role);
  const nudgeKeys = (event: KeyEvent): void => {
    const act = (run: () => void): void => {
      event.preventDefault();
      run();
    };
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      return act(() => studio.move(event.key === "ArrowUp" ? -1 : 1));
    }
    if (event.key === "Enter") return act(() => studio.commitHex());
    if (event.key === "PageUp") return act(() => studio.nudge("lighten"));
    if (event.key === "PageDown") return act(() => studio.nudge("darken"));
    if (matchesChord(event, "ctrl+arrowleft")) return act(() => studio.nudge("hueDown"));
    if (matchesChord(event, "ctrl+arrowright")) return act(() => studio.nudge("hueUp"));
    if (matchesChord(event, "ctrl+r")) return act(() => studio.reset());
    if (matchesChord(event, "ctrl+s")) return act(() => studio.save());
    if (event.key === "Escape") act(() => studio.close());
  };
  const submit = (run: () => void) => (event: KeyEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      run();
    } else if (event.key === "Escape") studio.close();
  };
  return (
    <Refocus.Provider value={() => hexField.current?.focus()}>
      <div className="flex flex-col gap-1 min-w-0" style={{ flexBasis: "44ch", flexGrow: 1 }}>
        <span className={`text-subtle ${CLIP}`}>
          {fill(text.baseLabel, { base: draft.extends ?? draft.name })}
        </span>
        <div className="flex flex-row flex-wrap gap-1">
          {GROUPS.map((g) => (
            <span
              key={g.id}
              tabIndex={-1} // out of the focus order, or the dialog opens on a tab instead of the colour field
              className={`px-1 ${chrome.radius.control} ${g.id === group?.id ? "bg-selected text-accent font-semibold" : "text-subtle"}`}
              onClick={() => studio.select(FLAT.findIndex((e) => e.group === g.id))}
            >
              {text[g.title]}
            </span>
          ))}
        </div>
        <div className="flex flex-col">
          {group?.entries.map((entry) => {
            const index = FLAT.findIndex(
              (e) => e.group === group.id && e.role === entry.role && e.note === entry.note,
            );
            const on = index === selected;
            const set = draft.edits[entry.role] !== undefined;
            return (
              <div
                key={`${entry.role}:${entry.note ?? ""}`}
                tabIndex={-1}
                className={`flex flex-row gap-2 px-1 ${on ? "bg-selected" : ""} ${chrome.radius.control}`}
                onClick={() => studio.select(index)}
              >
                <span className="text-accent">{on ? chrome.icons.prompt : " "}</span>
                <span className="text-ink" style={{ width: "11ch" }}>
                  {entry.role}
                </span>
                <span className={`flex-1 min-w-0 text-subtle ${CLIP}`}>
                  {entry.note === undefined
                    ? set
                      ? text.editedNote
                      : text.derivedNote
                    : text[entry.note]}
                </span>
                <span className="text-ink">{theme.colors[entry.role]}</span>
                <span className={flagged.has(entry.role) ? "text-warning" : "text-accent"}>
                  {flagged.has(entry.role) ? text.warnMark : set ? text.editedMark : " "}
                </span>
              </div>
            );
          })}
        </div>
        <Field
          label={text.colourLabel}
          value={state.hex}
          onChange={(value) => studio.typeHex(value)}
          onKeyDown={nudgeKeys}
          handle={hexField}
        />
        {!state.hexValid && (
          <span className="text-danger">{fill(text.invalidColour, { value: state.hex })}</span>
        )}
        <div className="flex flex-row flex-wrap gap-1">
          <Button onClick={() => studio.nudge("lighten")}>{text.lighten}</Button>
          <Button onClick={() => studio.nudge("darken")}>{text.darken}</Button>
          <Button onClick={() => studio.nudge("hueDown")}>{text.hueDown}</Button>
          <Button onClick={() => studio.nudge("hueUp")}>{text.hueUp}</Button>
          <Button onClick={() => studio.reset()}>{text.reset}</Button>
        </div>
        <div className="flex flex-col">
          {pairs.length === 0 && <span className="text-subtle">{text.noPairs}</span>}
          {pairs.map((pair) => (
            <span
              key={`${pair.text}:${pair.ground}`}
              className={pair.ratio < MINIMUM_TEXT_CONTRAST ? "text-warning" : "text-subtle"}
            >
              {`${pair.ratio < MINIMUM_TEXT_CONTRAST ? text.warnMark : " "} ${fill(text.pairLine, {
                text: pair.text,
                ground: pair.ground,
                ratio: pair.ratio.toFixed(2),
              })}`}
            </span>
          ))}
        </div>
        <Field
          label={text.nameLabel}
          value={draft.name}
          onChange={(name) => studio.setName(name)}
          onKeyDown={submit(() => studio.save())}
        />
        <Field
          label={text.fileLabel}
          value={state.file}
          onChange={(file) => studio.setFile(file)}
          onKeyDown={submit(() => studio.exportFile())}
        />
        <div className="flex flex-row flex-wrap gap-1">
          <Button onClick={() => studio.derive()}>{text.derive}</Button>
          <Button onClick={() => studio.flipScheme()}>
            {fill(text.scheme, {
              scheme: theme.scheme === "dark" ? text.schemeDark : text.schemeLight,
            })}
          </Button>
          <Button onClick={() => studio.exportFile()}>{text.export}</Button>
          <Button onClick={() => studio.importFile()}>{text.import}</Button>
          <Button kind="primary" onClick={() => studio.save()}>
            {text.save}
          </Button>
          <Button kind="danger" onClick={() => studio.remove()}>
            {state.confirmRemove ? text.confirmRemove : text.remove}
          </Button>
          <Button onClick={() => studio.close()}>{text.close}</Button>
        </div>
      </div>
    </Refocus.Provider>
  );
}

/** The theme studio: the token editor beside (or above) a live preview of the draft. */
export function StudioView({ studio }: { readonly studio: Studio }): ReactElement | null {
  const { theme: chrome, config } = useEnvironment();
  const { columns: cells, rows } = useRenderContext().viewport;
  const state = useStore(studio.state, (s) => s);
  const hexField = useRef<DirectHandle>(null);
  if (!state.open) return null;
  const text = config.studio.text;
  const width = Math.min(config.studio.width, cells - 4);
  const side = width >= config.studio.stackBelow;
  const count = state.theme === undefined ? 0 : failing(state.theme);
  const row = FLAT[state.selected];
  return (
    <ModalOverlay isOpen initialFocus={hexField} onOpenChange={(next) => !next && studio.close()}>
      <Modal className={`bg-surface border border-border ${chrome.radius.dialog}`}>
        <Dialog
          aria-label={text.title}
          className={`flex flex-col gap-1 px-3 py-1 ${chrome.typography.body}`}
          style={{ width: `${width}ch` }}
        >
          <div className="flex flex-row gap-2 items-center">
            <span
              className={`flex-1 ${chrome.typography.title} ${chrome.typography.strong} text-ink`}
            >
              {text.title}
            </span>
            <span className={count === 0 ? "text-success" : "text-warning"}>
              {count === 0 ? text.contrastOk : fill(text.contrastCount, { n: count })}
            </span>
          </div>
          <div
            className={`flex ${side ? "flex-row" : "flex-col"} gap-2 overflow-y-auto`}
            style={{ maxHeight: `${Math.max(6, rows - 8)}rem` }}
          >
            <Editor studio={studio} hexField={hexField} />
            {state.theme !== undefined && (
              <div
                className="flex flex-col gap-1 min-w-0"
                style={{ flexBasis: "44ch", flexGrow: 1 }}
              >
                <span className={`${chrome.typography.strong} text-accent`}>
                  {text.previewTitle}
                </span>
                <Preview theme={state.theme} selected={row?.role ?? "canvas"} />
              </div>
            )}
          </div>
          {state.notice !== undefined && (
            <span className={state.notice.ok ? "text-success" : "text-danger"}>
              {state.notice.text}
            </span>
          )}
          {text.hint !== "" && <KeyHints hints={text.hint} />}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** The Appearance tab's entry into the studio. */
export function StudioButton({ studio }: { readonly studio: Studio }): ReactElement {
  const { config } = useEnvironment();
  return (
    <div className="flex flex-row px-2">
      <Button onClick={() => studio.open()}>{config.studio.text.title}</Button>
    </div>
  );
}
