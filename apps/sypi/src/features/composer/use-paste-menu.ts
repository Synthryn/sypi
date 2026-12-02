import { basename } from "node:path";
import { useRef, useState } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import { selectDraft } from "../../state/selectors.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { collapsePaste, matchesChord, pasteMenuOffered, type SessionMemory } from "./model.ts";
import { PASTE_OPTIONS, pasteReplacement, type PasteChoice } from "./paste-menu.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
}

/**
 * The paste menu over a large paste and the raw paste key. `edit` turns a user edit into the new
 * draft (collapsing a big paste and opening the menu over its chip); `key` handles the keys of the
 * open menu and the raw paste chord, returning whether it took the key.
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
  /** The chip the menu is open over, and the row the arrow keys moved to (none yet). */
  const [menu, setMenu] = useState<{ token: string; picked: number | undefined } | undefined>();
  const rawNext = useRef(false);
  const open = menu !== undefined && draft.includes(menu.token);

  /** Turns the chip the menu is open over into `choice`; a file is written only now. */
  const pick = async (choice: PasteChoice): Promise<void> => {
    const paste = memory.pastes.find((p) => p.token === menu?.token);
    setMenu(undefined);
    if (paste === undefined) return;
    try {
      const replacement = await pasteReplacement(choice, paste.text, sessionId);
      if (replacement === undefined) return;
      memory.pastes = memory.pastes.filter((p) => p !== paste);
      // A saved file stays a chip named by its short file name; the full `@` path goes out on send.
      const shown = choice === "file" ? `[saved ${basename(replacement)}]` : replacement;
      if (choice === "file") memory.pastes.push({ token: shown, text: replacement });
      setDraft(selectDraft(client.get(), sessionId).replace(paste.token, () => shown));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  };

  /** Arrows then Enter, Alt chords and Esc drive the open menu; plain Enter still sends the chip. */
  const key = (event: KeyEvent): boolean => {
    if (config.rawPasteKey !== "" && matchesChord(event, config.rawPasteKey)) {
      rawNext.current = true;
      setNotice("The next paste is inserted as plain text");
      return true;
    }
    if (!open) return false;
    const count = PASTE_OPTIONS.length;
    if (event.modifiers.length === 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        const from = menu.picked ?? (step === 1 ? -1 : 0);
        setMenu({ token: menu.token, picked: (from + step + count) % count });
        return true;
      }
      if (event.key === "Escape") {
        setMenu(undefined);
        return true;
      }
      if (event.key === "Enter" && menu.picked !== undefined) {
        void pick(PASTE_OPTIONS[menu.picked]?.id ?? "chip");
        return true;
      }
      return false;
    }
    const chord = PASTE_OPTIONS.find(
      (option) =>
        event.modifiers.length === 1 &&
        event.modifiers[0] === "alt" &&
        event.key.toLowerCase() === option.key,
    );
    if (chord === undefined) return false;
    void pick(chord.id);
    return true;
  };

  /** The draft after the edit to `value`: a big paste collapses (unless raw) and may open the menu. */
  const edit = (value: string, inserted: string): string => {
    const raw = rawNext.current && inserted.length > 1;
    if (raw) rawNext.current = false;
    const known = memory.pastes.length;
    const next = raw ? value : collapsePaste(draft, value, memory.pastes, config);
    const added = memory.pastes.length > known ? memory.pastes.at(-1) : undefined;
    setMenu(
      added !== undefined && pasteMenuOffered(added.text, config)
        ? { token: added.token, picked: undefined }
        : undefined,
    );
    return next;
  };

  /** The chips still in the draft, each expandable back into its text. */
  const chips = memory.pastes
    .filter((paste) => draft.includes(paste.token))
    .map((paste) => ({
      token: paste.token,
      expand: () => {
        memory.pastes = memory.pastes.filter((p) => p !== paste);
        setDraft(draft.replace(paste.token, () => paste.text));
      },
    }));

  return { chips, open, picked: menu?.picked ?? -1, pick, key, edit };
}
