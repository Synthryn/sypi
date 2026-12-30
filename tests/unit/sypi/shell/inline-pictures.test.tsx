import type * as Sytui from "@synthryn/sytui";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "@synthryn/sytui/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../../apps/sypi/src/app.tsx";
import { FEATURES } from "../../../../apps/sypi/src/features/all.ts";
import { installFeatures } from "../../../../apps/sypi/src/features/index.ts";
import { GraphicsProvider } from "../../../../apps/sypi/src/shell/graphics.tsx";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import type { UiEvent } from "../../../../apps/sypi/src/state/events.ts";
import { samplePng } from "../../../../apps/sypi/src/testing/fixture/png.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";

/** Whether the library in use can draw a picture into the scrollback. */
const library = vi.hoisted(() => ({ prints: false }));

// A terminal proven to draw pictures, under a library of either kind.
vi.mock("@synthryn/sytui", async (original) => {
  const actual = await original<typeof Sytui>();
  // Read by the app where the library has it; a mock without the name refuses the look.
  const missing = { useProgramStatusSupport: undefined };
  return {
    ...missing,
    ...actual,
    useEnvironment: () => ({
      ...actual.useEnvironment(),
      graphics: {
        renderer: { value: "kitty", confidence: "proven" },
        route: { value: "direct" },
      },
    }),
    useRenderContext: () => ({
      ...actual.useRenderContext(),
      markup: library.prints ? { imageError: () => undefined } : {},
    }),
  };
});

const catalog = buildCatalog(builtinThemes());
const cleanups: (() => Promise<void> | void)[] = [];
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(realpathSync(tmpdir()), "sypi-inline-pictures-"));
  vi.stubEnv("SYPI_HOME", home);
});
afterEach(async () => {
  for (const step of cleanups.splice(0).toReversed()) await step();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

type Unsent<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

/** The inline presentation of one session that holds `events` when it opens. */
async function open(events: readonly Unsent<UiEvent>[]) {
  const client = createClientStore();
  events.forEach((event, at) => client.push({ ...event, sessionId: "one", seq: at + 1 }));
  client.flush();
  client.switchSession("one");
  const settings = testConfig({ ui: { mode: "inline" } });
  const config = createStore(settings);
  const store = createAppStore({ themeId: settings.theme.id, runtime: undefined });
  const actions = shippedActionRegistry();
  const slots = createSlotRegistry();
  cleanups.push(installFeatures({ slots, client, app: store, config, actions }, FEATURES));
  const theme = catalog.get(settings.theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const view = await render(
    <GraphicsProvider>
      <App store={store} catalog={catalog} config={config} actions={actions} slots={slots} />
    </GraphicsProvider>,
    {
      columns: 80,
      rows: 40,
      tailwind: { theme: tailwindThemeCss(theme) },
      screenMode: "split-footer",
      footerHeight: "auto",
    },
  );
  cleanups.push(() => view.unmount());
  return () => view.scrollback().join("\n");
}

const says = (id: string, role: "user" | "assistant", text: string): readonly Unsent<UiEvent>[] => [
  { type: "message.started", messageId: id, role },
  { type: "block.delta", messageId: id, blockId: `${id}-b`, text },
];

const DIAGRAM = "BEFORE\n\n```mermaid\nflowchart LR\n  A[Request] --> B[Answer]\n```\n\nAFTER";

describe("pictures in the scrollback of a terminal that draws them", () => {
  it("prints a diagram's source where SyTUI cannot print a picture", async () => {
    library.prints = false;
    const printed = await open([
      ...says("a1", "assistant", DIAGRAM),
      ...says("u1", "user", "NEXT"),
    ]);
    await eventually(() => expect(printed()).toContain("NEXT"));
    expect(printed()).toMatch(/BEFORE.*A\[Request\] --> B\[Answer\].*AFTER.*NEXT/su);
    expect(printed()).not.toMatch(/\d+x\d+/u);
  });

  it("prints a diagram drawn, with its source under it, where SyTUI can", async () => {
    library.prints = true;
    const printed = await open([
      ...says("a1", "assistant", DIAGRAM),
      ...says("u1", "user", "NEXT"),
    ]);
    await eventually(() => expect(printed()).toContain("NEXT"));
    expect(printed()).toMatch(/BEFORE.*\d+x\d+.*A\[Request\] --> B\[Answer\].*AFTER.*NEXT/su);
    expect(printed()).not.toContain("show source");
  });

  it.each([false, true])("prints a saved picture once its file is read (%s)", async (prints) => {
    library.prints = prints;
    const file = join(home, "plot.png");
    writeFileSync(file, samplePng(160, 100));
    const printed = await open([
      { type: "message.started", messageId: "a1", role: "assistant" },
      {
        type: "toolcall.started",
        messageId: "a1",
        toolCallId: "c1",
        name: "image.generate",
        input: '{"prompt":"a plot"}',
      },
      { type: "toolcall.output", toolCallId: "c1", text: JSON.stringify({ paths: [file] }) },
      { type: "toolcall.finished", toolCallId: "c1", ok: true },
      ...says("u1", "user", "NEXT"),
    ]);
    await eventually(() => expect(printed()).toContain("NEXT"));
    expect(printed()).toMatch(/plot\.png\s+160x100.*NEXT/su);
  });
});
