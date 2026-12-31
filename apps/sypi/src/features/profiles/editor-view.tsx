import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "@synthryn/sytui";
import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import { keyActions } from "./editor-keys.ts";
import type { EditorPage } from "./editor-page.ts";
import { isExportPreview } from "./editor-state.ts";
import { packTools, profileTools } from "./editor-tools.ts";
import { type Target } from "./editor-rows.ts";
import { RowLine } from "./editor-row-line.tsx";
import { HintLine } from "../hint-line.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { Button, IconButton } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { ControlHeight } from "../../ui/control-size.ts";
import { gap, px } from "../../ui/space.ts";
import { Card, Chip } from "../../ui/surfaces.tsx";
import { Tabs } from "./tabs.tsx";
import { SourcesSheet } from "./sources-view.tsx";
import { ExportPanel } from "./transfer-view.tsx";
import { ImportSheet } from "../onboarding/import-sheet.tsx";
import { StarterChoices, StarterOfferSheet } from "./starter-view.tsx";
import { FieldFrame, fieldInk } from "../../ui/text-box.tsx";

interface KeyEvent {
  readonly key: string;
  readonly shortcutKey?: string;
  readonly text?: string | null;
  readonly target?: unknown;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

const Plain = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className: string;
}): ReactElement => <div className={`flex flex-col ${className}`}>{children}</div>;

const PLACEHOLDER: Readonly<Record<string, keyof ProfileEditorConfig>> = {
  name: "namePlaceholder",
  instructions: "instructionsPlaceholder",
  skills: "skillsPlaceholder",
  new: "newPlaceholder",
  copy: "copyPlaceholder",
  import: "importPlaceholder",
  scan: "scanPlaceholder",
  follow: "followPlaceholder",
  package: "packagePlaceholder",
  context: "valuePlaceholder",
};
const placeholder = (target: Target, text: ProfileEditorConfig): string =>
  String(text[PLACEHOLDER[target.split(":")[0] ?? ""] ?? "valuePlaceholder"]);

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
      page.escape();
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
      page.state.set((s) => ({
        ...s,
        confirmDelete: undefined,
        notice: undefined,
      }));
    } else if (actions[event.shortcutKey ?? event.key] !== undefined) {
      consume();
      void actions[event.shortcutKey ?? event.key]?.();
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

  const { columns, rows: windowRows } = useRenderContext().viewport;
  const metrics = useMetrics();
  // A short window keeps the footer's buttons one row tall, as its docked cards do.
  const short = windowRows < config.ask.compactBelowRows;
  const pad = px(metrics.page);
  // A phone has no width for ten words in one row: the secondary actions take rows of icon and label.
  const tools = profileTools(page, text);
  const room = Math.max(1, columns - 2 * metrics.page);
  const toolLines = packTools(tools, room);
  const busy = (id: string): boolean => id === "profile-export" && state.exporting;
  const showHints = !typing && state.preview === undefined;
  const keyField = (
    <TextArea
      data-testid={typing ? "profile-editor-input" : "profile-editor-keys"}
      ref={field}
      autoFocus
      className={() => `h-full w-full ${fieldInk(state.input?.text ?? "")}`}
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
  // While a profile is made the one shown is still the old one: nothing may act on it.
  const act = (run: () => unknown) => ({
    disabled: state.creating,
    onPress: press(run),
  });
  const secondary: readonly (readonly [string, string, () => unknown])[] = [
    ["profile-new", text.newLabel, () => page.startInput("new")],
    ["profile-copy", text.copyLabel, () => page.startInput("copy")],
    ["profile-export", text.exportLabel, () => page.startExport()],
    ["profile-import", text.importLabel, () => page.startInput("import")],
    ["profile-scan", text.scanLabel, () => page.startInput("scan")],
  ];
  const edits: readonly (readonly [string, string, () => unknown])[] = [
    ["profile-save", text.saveLabel, () => page.save()],
    ["profile-discard", text.discardLabel, () => page.discard()],
  ];
  // Where every other page puts it: at the end of the header row, out of the tab order so the field keeps focus.
  const closeButton = (
    <IconButton
      testId="profile-close"
      icon="close"
      variant="quiet"
      size="compact"
      tabStop={false}
      label={text.closeLabel}
      onPress={() => page.close()}
    />
  );
  return (
    <Refocus.Provider value={refocus}>
      <div
        className={`flex flex-col flex-1 min-h-0 ${theme.typography.body}`}
        onKeyDown={onPageKey}
      >
        <div
          className={`flex flex-row items-center ${gap(2)} ${pad} ${metrics.tight ? "" : "pt-row-1"}`}
        >
          <Tabs current="runtime" onSelect={(tab) => tab === "client" && onClient()} />
          <div className="flex-1" />
          {closeButton}
        </div>
        <div className={`flex flex-row items-center ${gap(2)} ${pad}`}>
          <FieldFrame
            bordered
            hidden={!typing}
            className={`flex flex-1 min-w-0 flex-col justify-center ${typing ? "h-field-height" : "h-[1rem]"}`}
          >
            <div style={{ height: "1rem" }}>{keyField}</div>
          </FieldFrame>
        </div>
        {state.input?.target === "new" && (
          <div className={pad}>
            <StarterChoices page={page} chosen={state.input.starter} onPick={refocus} />
          </div>
        )}
        {!metrics.touch && (
          <div className={`flex flex-row flex-wrap items-center gap-x-col-1 ${pad} pb-row-1`}>
            {secondary.map(([id, label, run]) => (
              <Button
                key={id}
                testId={id}
                size="compact"
                variant="quiet"
                label={label}
                pending={busy(id)}
                disabled={state.creating}
                onPress={press(run)}
              />
            ))}
          </div>
        )}
        <div className={`flex flex-col ${pad} ${metrics.tight ? "" : "pb-row-1"}`}>
          {state.profiles.length === 0 && state.status === "ready" && (
            <span className="text-subtle">{text.noProfiles}</span>
          )}
          {state.profiles.map((profile) => {
            const selected = profile.id === state.selected;
            const dirty = state.drafts[profile.id]?.dirty === true;
            return (
              <ListRow
                key={profile.id}
                plain="inset"
                title={state.drafts[profile.id]?.name ?? profile.name}
                testId={`profile-row-${testIdKey(profile.name)}`}
                selected={selected}
                reveal={false}
                tabStop={false}
                onPressStart={() => {
                  void page.select(profile.id);
                  refocus();
                }}
                onPress={refocus}
              >
                <span className="text-primary">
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
              </ListRow>
            );
          })}
        </div>
        {state.preview?.kind === "sources" ? (
          <SourcesSheet page={page} sheet={state.preview} />
        ) : isExportPreview(state.preview) ? (
          <ExportPanel page={page} preview={state.preview} />
        ) : (
          <div className={`flex flex-col flex-1 min-h-0 ${pad}`}>
            {/* A listed profile whose draft is opening or refused is not "no profiles": the notice explains. */}
            {draft === undefined && state.profiles.length === 0 && (
              <span className="text-subtle">{text.noProfiles}</span>
            )}
            <Frame className="flex-1 min-h-0">
              <div
                className="flex flex-col flex-1 min-h-0 overflow-y-auto"
                style={{ maxHeight: `${text.visibleRows}rem` }}
              >
                {rows.map((row, at) => (
                  <RowLine
                    key={row.id}
                    page={page}
                    row={row}
                    index={at}
                    selected={state.focus === "rows" && at === state.row}
                    refocus={refocus}
                  />
                ))}
              </div>
            </Frame>
          </div>
        )}
        {state.preview?.kind === "starter" && (
          <StarterOfferSheet page={page} offer={state.preview.offer} notice={state.notice} />
        )}
        {state.preview?.kind === "import" && (
          <ImportSheet
            view={state.preview.view}
            text={{
              title: text.importTitle,
              nothing: text.nothingCommitted,
              taken: text.mappedHeading,
              left: text.unsupportedHeading,
              references: text.secretsHeading,
              servers: text.serversHeading,
              confirm: text.confirmImport,
              cancel: text.cancelImport,
            }}
            testId="profile-transfer"
            notice={state.notice}
            busy={state.creating}
            onConfirm={() => page.confirmImport()}
            onCancel={() => page.closePreview()}
          />
        )}
        {state.notice !== undefined && state.notice !== "" && (
          <span className={`${pad} text-warning break-words`}>{state.notice}</span>
        )}
        {/* Air from the card above and the buttons below. */}
        {showHints && (
          <div className={`flex flex-col ${pad} ${metrics.tight ? "" : "py-row-1"}`}>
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
              disabled={state.creating}
              onPress={press(() => page.use())}
            />
            <div className={`flex flex-row ${gap(1)}`}>
              {edits.map(([id, label, run]) => (
                <Button key={id} testId={id} className="grow" label={label} {...act(run)} />
              ))}
            </div>
            {/* Words, not bare glyphs: a touch window has no hover to name an icon. Two to a row when the words fit. */}
            {toolLines.map((line) => (
              <div key={line.map(([id]) => id).join()} className={`flex flex-row ${gap(1)}`}>
                {line.map(([id, label, icon, run, variant]) => (
                  <Button
                    key={id}
                    testId={id}
                    icon={icon}
                    iconOnly={false}
                    className="grow"
                    {...(variant === undefined ? {} : { variant })}
                    label={label}
                    pending={busy(id)}
                    disabled={state.creating}
                    onPress={press(run)}
                  />
                ))}
              </div>
            ))}
          </div>
        ) : (
          <ControlHeight value={short ? "compact" : undefined}>
            <div className={`flex flex-row items-center ${gap(1)} ${pad}`}>
              <Button
                testId="profile-use"
                variant="primary"
                label={text.useLabel}
                disabled={state.creating}
                onPress={press(() => page.use())}
              />
              {edits.map(([id, label, run]) => (
                <Button key={id} testId={id} label={label} {...act(run)} />
              ))}
              <div className="flex-1" />
              <Button
                testId="profile-delete"
                variant="destructive"
                label={text.deleteLabel}
                disabled={state.creating}
                onPress={press(() => page.requestDelete())}
              />
            </div>
          </ControlHeight>
        )}
      </div>
    </Refocus.Provider>
  );
}
