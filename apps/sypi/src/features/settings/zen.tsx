import { useEffect, useRef, useState, type ReactElement } from "react";
import { VirtualFeed, type DirectHandle, type VirtualFeedHandle } from "sytui";
import { Slot } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Refocus } from "../../ui/index.ts";
import { DiscardNotice } from "./tabs.tsx";
import { PageField } from "../page-field.tsx";
import { createSettingsKeyHandlers, type SettingsKeyEvent } from "./keys.ts";
import { categorizeTabs, shownText, shownValue, slug } from "./model.ts";
import type { Panels } from "./panels/index.tsx";
import type { SettingDefinition } from "../../config/registry.ts";
import type { SettingsPage } from "./state.ts";

/** One line of Zen's settings list: a heading above it when it opens a group, a hint at its end. */
interface Line {
  readonly key: string;
  readonly head?: string;
  readonly label: string;
  readonly hint: string;
  readonly run: () => void;
  readonly definition?: SettingDefinition;
}

const MAX_HITS = 80;

/**
 * Zen and Minimal settings: a plain list, the sections under their categories with row counts, or
 * the settings of one section (or of a search) one level down. The state is the Full page's own.
 */
export function ZenSettingsView({
  page,
  panels,
}: {
  readonly page: SettingsPage;
  readonly panels: Panels;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.settingsUi;
  const state = useStore(page.state, (s) => s);
  const [inSection, setInSection] = useState(state.touched);
  const [at, setAt] = useState(state.touched ? -1 : 0);
  const field = useRef<DirectHandle>(null);
  const feed = useRef<VirtualFeedHandle>(null);
  const none = useRef<DirectHandle>(null);
  const searching = state.query.trim() !== "";
  const editing = state.editing !== undefined;
  const sections = !inSection && !searching;
  const shownPanel = panels.all.find((p) => p.id === state.panel);
  const sep = config.ui.hintSeparator;

  const hintOf = (d: SettingDefinition): string => {
    const value = shownValue(page.settings.effective(d), state.pending[d.id]);
    const text =
      d.type === "boolean"
        ? value === true
          ? "[x]"
          : "[ ]"
        : (page.nameOf(d, value) ?? shownText(d, value));
    const shown = d.type === "enum" ? `\u2039 ${text} \u203a` : text;
    return state.pending[d.id] === undefined ? shown : `${shown} ${ui.unsaved}`;
  };
  const lines: Line[] = sections
    ? categorizeTabs(page.tabs).flatMap((group) =>
        group.tabs.map(
          (tab, i): Line => ({
            key: tab,
            ...(i === 0 ? { head: group.category } : {}),
            label: tab.replace(/^plugin:/u, ""),
            hint: String(page.count(tab)),
            run: () => {
              page.selectTab(tab);
              setInSection(true);
              setAt(0);
            },
          }),
        ),
      )
    : page
        .visible(state)
        .slice(0, MAX_HITS)
        .map(
          (d, i, all): Line => ({
            key: d.id,
            ...(searching ? {} : all[i - 1]?.ui.group !== d.ui.group ? { head: d.ui.group } : {}),
            label: searching ? `${d.ui.label}  ${d.ui.tab} ${sep} ${d.ui.group}` : d.ui.label,
            hint: hintOf(d),
            run: () => {
              page.select(d.id);
              page.activate();
            },
            definition: d,
          }),
        );
  const at0 =
    at < 0
      ? Math.max(
          0,
          lines.findIndex((line) => line.key === state.selected),
        )
      : Math.min(at, Math.max(0, lines.length - 1));
  const current = lines[at0];
  // The rows level keeps the page's own selection in step, so Enter, reset and arrows act on this row.
  const selectedId = current?.definition?.id;
  useEffect(() => {
    if (selectedId !== undefined) page.select(selectedId);
  }, [page, selectedId]);
  useEffect(() => feed.current?.scrollToIndex(at0, "end"), [at0, sections]);
  useEffect(() => field.current?.focus(), [editing, inSection]);

  const base = createSettingsKeyHandlers({
    page,
    panels,
    config,
    state,
    editing,
    shownPanel,
    panelSearch: false,
    showSectionList: false,
    firstId: undefined,
    body: none,
    feed: { current: null },
    focusFirstSection: () => null,
    exitSectionList: () => undefined,
  });
  const onKeyDown = (event: SettingsKeyEvent): void => {
    const plain = event.modifiers.length === 0;
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (editing || state.capturing || shownPanel !== undefined) return base.onKeyDown(event);
    const back =
      inSection &&
      !searching &&
      !state.touched &&
      plain &&
      ["Escape", "ArrowLeft"].includes(event.key);
    if (back) {
      consume();
      setInSection(false);
      setAt(0);
    } else if (plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      consume();
      setAt(Math.max(0, Math.min(lines.length - 1, at0 + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (plain && event.key === "Enter") {
      consume();
      current?.run();
    } else if (sections && plain && (event.key === "ArrowRight" || event.key === "Tab")) {
      consume();
      current?.run();
    } else if (sections && event.key === "Tab") consume();
    else if (!sections && !searching && plain && event.key === "ArrowRight") {
      consume();
      page.adjust(1);
    } else base.onKeyDown(event);
  };

  const hint = [
    ...(inSection && !searching
      ? [
          "\u2191\u2193 select",
          "\u23ce change",
          `${ui.keyReset} reset`,
          `${ui.keySave} save`,
          `${ui.keyRevert} revert`,
          "\u2190 sections",
        ]
      : ["\u2191\u2193 select", "\u23ce open"]),
    "type to search",
    ...(inSection && !searching ? [] : ["esc back"]),
  ].join(` ${sep} `);
  const picked = current?.definition;
  const note = picked === undefined ? "" : ui.descriptions ? picked.description : picked.id;
  const staged = picked === undefined ? undefined : state.pending[picked.id];
  const provenance =
    picked === undefined
      ? ""
      : [
          ...(ui.defaults ? [`${ui.defaultLabel} ${shownText(picked, picked.default)}`] : []),
          ...(staged === undefined ? [] : [`${ui.setIn} ${staged.scope}`]),
        ].join(` ${sep} `);
  const dirty = Object.keys(state.pending).length;
  const title = inSection && !searching ? state.tab : "";
  const placeholder = state.capturing
    ? ui.capture
    : fill(ui.placeholder, { count: page.definitions.length.toLocaleString("en-US") });

  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        data-testid="settings-view"
        onKeyDown={base.onRootKeyDown}
        className={`flex flex-col flex-1 h-full min-h-0 bg-canvas text-ink ${theme.typography.body}`}
      >
        <div className="flex flex-row shrink-0 px-1">
          <div className="flex flex-row flex-1 min-w-0">
            <span className="text-accent">Settings</span>
            {title === "" ? null : <span className="font-bold text-ink">{`  ${title}`}</span>}
          </div>
          {dirty > 0 && (
            <button className="shrink-0 pr-1 text-accent" onClick={() => page.save()}>
              {`${ui.save} (${dirty})`}
            </button>
          )}
          <span className="shrink-0 text-subtle" onClick={() => page.close()}>
            esc close
          </span>
        </div>
        <div className="border-b border-hair shrink-0" />
        {inSection && !searching && (
          <div className="flex flex-col shrink-0 px-1">
            <Slot id={`settings.section.${slug(state.tab)}`} props={{ tab: state.tab }} />
          </div>
        )}
        <div className="flex flex-row shrink-0">
          <PageField
            testId="settings-search"
            fieldRef={field}
            fieldKey={editing ? "edit" : "search"}
            rows={1}
            icon={editing ? "prompt" : "search"}
            fill="bg-canvas"
            pad="px-1"
            placeholder={placeholder}
            value={editing ? (state.editing ?? "") : state.query}
            onChange={(value) => (editing ? page.setEditText(value) : page.setQuery(value))}
            onKeyDown={onKeyDown}
          />
        </div>
        {state.confirmDiscard && (
          <div className="flex flex-col px-1">
            <DiscardNotice page={page} />
          </div>
        )}
        <div className="flex flex-col flex-1 min-w-0 min-h-0">
          <VirtualFeed
            key={`${sections}:${state.tab}:${state.query}`}
            ref={feed}
            items={lines}
            getKey={(line) => line.key}
            initialPosition="head"
            followTail={false}
            overscan={4}
            className="flex flex-col flex-1 min-w-0 min-h-0"
            renderItem={(line) => {
              const chosen = line.key === current?.key;
              return (
                <div className="flex flex-col" data-testid={`settings-zen-${line.key}`}>
                  {line.head === undefined ? null : (
                    <span className="px-1 font-bold text-subtle">{line.head}</span>
                  )}
                  <div
                    className={`flex flex-row gap-x-1 px-1 ${chosen ? "bg-selected" : ""}`}
                    onClick={() => {
                      setAt(lines.indexOf(line));
                      line.run();
                    }}
                  >
                    <span className="text-accent">{chosen ? "\u25b8" : " "}</span>
                    <span className="shrink-0 max-w-1/2 truncate">{line.label}</span>
                    <span className="flex-1 min-w-0 truncate text-right text-subtle">
                      {line.hint}
                    </span>
                  </div>
                </div>
              );
            }}
          />
        </div>
        {note === "" ? null : (
          <span className={`px-1 truncate shrink-0 ${theme.typography.footnote}`}>{note}</span>
        )}
        {provenance === "" ? null : (
          <span className={`px-1 truncate shrink-0 ${theme.typography.footnote}`}>
            {provenance}
          </span>
        )}
        {state.notice === undefined ? null : (
          <span className={`px-1 truncate shrink-0 ${theme.typography.footnote}`}>
            {state.notice}
          </span>
        )}
        <div className="border-t border-hair shrink-0" />
        <span className={`px-1 truncate shrink-0 ${theme.typography.footnote}`}>{hint}</span>
      </div>
    </Refocus.Provider>
  );
}
