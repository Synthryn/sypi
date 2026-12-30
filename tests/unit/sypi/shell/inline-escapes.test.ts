import { expect, it } from "vitest";
import { bytesInTerminal } from "./terminal.ts";

/** The inline shell's two outputs: a text node written to scrollback and one drawn in the footer. */
const APP = `
import { createElement as h } from "react";
import { run, Scrollback } from "@synthryn/sytui";
const hostile = JSON.parse(process.argv[1]);
const written = h(Scrollback, { items: ["ABOVE " + hostile] }, (text, at) => h("span", { key: at }, text));
const committed = Promise.withResolvers();
const handle = run(h("div", null, written, h("span", null, "BELOW " + hostile)), {
  onCommitted: () => committed.resolve(),
  advanced: { screenMode: "split-footer", footerHeight: "auto" },
});
await committed.promise;
await handle.whenIdle();
handle.exit();
await handle.waitUntilExit();
`;

it.skipIf(process.platform === "win32")(
  "writes no escape sequence or carriage return of a text node to the terminal inline",
  async () => {
    const bytes = await bytesInTerminal(
      APP,
      "\u001b]52;c;aGk=\u0007\u001b[31;5mX\u001b]0;owned\u0007 KEEP\rGONE",
    );
    // The control: both outputs reached the terminal.
    for (const word of ["ABOVE ", "BELOW "]) expect(bytes).toContain(word);
    for (const sequence of ["\u001b]52", "\u001b]0;owned", "\u001b[31;5m", "KEEP\r"])
      expect(bytes).not.toContain(sequence);
  },
);
