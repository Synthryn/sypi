import { expect, it } from "vitest";
import { PROGRESS_ACTIVE } from "../../../../apps/sypi/src/features/terminal-status/osc.ts";
import { bytesInTerminal } from "./terminal.ts";

/**
 * SyPi's `runAttached` around the real `run`. The two calls stand on what `useApp()` returns: the
 * installed SyTUI's own, or, where it has none yet, ones that write the same bytes.
 */
const APP = `
import { writeSync } from "node:fs";
import { createElement as h } from "react";
import { useApp } from "@synthryn/sytui";
import { runAttached } from "./src/run-app.ts";
import { liveWriter } from "./src/features/terminal-status/osc.ts";
import { createAppStore } from "./src/state/app-state.ts";
const { progress } = JSON.parse(process.argv[1]);
const write = (text) => writeSync(1, text);
function Root() {
  const app = useApp();
  app.writeSequence ??= async (text) => (write(text), { written: true });
  app.setWorkingDirectory ??= (path) => write("\\u001b]7;file://host" + path + "\\u001b\\\\");
  return h("span", null, "ROOT");
}
const runtime = (workspace) => ({ profile: "p", workspace });
const store = createAppStore({ themeId: "dark", runtime: runtime("/first-folder") });
const send = liveWriter(() => write("PAST THE QUEUE"));
const committed = Promise.withResolvers();
const handle = runAttached(store, h(Root), {
  onCommitted: () => committed.resolve(),
  advanced: { screenMode: "split-footer", footerHeight: "auto", externalOutputMode: "passthrough" },
});
await committed.promise;
await handle.whenIdle();
send(progress);
store.set((now) => ({ ...now, runtime: runtime("/second-folder") }));
await handle.whenIdle();
handle.exit();
await handle.waitUntilExit();
send(progress);
`;

it.skipIf(process.platform === "win32")(
  "sends status sequences and the working folder through the running app",
  async () => {
    const bytes = await bytesInTerminal(APP, { progress: PROGRESS_ACTIVE });
    expect(bytes).toContain("ROOT");
    expect(bytes.split(PROGRESS_ACTIVE)).toHaveLength(2);
    expect(bytes).toMatch(/\]7;file:\/\/[^/]*\/first-folder/u);
    expect(bytes).toMatch(/\]7;file:\/\/[^/]*\/second-folder/u);
    // Once the app has left the terminal, what is still sent goes there directly.
    expect(bytes.split("PAST THE QUEUE")).toHaveLength(2);
  },
);
