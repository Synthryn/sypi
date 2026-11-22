import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { EditorPage } from "./editor-model.ts";
import { linkText, type Row, type Target } from "./editor-rows.ts";
import { wrapRows } from "../page-shell.tsx";
import { Tabs } from "./tabs.tsx";
import { PreviewPanel } from "./transfer-view.tsx";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

const PLACEHOLDER: Readonly<Record<string, keyof ProfileEditorConfig>> = {
  name: "namePlaceholder",
  instructions: "instructionsPlaceholder",
  skills: "skillsPlaceholder",
  new: "newPlaceholder",
  copy: "copyPlaceholder",
  import: "importPlaceholder",
  follow: "followPlaceholder",
  package: "packagePlaceholder",
  context: "valuePlaceholder",
};
const placeholder = (target: Target, text: ProfileEditorConfig): string =>
  String(text[PLACEHOLDER[target.split(":")[0] ?? ""] ?? "valuePlaceholder"]);

/** The key a handler runs for: with focus on the page and no field open. */
function keyActions(page: EditorPage, onClient: () => void): Record<string, () => unknown> {
  return {
    ArrowDown: () => page.move(1),
    ArrowUp: () => page.move(-1),
    Tab: () => page.toggleFocus(),
    Enter: () => page.enter(),
    s: () => page.save(),
    x: () => page.discard(),
    n: () => page.startInput("new"),
    c: () => page.startInput("copy"),
    Delete: () => page.requestDelete(),
    e: () => page.startExport(),
    i: () => page.startInput("import"),
    f: () => page.link("follow"),
    z: () => page.link("freeze"),
    d: () => page.link("detach"),
    v: onClient,
  };
}

function RowLine({
  page,
  row,
  index,
  selected,
  onPick,
}: {
  readonly page: EditorPage;
  readonly row: Row;
  readonly index: number;
  readonly selected: boolean;
  /** Keyboard focus goes back to the page's field after a pointer press. */
  readonly onPick: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  const { columns } = useRenderContext().viewport;
  return (
    <div
      className={`flex flex-row gap-2 ${selected ? "bg-raised" : ""}`}
      onClick={() => {
        page.selectRow(index);
        onPick();
      }}
    >
      <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
      <span
        className="text-ink shrink-0"
        style={{ width: `${Math.min(text.labelWidth, Math.floor(columns / 3))}rem` }}
      >
        {row.label}
      </span>
      <span className="text-ink flex-1 truncate">{row.value}</span>
      {row.link !== undefined && row.kind !== "link" && (
        <span className="text-subtle">{linkText(row.link, text)}</span>
      )}
    </div>
  );
}

/** The runtime's profiles and the selected one's editable rows: the page's primary pane. */
export function RuntimeProfilesView({
  page,
  onClient,
}: {
  readonly page: EditorPage;
  readonly onClient: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  const state = useStore(page.state, (s) => s);
  const field = useRef<DirectHandle>(null);
  const typing = state.input !== undefined;
  useEffect(() => field.current?.focus(), [typing]);
  const draft = page.draft();
  const rows = page.rows();
  const actions = keyActions(page, onClient);
  const refocus = (): void => field.current?.focus();

  const onKeyDown = (event: KeyEvent): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "Escape") {
      consume();
      if (typing) page.cancelInput();
      else if (state.preview !== undefined) page.closePreview();
      else page.close();
    } else if (event.key === "Enter") {
      consume();
      if (typing) void page.commit();
      else void page.enter();
    } else if (typing || event.modifiers.length > 0) return;
    else if (state.confirmDelete !== undefined && event.key !== "Delete") {
      consume();
      page.state.set((s) => ({ ...s, confirmDelete: undefined, notice: undefined }));
    } else if (actions[event.key] !== undefined) {
      consume();
      void actions[event.key]?.();
    }
  };

  const { rows: screenRows, columns } = useRenderContext().viewport;
  // Tabs, field, the profiles, the notice and the footer's wrapped button lines take what they take.
  const buttons = [
    text.useLabel,
    text.newLabel,
    text.copyLabel,
    text.saveLabel,
    text.discardLabel,
    text.deleteLabel,
    text.exportLabel,
    text.importLabel,
    text.closeLabel,
  ];
  const footer = Math.ceil(
    buttons.reduce((sum, label) => sum + label.length + 6, 0) / Math.max(1, columns),
  );
  const showHints = !typing && state.preview === undefined;
  const hintRows = !showHints ? 0 : wrapRows(text.hints, columns - 2).length;
  const chrome = 2 + state.profiles.length + 1 + footer + hintRows;
  const shown = Math.max(1, Math.min(text.visibleRows, screenRows - chrome));
  const start = Math.max(0, Math.min(state.row - shown + 1, rows.length - shown));
  const button = `px-2 bg-raised text-ink ${theme.radius.control}`;
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex flex-row gap-2 px-2 bg-surface">
        <Tabs current="runtime" onSelect={(tab) => tab === "client" && onClient()} />
      </div>
      <div className="flex flex-row gap-2 px-2 bg-surface">
        <div className="flex-1" style={{ height: "1rem" }}>
          <TextArea
            key={typing ? "input" : "keys"}
            ref={field}
            autoFocus
            className="h-full w-full text-ink"
            placeholder={state.input === undefined ? "" : placeholder(state.input.target, text)}
            value={state.input?.text ?? ""}
            onChange={(value) => typing && page.setInput(value.replaceAll("\n", ""))}
            onKeyDown={onKeyDown}
          />
        </div>
      </div>
      <div className="flex flex-col px-2">
        {state.profiles.length === 0 && state.status === "ready" && (
          <span className="text-subtle">{text.noProfiles}</span>
        )}
        {state.profiles.map((profile) => {
          const selected = profile.id === state.selected;
          const dirty = state.drafts[profile.id]?.dirty === true;
          return (
            <div
              key={profile.id}
              className={`flex flex-row gap-2 ${selected ? "bg-raised" : ""}`}
              onClick={() => {
                void page.select(profile.id);
                refocus();
              }}
            >
              <span className="text-accent">
                {selected && state.focus === "profiles" ? theme.icons.prompt : " "}
              </span>
              <span
                className={`${theme.typography.strong} ${selected ? "text-accent" : "text-ink"} flex-1`}
              >
                {state.drafts[profile.id]?.name ?? profile.name}
              </span>
              {state.profiles.filter((p) => p.name === profile.name).length > 1 && (
                <span className="text-subtle">{profile.id}</span>
              )}
              {dirty && <span className="text-warning">{text.dirtyMark}</span>}
              {profile.id === state.active && (
                <span className="text-success">{text.activeMark}</span>
              )}
            </div>
          );
        })}
      </div>
      {state.preview !== undefined ? (
        <PreviewPanel page={page} preview={state.preview} />
      ) : (
        <div className="flex flex-col flex-1 min-h-0 px-2">
          {draft === undefined && <span className="text-subtle">{text.noProfiles}</span>}
          {rows.slice(start, start + shown).map((row, at) => (
            <RowLine
              key={row.id}
              page={page}
              onPick={refocus}
              row={row}
              index={start + at}
              selected={state.focus === "rows" && start + at === state.row}
            />
          ))}
        </div>
      )}
      {showHints && <span className="px-2 text-subtle break-words">{text.hints}</span>}
      <span className="px-2 bg-surface text-subtle break-words">{state.notice ?? ""}</span>
      <div className="flex flex-row flex-wrap gap-x-2 px-2 bg-surface">
        <button
          className={button}
          onClick={() => {
            void page.use();
            refocus();
          }}
        >
          {text.useLabel}
        </button>
        <button
          className={button}
          onClick={() => {
            page.startInput("new");
            refocus();
          }}
        >
          {text.newLabel}
        </button>
        <button
          className={button}
          onClick={() => {
            page.startInput("copy");
            refocus();
          }}
        >
          {text.copyLabel}
        </button>
        <button
          className={button}
          onClick={() => {
            void page.save();
            refocus();
          }}
        >
          {text.saveLabel}
        </button>
        <button
          className={button}
          onClick={() => {
            void page.discard();
            refocus();
          }}
        >
          {text.discardLabel}
        </button>
        <button
          className={button}
          onClick={() => {
            void page.requestDelete();
            refocus();
          }}
        >
          {text.deleteLabel}
        </button>
        <button
          className={button}
          onClick={() => {
            void page.startExport();
            refocus();
          }}
        >
          {text.exportLabel}
        </button>
        <button
          className={button}
          onClick={() => {
            page.startInput("import");
            refocus();
          }}
        >
          {text.importLabel}
        </button>
        <button className={button} onClick={() => page.close()}>
          {text.closeLabel}
        </button>
      </div>
    </div>
  );
}
