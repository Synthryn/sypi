import { useEffect, useState, type RefObject } from "react";
import { useStore } from "../../state/store.ts";
import type { AppStore } from "../../state/app-state.ts";

/** What the composer needs of a package's suggestion: the text to draw dimmed and the key that accepts it. */
export interface Ghost {
  /** The dimmed suggestion; empty unless the box is empty and a suggestion is live. */
  readonly text: string;
  /** Tab on a shown suggestion: puts it in the box. False when there is none to accept. */
  readonly accept: (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
  }) => boolean;
}

/**
 * The suggestion a package offers for the empty message box. Shown only while the draft is empty;
 * any text in the box spends it for good (a new, different suggestion is shown again, and so is the
 * same one after the package withdrew it). It is static text: no animation, so reduced motion needs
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
  return {
    text,
    accept: (event) => {
      if (text === "" || event.key !== "Tab" || event.modifiers.length > 0) return false;
      cursor.current = text.length;
      setDraft(text);
      return true;
    },
  };
}
