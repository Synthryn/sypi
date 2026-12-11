import type { EditorPage } from "./editor-page.ts";

/** The key a handler runs for: with focus on the page and no field open. */
export function keyActions(page: EditorPage, onClient: () => void): Record<string, () => unknown> {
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
    o: () => page.startInput("scan"),
    " ": () => page.toggleItem(),
    // Left and Right walk the sources sheet's tree; without it they stay with the page's tabs.
    ...(page.state.get().preview?.kind === "sources" && {
      ArrowLeft: () => page.sideRow(-1),
      ArrowRight: () => page.sideRow(1),
    }),
    f: () => page.link("follow"),
    z: () => page.link("freeze"),
    d: () => page.link("detach"),
    v: onClient,
  };
}
