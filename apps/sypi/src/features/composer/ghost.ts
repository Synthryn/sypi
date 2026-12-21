import { useEffect, useMemo, useState, type RefObject } from "react";
import { useStore } from "../../state/store.ts";
import type { AppStore } from "../../state/app-state.ts";
import { completeWord } from "./word-complete.ts";

/**
 * The dimmed argument hint for a draft that is just `<prefix>name ` (the argument still empty), or
 * undefined. `hintOf` answers a slash name's hint.
 */
export function argumentGhost(
  draft: string,
  prefix: string,
  hintOf: (name: string) => string | undefined,
): string | undefined {
  if (prefix === "" || !draft.startsWith(prefix)) return undefined;
  const name = /^(\S+)[ \t]+$/u.exec(draft.slice(prefix.length))?.[1];
  const hint = name === undefined ? undefined : hintOf(name);
  return hint === undefined || hint === "" ? undefined : hint;
}

/** What the composer needs of a package's suggestion: the text to draw dimmed and the key that accepts it. */
export interface Ghost {
  /** The dimmed suggestion; empty unless the box is empty and a suggestion is live. */
  readonly text: string;
  /** The whole word the last word of the draft completes to, from the package's vocabulary; undefined when none. */
  readonly word: string | undefined;
  /**
   * Tab on a shown suggestion: puts it in the box. False when there is none to accept. While a menu
   * is `open` Tab belongs to that menu, so a word is not accepted then.
   */
  readonly accept: (
    event: { readonly key: string; readonly modifiers: readonly string[] },
    open: boolean,
  ) => boolean;
}

/**
 * The suggestion a package offers for the empty message box. Shown only while the draft is empty;
 * any text in the box spends it for good (a new, different suggestion is shown again, and so is the
 * same one after the package withdrew it). In a non-empty draft the package's vocabulary completes the
 * word being typed at the end (Tab accepts). It is static text: no animation, so reduced motion needs
 * nothing further.
 */
export function useGhost(
  app: AppStore,
  draft: string,
  cursor: RefObject<number>,
  setDraft: (value: string) => void,
): Ghost {
  const offered = useStore(app, (state) => state.composerGhost) ?? "";
  const [spent, setSpent] = useState("");
  useEffect(() => {
    if (offered === "" || draft !== "") setSpent(offered);
  }, [offered, draft]);
  const text = draft === "" && offered !== spent ? offered : "";
  const vocabulary = useStore(app, (state) => state.composerWords) ?? "";
  const word = useMemo(() => completeWord(draft, vocabulary), [draft, vocabulary]);
  return {
    text,
    word,
    accept: (event, open) => {
      if (event.key !== "Tab" || event.modifiers.length > 0) return false;
      if (text !== "") {
        cursor.current = text.length;
        setDraft(text);
        return true;
      }
      if (word === undefined || open) return false;
      const next = draft.replace(/[\p{L}\p{N}_-]+$/u, "") + word;
      cursor.current = next.length;
      setDraft(next);
      return true;
    },
  };
}
