import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import type { EditorPage } from "./editor-page.ts";
import { useRowWindow } from "./editor-window.ts";
import { linkText, type Row, type Target } from "./editor-rows.ts";
import { HintLine } from "../hint-line.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { Button, IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap, px } from "../../ui/space.ts";
import type { IconId } from "../../theme/tokens.ts";
import { Card, Chip } from "../../ui/surfaces.tsx";
import { Tabs } from "./tabs.tsx";
import { SourcesSheet } from "./sources-view.tsx";
import { PreviewPanel } from "./transfer-view.tsx";
import { StarterChoices, StarterOfferPanel } from "./starter-view.tsx";
import { fieldInk } from "../../ui/text-box.tsx";

interface KeyEvent {
  readonly key: string;
  readonly text?: string | null;
  readonly target?: unknown;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** Rows of the field's box: its text row between the top and bottom border. */
const FIELD_ROWS = 3;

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
}: {
  readonly page: EditorPage;
  readonly row: Row;
  readonly index: number;
  readonly selected: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.profileEditor;
  const { columns } = useRenderContext().viewport;
  return (
    <div
      data-testid={`profile-editor-row-${testIdKey(row.id)}`}
      className={`flex flex-row gap-2 ${columns < config.responsive.narrowColumns ? "" : "px-2"} ${selected ? "bg-selected" : ""} rounded-row`}
      // A pointer handler, not `onClick`: a press that is no click target never takes focus off the page's field.
      onPointerDown={() => page.selectRow(index)}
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
    } else if (
      typing &&
      state.input?.target === "new" &&
      event.modifiers.length === 0 &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      consume();
      page.moveStarter(event.key === "ArrowDown" ? 1 : -1);
    } else if (typing || event.modifiers.length > 0) return;
    else if (state.confirmDelete !== undefined && event.key !== "Delete") {
      consume();
      page.state.set((s) => ({ ...s, confirmDelete: undefined, notice: undefined }));
    } else if (actions[event.key] !== undefined) {
      consume();
      void actions[event.key]?.();
    }
  };

  // A press hands focus to the button a frame before `refocus` returns it: text typed in that gap
  // reaches the page from the button and belongs to the open field.
  const onPageKey = (event: KeyEvent): void => {
    if (!typing || event.target === field.current || event.modifiers.length > 0) return;
    if (typeof event.text !== "string" || event.text === "") return;
    event.preventDefault();
    event.stopPropagation();
    page.setInput(`${page.state.get().input?.text ?? ""}${event.text}`);
  };

  const { rows: screenRows, columns } = useRenderContext().viewport;
  const metrics = useMetrics();
  const pad = px(metrics.page);
  // A phone stacks Use, then Save and Discard, then three rows of two buttons for the rest, a row
  // of gap between each; a wide window has one line of regular buttons and a toolbar of the secondary actions.
  const footer = metrics.touch ? 5 * metrics.buttonRows + 4 : 3 + 2 + 2;
  const showHints = !typing && state.preview === undefined;
  const hintLines = showHints && columns >= config.responsive.narrowColumns ? 1 : 0;
  const wrapped = (w: string): number =>
    Math.max(1, Math.ceil(w.length / Math.max(1, columns - 2 * metrics.page)));
  // The starter choices stand under the field while a new profile is named: padding, heading, one line each, hint.
  const starters =
    state.input?.target === "new" ? 3 + page.starters().length + wrapped(text.startHint) - 1 : 0;
  const chrome =
    FIELD_ROWS +
    (state.notice ? wrapped(state.notice) : 0) +
    starters +
    (metrics.touch ? 5 : 2) + // app header and status bar, measured
    metrics.buttonRows +
    state.profiles.length +
    (columns < config.layout.compactHeaderColumns ? 1 : 3) +
    footer +
    hintLines;
  const shown = Math.max(1, Math.min(text.visibleRows, screenRows - chrome));
  const { start, onWheel } = useRowWindow(rows.length, shown, state.row, (row) =>
    page.selectRow(row),
  );
  const keyField = (
    <TextArea
      data-testid={typing ? "profile-editor-input" : "profile-editor-keys"}
      ref={field}
      autoFocus
      className={`h-full w-full ${fieldInk(state.input?.text ?? "")}`}
      placeholder={
        state.input === undefined ? text.keysPlaceholder : placeholder(state.input.target, text)
      }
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
  const secondary: readonly (readonly [string, string, () => unknown])[] = [
    ["profile-new", text.newLabel, () => page.startInput("new")],
    ["profile-copy", text.copyLabel, () => page.startInput("copy")],
    ["profile-export", text.exportLabel, () => page.startExport()],
    ["profile-import", text.importLabel, () => page.startInput("import")],
    ["profile-scan", text.scanLabel, () => page.openSources()],
  ];
  const edits: readonly (readonly [string, string, () => unknown])[] = [
    ["profile-save", text.saveLabel, () => page.save()],
    ["profile-discard", text.discardLabel, () => page.discard()],
  ];
  // Where the other pages put it: after the field, out of the tab order so the field keeps focus.
  const closeButton = (
    <IconButton
      testId="profile-close"
      icon="close"
      variant="quiet"
      size="compact"
      tabStop={false}
      shortcut="Esc"
      label={text.closeLabel}
      onPress={() => page.close()}
    />
  );
  // A phone has no width for ten words in one row: the secondary actions take two rows of icon and label.
  const tools: readonly (readonly [string, string, IconId, () => unknown, "destructive"?])[] = [
    ["profile-new", text.newLabel, "plus", () => page.startInput("new")],
    ["profile-copy", text.copyLabel, "copy", () => page.startInput("copy")],
    ["profile-import", text.importLabel, "open", () => page.startInput("import")],
    ["profile-export", text.exportLabel, "eye", () => page.startExport()],
    ["profile-scan", text.scanLabel, "search", () => page.openSources()],
    ["profile-delete", text.deleteLabel, "trash", () => page.requestDelete(), "destructive"],
  ];
  return (
    <Refocus.Provider value={refocus}>
      <div
        className={`flex flex-col flex-1 min-h-0 ${theme.typography.body}`}
        onKeyDown={onPageKey}
      >
        <div className={`flex flex-row items-center ${gap(2)} ${pad}`}>
          <Tabs current="runtime" onSelect={(tab) => tab === "client" && onClient()} />
        </div>
        {/* One field for keys and for typing, laid out the same either way and never remounted. */}
        <div className={`flex flex-row items-center ${gap(2)} ${pad}`}>
          <div className="flex flex-1 min-w-0 flex-col justify-center border border-border bg-surface px-field-x focus-within:ring-2 focus-within:ring-ring rounded-field h-field-height">
            <div style={{ height: "1rem" }}>{keyField}</div>
          </div>
          {closeButton}
        </div>
        {state.input?.target === "new" && (
          <div className={pad}>
            <StarterChoices page={page} chosen={state.input.starter} onPick={refocus} />
          </div>
        )}
        {!metrics.touch && (
          <div className={`flex flex-row items-center ${gap(1)} ${pad} pb-row-1`}>
            {secondary.map(([id, label, run]) => (
              <Button
                key={id}
                testId={id}
                size="compact"
                variant="quiet"
                label={label}
                onPress={press(run)}
              />
            ))}
          </div>
        )}
        <div className={`flex flex-col ${pad}`}>
          {state.profiles.length === 0 && state.status === "ready" && (
            <span className="text-subtle">{text.noProfiles}</span>
          )}
          {state.profiles.map((profile) => {
            const selected = profile.id === state.selected;
            const dirty = state.drafts[profile.id]?.dirty === true;
            return (
              <div
                key={profile.id}
                data-testid={`profile-row-${testIdKey(profile.name)}`}
                className={`flex flex-row items-center gap-2 px-2 ${selected ? "bg-selected" : ""} rounded-row`}
                onPointerDown={() => void page.select(profile.id)}
              >
                <span className="text-accent">
                  {selected && state.focus === "profiles" ? theme.icons.prompt : " "}
                </span>
                <span className={`${theme.typography.strong} text-ink flex-1 truncate`}>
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
        ) : state.preview?.kind === "starter" ? (
          <StarterOfferPanel page={page} offer={state.preview.offer} />
        ) : state.preview !== undefined ? (
          <PreviewPanel page={page} preview={state.preview} />
        ) : (
          <div className={`flex flex-col flex-1 min-h-0 ${pad}`} onWheel={onWheel}>
            {draft === undefined && <span className="text-subtle">{text.noProfiles}</span>}
            <Frame>
              {rows.slice(start, start + shown).map((row, at) => (
                <RowLine
                  key={row.id}
                  page={page}
                  row={row}
                  index={start + at}
                  selected={state.focus === "rows" && start + at === state.row}
                />
              ))}
            </Frame>
          </div>
        )}
        {state.notice !== undefined && state.notice !== "" && (
          <span className={`${pad} text-warning break-words`}>{state.notice}</span>
        )}
        {showHints && (
          <div className={`flex flex-col ${pad}`}>
            <HintLine hints={text.hints} align="text-left" />
          </div>
        )}
        {metrics.touch ? (
          <div className={`flex flex-col ${gap(1)} ${pad}`}>
            <Button
              testId="profile-use"
              variant="primary"
              className="w-full"
              label={text.useLabel}
              onPress={press(() => page.use())}
            />
            <div className={`flex flex-row ${gap(1)}`}>
              {edits.map(([id, label, run]) => (
                <Button key={id} testId={id} className="grow" label={label} onPress={press(run)} />
              ))}
            </div>
            {/* Words, not bare glyphs: a touch window has no hover to name an icon. Two to a row, so the words fit. */}
            {[tools.slice(0, 2), tools.slice(2, 4), tools.slice(4)].map((line) => (
              <div key={line.map(([id]) => id).join()} className={`flex flex-row ${gap(1)}`}>
                {line.map(([id, label, icon, run, variant]) => (
                  <Button
                    key={id}
                    testId={id}
                    icon={icon}
                    iconOnly={false}
                    className="grow basis-0"
                    {...(variant === undefined ? {} : { variant })}
                    label={label}
                    onPress={press(run)}
                  />
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div className={`flex flex-row items-center ${gap(1)} ${pad}`}>
            <Button
              testId="profile-use"
              variant="primary"
              label={text.useLabel}
              onPress={press(() => page.use())}
            />
            {edits.map(([id, label, run]) => (
              <Button key={id} testId={id} label={label} onPress={press(run)} />
            ))}
            <div className="flex-1" />
            <Button
              testId="profile-delete"
              variant="destructive"
              label={text.deleteLabel}
              onPress={press(() => page.requestDelete())}
            />
          </div>
        )}
      </div>
    </Refocus.Provider>
  );
}
