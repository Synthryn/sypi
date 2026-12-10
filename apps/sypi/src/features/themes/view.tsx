import { useRef, type ReactElement, type RefObject } from "react";
import { useRenderContext, type DirectHandle, type KeyboardEvent as KeyEvent } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MINIMUM_TEXT_CONTRAST } from "../../theme/derive.ts";
import { matchesChord } from "../composer/model.ts";
import { HintLine } from "../hint-line.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { Button } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { Capped } from "../../ui/rounded.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { gapY } from "../../ui/space.ts";
import { FLAT, GROUPS, failing, pairsOf, warned } from "./model.ts";
import { Actions, Field, GroupTabs } from "./parts.tsx";
import { Preview } from "./preview.tsx";
import { isBuiltinTheme, type Studio } from "./studio.ts";
import { fill } from "../../text/template.ts";

const CLIP = "overflow-hidden whitespace-nowrap text-ellipsis";

/** The token list of one group, the selected token's colour field, its contrast pairs and the actions. */
function Editor({
  studio,
  hexField,
}: {
  readonly studio: Studio;
  readonly hexField: RefObject<DirectHandle | null>;
}): ReactElement | null {
  const { theme: chrome, config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const split = columns < config.responsive.narrowColumns;
  // The field fits the editor column (the sheet less the preview beside it), less its label and padding.
  const sheet = sheetWidth(columns, config);
  const column = sheet >= config.studio.stackBelow ? sheet - PREVIEW_COLUMNS - 6 : sheet - 4;
  const fileFit = Math.max(16, column - 17);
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
      <div
        className={`flex flex-col ${gapY(1)} min-w-0`}
        style={{ flexBasis: `${PREVIEW_COLUMNS}ch`, flexGrow: 1 }}
      >
        <GroupTabs studio={studio} current={group?.id ?? ""} split={split} />
        <div className="flex flex-col">
          {group?.entries.map((entry) => {
            const index = FLAT.findIndex(
              (e) => e.group === group.id && e.role === entry.role && e.note === entry.note,
            );
            const on = index === selected;
            const set = draft.edits[entry.role] !== undefined;
            return (
              <Capped
                key={`${entry.role}:${entry.note ?? ""}`}
                tabIndex={-1}
                data-testid={`themes-role-${index}`}
                fill={on ? "bg-selected" : ""}
                radius="rounded-row"
                pad="px-1"
                capPad="px-0"
                className="flex flex-row gap-2"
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
              </Capped>
            );
          })}
        </div>
        <Field
          label={text.colourLabel}
          value={state.hex}
          onChange={(value) => studio.typeHex(value)}
          onKeyDown={nudgeKeys}
          handle={hexField}
          autoFocus
        />
        {!state.hexValid && (
          <span className="text-danger">{fill(text.invalidColour, { value: state.hex })}</span>
        )}
        <Actions
          label={text.colourLabel}
          split={split}
          rows={[
            [
              <Button
                key="l"
                size="compact"
                label={text.lighten}
                onPress={() => studio.nudge("lighten")}
              />,
              <Button
                key="d"
                size="compact"
                label={text.darken}
                onPress={() => studio.nudge("darken")}
              />,
              <Button
                key="h"
                size="compact"
                label={text.hueDown}
                onPress={() => studio.nudge("hueDown")}
              />,
            ],
            [
              <Button
                key="u"
                size="compact"
                label={text.hueUp}
                onPress={() => studio.nudge("hueUp")}
              />,
              <Button key="r" size="compact" label={text.reset} onPress={() => studio.reset()} />,
            ],
          ]}
        />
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
          fit={fileFit}
          onChange={(file) => studio.setFile(file)}
          onKeyDown={submit(() => studio.exportFile())}
        />
        <Actions
          label={text.title}
          split={split}
          rows={[
            [
              <Button key="a" size="compact" label={text.derive} onPress={() => studio.derive()} />,
              <Button
                key="s"
                size="compact"
                label={fill(text.scheme, {
                  scheme: theme.scheme === "dark" ? text.schemeDark : text.schemeLight,
                })}
                onPress={() => studio.flipScheme()}
              />,
            ],
            [
              <Button
                key="e"
                size="compact"
                label={text.export}
                onPress={() => studio.exportFile()}
              />,
              <Button
                key="i"
                size="compact"
                label={text.import}
                onPress={() => studio.importFile()}
              />,
            ],
          ]}
        />
      </div>
    </Refocus.Provider>
  );
}

const PREVIEW_COLUMNS = 44;

/** A phone-width window gets the whole width: a sheet inset by two columns wastes a fifth of it. */
function sheetWidth(cells: number, config: ReturnType<typeof useEnvironment>["config"]): number {
  return cells < config.responsive.narrowColumns ? cells : Math.min(config.studio.width, cells - 4);
}

/** The theme studio: the token editor beside (or above) a live preview of the draft. */
export function StudioView({ studio }: { readonly studio: Studio }): ReactElement | null {
  const { theme: chrome, config } = useEnvironment();
  const { columns: cells } = useRenderContext().viewport;
  const state = useStore(studio.state, (s) => s);
  const hexField = useRef<DirectHandle>(null);
  if (!state.open) return null;
  const text = config.studio.text;
  const width = sheetWidth(cells, config);
  const side = width >= config.studio.stackBelow;
  const count = state.theme === undefined ? 0 : failing(state.theme);
  const reset =
    state.draft !== undefined && isBuiltinTheme(state.draft.id) && state.saved.has(state.draft.id);
  const removeLabel = reset
    ? state.confirmRemove
      ? text.confirmReset
      : text.resetBuiltin
    : state.confirmRemove
      ? text.confirmRemove
      : text.remove;
  const row = FLAT[state.selected];
  return (
    <ModalSheet
      label={text.title}
      title={text.title}
      onClose={() => studio.close()}
      width={width}
      footer={
        <>
          {state.notice !== undefined && (
            <span
              className={`w-full ${chrome.typography.footnote} ${state.notice.ok ? "text-success" : "text-danger"}`}
            >
              {state.notice.text}
            </span>
          )}
          <Button label={text.duplicate} onPress={() => studio.duplicate()} />
          <Button variant="destructive" label={removeLabel} onPress={() => studio.remove()} />
          <Button variant="primary" label={text.save} onPress={() => studio.save()} />
        </>
      }
    >
      <div className="flex flex-col pb-row-1">
        {state.draft?.basedOn !== undefined && (
          <span className={`text-subtle ${CLIP}`}>
            {fill(text.baseLabel, { base: state.draft.basedOn })}
          </span>
        )}
        <span className={`${count === 0 ? "text-success" : "text-warning"} ${CLIP}`}>
          {count === 0 ? text.contrastOk : fill(text.contrastCount, { n: count })}
        </span>
      </div>
      <div className={`flex ${side ? "flex-row" : "flex-col"} gap-2`}>
        <Editor studio={studio} hexField={hexField} />
        {state.theme !== undefined && (
          <div
            className={`flex flex-col ${gapY(1)} min-w-0`}
            style={{ flexBasis: `${PREVIEW_COLUMNS}ch`, flexGrow: 1 }}
          >
            <span className={`${chrome.typography.headline} text-ink`}>{text.previewTitle}</span>
            <Preview theme={state.theme} selected={row?.role ?? "canvas"} />
          </div>
        )}
      </div>
      <HintLine hints={text.hint} align="text-left" />
    </ModalSheet>
  );
}

/** The Appearance tab's entry into the studio. */
export function StudioButton({ studio }: { readonly studio: Studio }): ReactElement {
  const { config } = useEnvironment();
  return (
    <Card compact>
      <ListRow
        testId="themes-studio-open"
        icon="settings"
        title={config.studio.text.title}
        onPress={() => studio.open()}
      />
    </Card>
  );
}
