import { useRef, type ComponentProps, type ReactElement } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import { Reveal } from "../ui/page-focus.ts";
import { revealIn } from "./extensions/reveal.ts";
import { ModalSheet, scrollKey } from "./modal-sheet.tsx";

/**
 * A modal with something to read and its answers in the footer. The focus sits on an answer, so the
 * arrow and page keys scroll the text, and a focused button never scrolls the page behind the modal.
 */
export function ReadingSheet({
  children,
  ...sheet
}: Omit<ComponentProps<typeof ModalSheet>, "scrollRef" | "onKeyDown">): ReactElement {
  const body = useRef<DirectHandle>(null);
  return (
    <Reveal.Provider value={() => undefined}>
      <ModalSheet
        {...sheet}
        scrollRef={body}
        onKeyDown={(event) => {
          if (event.modifiers.length === 0 && scrollKey(body.current, event.key))
            event.preventDefault();
        }}
      >
        <Reveal.Provider value={(target) => revealIn(body.current, target)}>
          {children}
        </Reveal.Provider>
      </ModalSheet>
    </Reveal.Provider>
  );
}
