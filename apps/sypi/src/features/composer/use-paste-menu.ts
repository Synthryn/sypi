import { basename } from "node:path";
import { useRef, useState } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import { selectDraft } from "../../state/selectors.ts";
import type { ClientStore } from "../../state/client-store.ts";
import {
  addChip,
  bigPaste,
  collapsePaste,
  matchesChord,
  pasteLabel,
  pasteMenuOffered,
  type Edit,
  type SessionMemory,
} from "./model.ts";
import { fitsField } from "./field-limit.ts";
import { PASTE_OPTIONS, pasteReplacement, type PasteChoice } from "./paste-menu.ts";
import { CONNECTING_SESSION, liveSessionId } from "../../runtime/pending.ts";

interface KeyEvent {
  readonly key: string;
  readonly shortcutKey?: string;
  readonly modifiers: readonly string[];
}

/** A large paste the person has not answered yet: the draft does not hold it until they do. */
interface Pending {
  readonly sessionId: string;
  readonly edit: Edit;
  readonly picked: number;
  readonly cut: boolean;
}

const STAYS_CHIP = "Too long for the message box, so it stays a chip";
const PASTE_CUT =
  "Only the first 16 KB of this paste arrived. Save it as a file and attach that to send it all.";

/**
 * The paste menu over a large paste and the raw paste key. A paste that reaches the menu threshold
 * is held back while the menu asks how to keep it; the choice is inserted once. `edit` turns a
 * user edit into the new draft; `key` handles the keys of the open menu and the raw paste chord,
 * returning whether it took the key.
 */
export function usePasteMenu(view: {
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly draft: string;
  readonly memory: SessionMemory;
  readonly config: SypiConfig["composer"];
  readonly setDraft: (value: string) => void;
  readonly setNotice: (notice: string) => void;
}) {
  const { client, sessionId, draft, memory, config, setDraft, setNotice } = view;
  const [held, setHeld] = useState<Pending | undefined>();
  const rawNext = useRef(false);
  // A paste held while the runtime was still connecting follows the draft to the session it opens.
  const pending =
    held?.sessionId === sessionId || held?.sessionId === CONNECTING_SESSION ? held : undefined;

  /** Puts the held paste into the draft as `choice`; a file is written only now. */
  const pick = async (choice: PasteChoice): Promise<void> => {
    if (pending === undefined) return;
    const { edit, cut } = pending;
    // The paste may have been held for the stand-in session; the draft it belongs to is the opened one.
    const live = liveSessionId(client, sessionId);
    setHeld(undefined);
    try {
      const replacement = await pasteReplacement(choice, edit.inserted, live);
      const now = selectDraft(client.get(), live);
      const put = (shown: string): string =>
        now.slice(0, edit.start) + shown + now.slice(edit.start + edit.removed);
      let shown = replacement ?? edit.inserted;
      const tooLong = replacement !== undefined && !fitsField(put(replacement));
      if (replacement === undefined || choice === "file" || tooLong) {
        // A saved file stays a chip named by its short file name; the full `@` path goes out on send.
        const label =
          choice === "file" && replacement !== undefined
            ? `Saved ${basename(replacement)}`
            : pasteLabel(edit.inserted, config, cut);
        shown = addChip(now, memory.pastes, replacement ?? edit.inserted, label, cut);
      }
      setDraft(put(shown));
      if (tooLong) setNotice(STAYS_CHIP);
      if (cut) setNotice(PASTE_CUT);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  };

  /** Arrows then Enter, Alt chords and Esc drive the open menu; Enter picks the highlighted row. */
  const key = (event: KeyEvent): boolean => {
    if (config.rawPasteKey !== "" && matchesChord(event, config.rawPasteKey)) {
      rawNext.current = true;
      setNotice("The next paste is inserted as plain text");
      return true;
    }
    if (pending === undefined) return false;
    const count = PASTE_OPTIONS.length;
    if (event.modifiers.length === 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setHeld({ ...pending, picked: (pending.picked + step + count) % count });
        return true;
      }
      if (event.key === "Escape") {
        void pick("chip");
        return true;
      }
      if (event.key === "Enter") {
        void pick(PASTE_OPTIONS[pending.picked]?.id ?? "chip");
        return true;
      }
      return false;
    }
    const chord = PASTE_OPTIONS.find(
      (option) =>
        event.modifiers.length === 1 &&
        event.modifiers[0] === "alt" &&
        (event.shortcutKey ?? event.key).toLowerCase() === option.key,
    );
    if (chord === undefined) return false;
    void pick(chord.id);
    return true;
  };

  /**
   * Puts the edit to `value` into the draft; a menu-sized paste is held back until the menu
   * answers. `cut`: the field dropped the end of the paste, which is said now and on its chip.
   */
  const edit = (value: string, inserted: string, cut: boolean): void => {
    setDraft(edited(value, inserted, cut));
    if (cut) setNotice(PASTE_CUT);
  };

  const edited = (value: string, inserted: string, cut: boolean): string => {
    // The menu is modal: typing waits for the answer instead of racing it.
    if (pending !== undefined) return draft;
    if (rawNext.current && inserted.length > 1) {
      rawNext.current = false;
      return fitsField(value) ? value : collapsePaste(draft, value, memory.pastes, config, cut);
    }
    const paste = bigPaste(draft, value, config);
    if (paste !== undefined && pasteMenuOffered(paste.inserted, config)) {
      setHeld({ sessionId, edit: paste, picked: 0, cut });
      return draft;
    }
    return collapsePaste(draft, value, memory.pastes, config, cut);
  };

  /** The chips still in the draft, each expandable back into its text. */
  const chips = memory.pastes
    .filter((paste) => draft.includes(paste.token))
    .map((paste) => ({
      token: paste.token,
      label: paste.label,
      cut: paste.cut === true,
      expand: () => {
        const expanded = draft.replace(paste.token, () => paste.text);
        if (!fitsField(expanded)) return setNotice(STAYS_CHIP);
        memory.pastes = memory.pastes.filter((p) => p !== paste);
        setDraft(expanded);
      },
    }));

  return { chips, open: pending !== undefined, picked: pending?.picked ?? -1, pick, key, edit };
}
