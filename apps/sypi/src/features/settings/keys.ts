import type { RefObject } from "react";
import type { DirectHandle, VirtualFeedHandle } from "sytui";
import type { SypiConfig } from "../../config/schema.ts";
import { fieldEdit } from "../../ui/index.ts";
import { matchesChord } from "../composer/model.ts";
import { chordOf, pressed } from "./panels/chords.ts";
import type { Panels } from "./panels/index.tsx";
import type { Panel, PanelKey } from "./panels/types.ts";
import type { PageState, SettingsPage } from "./state.ts";

export type SettingsKeyEvent = PanelKey & {
  readonly defaultPrevented?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
};

/**
 * Builds the page-field and root-container key handlers for `SettingsView`. Keeping Escape and
 * save/revert chords handled at both levels prevents focus traps in search inputs, sidebars, or
 * Zen mode overlays (R3-027).
 */
export function createSettingsKeyHandlers(opts: {
  readonly page: SettingsPage;
  readonly panels: Panels;
  readonly config: SypiConfig;
  readonly state: PageState;
  readonly editing: boolean;
  readonly shownPanel: Panel | undefined;
  readonly panelSearch: boolean;
  readonly showSectionList: boolean;
  readonly firstId: string | undefined;
  readonly body: RefObject<DirectHandle | null>;
  readonly feed: RefObject<VirtualFeedHandle | null>;
  readonly focusFirstSection: () => unknown;
  readonly exitSectionList: () => void;
}): {
  readonly onKeyDown: (event: SettingsKeyEvent) => void;
  readonly onRootKeyDown: (event: SettingsKeyEvent) => void;
} {
  const {
    page,
    panels,
    config,
    state,
    editing,
    shownPanel,
    panelSearch,
    showSectionList,
    firstId,
    body,
    feed,
    focusFirstSection,
    exitSectionList,
  } = opts;
  const ui = config.settingsUi;
  const chords: readonly [string, () => void][] = [
    [ui.keySave, () => page.save()],
    [ui.keyReset, () => page.resetSelected()],
    [ui.keyRevert, () => page.revert()],
    [ui.keyScope, () => page.cycleTarget()],
  ];

  const handleEscape = (): void => {
    if (state.capturing) page.cancelCapture();
    else if (shownPanel !== undefined) page.openPanel(undefined);
    else if (state.confirmDiscard) page.close();
    else if (editing) page.cancelEdit();
    else if (showSectionList) exitSectionList();
    else page.close();
  };

  const onKeyDown = (event: SettingsKeyEvent): void => {
    // An open choice menu owns the keys: arrows, Enter and Escape are its own.
    if (state.choosing) return;
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const plain = event.modifiers.length === 0;
    // A terminal sends Shift+Tab as its own key, Previous.
    const tab =
      event.key === "Previous"
        ? -1
        : event.key === "Tab"
          ? event.modifiers.includes("shift")
            ? -1
            : 1
          : 0;
    if (state.capturing) {
      consume();
      if (event.key === "Escape" && plain) page.cancelCapture();
      else {
        const chord = chordOf(event);
        if (chord !== undefined) page.capture(chord);
      }
      return;
    }
    // A line edit is the field's (Cmd+Backspace arrives as Ctrl+U): never a page or panel key.
    if (fieldEdit(event) && shownPanel?.capturing?.() !== true) return event.stopPropagation();
    const opening = editing ? undefined : panels.all.find((p) => pressed(event, p.chord(config)));
    if (opening !== undefined) {
      consume();
      panels.open(opening);
      return;
    }
    if (shownPanel?.key(event, config) === true) {
      consume();
      return;
    }
    const chord = chords.find(([keys]) => keys !== "" && matchesChord(event, keys));
    if (chord !== undefined) {
      consume();
      chord[1]();
    } else if (shownPanel !== undefined) {
      if (!panelSearch || event.key === "Escape" || tab !== 0) consume();
      if (event.key === "Escape" && plain) page.openPanel(undefined);
      else if (tab !== 0) {
        page.openPanel(undefined);
        page.nextTab(tab);
      }
    } else if (event.key === "Escape" && plain) {
      consume();
      handleEscape();
    } else if (event.key === "Enter" && plain) {
      consume();
      if (editing) page.commitEdit();
      else page.activate();
    } else if (!editing && tab !== 0) {
      consume();
      page.nextTab(tab);
    } else if (!editing && plain && (event.key === "PageDown" || event.key === "PageUp")) {
      consume();
      const pageRows = Math.max(1, (body.current?.getRect()?.height ?? 2) - 1);
      feed.current?.scrollBy(event.key === "PageDown" ? pageRows : -pageRows, "row");
    } else if (!editing && plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      consume();
      const top = event.key === "ArrowUp" && firstId === state.selected && state.query === "";
      if (!top || focusFirstSection() === null) page.move(event.key === "ArrowDown" ? 1 : -1);
    } else if (
      !editing &&
      plain &&
      state.query === "" &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      consume();
      page.adjust(event.key === "ArrowRight" ? 1 : -1);
    }
  };

  const onRootKeyDown = (event: SettingsKeyEvent): void => {
    if (event.defaultPrevented === true) return;
    const plain = event.modifiers.length === 0;
    if (event.key === "Escape" && plain) {
      event.preventDefault();
      event.stopPropagation();
      handleEscape();
      return;
    }
    const chord = chords.find(([keys]) => keys !== "" && matchesChord(event, keys));
    if (chord !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      chord[1]();
    }
  };

  return { onKeyDown, onRootKeyDown };
}
