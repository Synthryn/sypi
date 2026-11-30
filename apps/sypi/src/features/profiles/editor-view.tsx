import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { EditorPage } from "./editor-model.ts";
import { linkText, type Row, type Target } from "./editor-rows.ts";
import { HintLine } from "../hint-line.tsx";
import { Refocus } from "../ui.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Card, Chip } from "../../ui/surfaces.tsx";
import { Tabs } from "./tabs.tsx";
import { SourcesSheet } from "./sources-view.tsx";
import { PreviewPanel } from "./transfer-view.tsx";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

const Plain = ({ children }: { readonly children: ReactNode }): ReactElement => <>{children}</>;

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
    o: () => page.openSources(),
    " ": () => page.toggleItem(),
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
      className={`flex flex-row gap-2 ${selected ? "bg-selected" : ""} ${theme.radius.control}`}
      onClick={() => {
        page.selectRow(index);
        onPick();
      }}
    >
      <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
      <span
        className="text-subtle shrink-0 truncate"
        style={{ width: `${Math.min(text.labelWidth, Math.floor(columns * 0.55))}ch` }}
      >
        {row.label}
      </span>
      <span className="text-ink flex-1 min-w-0 truncate">{row.value}</span>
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
    text.scanLabel,
    text.closeLabel,
  ];
  const metrics = useMetrics();
  const lines = Math.ceil(
    buttons.reduce((sum, label) => sum + label.length + 8, 0) / Math.max(1, columns),
  );
  // Compact buttons are a row each, a phone's are three; Use is the one regular button.
  const footer = lines * (metrics.touch ? 3 : 1) + (metrics.touch ? 0 : 2);
  const showHints = !typing && state.preview === undefined;
  const hintLines = showHints && columns >= config.responsive.narrowColumns ? 1 : 0;
  const chrome =
    1 +
    metrics.buttonRows +
    state.profiles.length +
    (columns < config.layout.compactHeaderColumns ? 1 : 3) +
    footer +
    hintLines;
  const shown = Math.max(1, Math.min(text.visibleRows, screenRows - chrome));
  // The window moves only when the selected row leaves it, so the list does not slide on every key.
  const top = useRef(0);
  top.current = Math.max(
    0,
    Math.min(top.current, state.row, rows.length - shown),
    state.row - shown + 1,
  );
  const start = top.current;
  const keyField = (
    <TextArea
      key={typing ? "input" : "keys"}
      ref={field}
      autoFocus
      className={`h-full w-full text-ink ${typing ? "" : "caret-surface"}`}
      placeholder={state.input === undefined ? "" : placeholder(state.input.target, text)}
      value={state.input?.text ?? ""}
      onChange={(value) => typing && page.setInput(value.replaceAll("\n", ""))}
      onKeyDown={onKeyDown}
    />
  );
  // A narrow terminal gives its cells to the rows, not to the card around them.
  const Frame = columns < config.layout.compactHeaderColumns ? Plain : Card;
  const press = (run: () => unknown) => (): void => {
    void run();
    refocus();
  };
  return (
    <Refocus.Provider value={refocus}>
      <div className={`flex flex-col flex-1 min-h-0 ${theme.typography.body}`}>
        <div className="flex flex-row items-center gap-2 px-2">
          <Tabs current="runtime" onSelect={(tab) => tab === "client" && onClient()} />
          {!typing && (
            <div className="flex-1" style={{ height: "1rem" }}>
              {keyField}
            </div>
          )}
        </div>
        {typing && (
          <div className="px-2 bg-surface">
            <div className={`px-2 bg-raised ${theme.radius.control}`} style={{ height: "1rem" }}>
              {keyField}
            </div>
          </div>
        )}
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
                className={`flex flex-row items-center gap-2 px-1 ${selected ? "bg-selected" : ""} ${theme.radius.control}`}
                onClick={press(() => page.select(profile.id))}
              >
                <span className="text-accent">
                  {selected && state.focus === "profiles" ? theme.icons.prompt : " "}
                </span>
                <span className={`${theme.typography.strong} text-ink flex-1`}>
                  {state.drafts[profile.id]?.name ?? profile.name}
                </span>
                {state.profiles.filter((p) => p.name === profile.name).length > 1 && (
                  <span className="text-subtle">{profile.id}</span>
                )}
                {dirty && <Chip tone="warning" text={text.dirtyMark} />}
                {profile.id === state.active && <Chip tone="success" text={text.activeMark} />}
              </div>
            );
          })}
        </div>
        {state.preview?.kind === "sources" ? (
          <SourcesSheet page={page} sheet={state.preview} />
        ) : state.preview !== undefined ? (
          <PreviewPanel page={page} preview={state.preview} />
        ) : (
          <div className="flex flex-col flex-1 min-h-0 px-2">
            {draft === undefined && <span className="text-subtle">{text.noProfiles}</span>}
            <Frame>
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
            </Frame>
          </div>
        )}
        {state.notice !== undefined && state.notice !== "" && (
          <span className="px-2 bg-surface text-warning break-words">{state.notice}</span>
        )}
        {showHints && (
          <div className="flex flex-col px-2">
            <HintLine hints={text.hints} align="text-left" />
          </div>
        )}
        <div className="flex flex-row flex-wrap items-center gap-x-2 px-2">
          <Button variant="primary" label={text.useLabel} onPress={press(() => page.use())} />
          <Button
            size="compact"
            label={text.newLabel}
            onPress={press(() => page.startInput("new"))}
          />
          <Button
            size="compact"
            label={text.copyLabel}
            onPress={press(() => page.startInput("copy"))}
          />
          <Button size="compact" label={text.saveLabel} onPress={press(() => page.save())} />
          <Button size="compact" label={text.discardLabel} onPress={press(() => page.discard())} />
          <Button
            size="compact"
            variant="destructive"
            label={text.deleteLabel}
            onPress={press(() => page.requestDelete())}
          />
          <Button
            size="compact"
            label={text.exportLabel}
            onPress={press(() => page.startExport())}
          />
          <Button
            size="compact"
            label={text.importLabel}
            onPress={press(() => page.startInput("import"))}
          />
          <Button size="compact" label={text.scanLabel} onPress={press(() => page.openSources())} />
          <IconButton
            icon="close"
            variant="quiet"
            label={text.closeLabel}
            onPress={() => page.close()}
          />
        </div>
      </div>
    </Refocus.Provider>
  );
}
