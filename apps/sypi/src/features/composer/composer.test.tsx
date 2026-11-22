import { ThemeProvider } from "sytui";
import { render } from "sytui/testing";
import { describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../actions/defaults.ts";
import { createActionRegistry, type ActionRegistry } from "../../actions/registry.ts";
import { testConfig } from "../../testing/settings.ts";
import { createSlotRegistry, type SlotRegistry } from "../../slots/registry.ts";
import { Slot, SlotsProvider } from "../../slots/slot.tsx";
import { createAppStore } from "../../state/app-state.ts";
import { createClientStore } from "../../state/client-store.ts";
import { createStore, useStore } from "../../state/store.ts";
import { EnvironmentProvider } from "../../theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../theme/css.ts";
import { buildCatalog } from "../../theme/registry.ts";
import { BUILTIN_THEMES } from "../../theme/themes/builtin.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { COMPOSER_SEND, composerFeature, RUN_STOP } from "./index.ts";

const never = (): never => {
  throw new Error("no theme");
};

const theme = buildCatalog(BUILTIN_THEMES).themes[0] ?? never();

const SHIFT_ENTER = "\u001b[13;2u";
const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;

interface RootProps {
  readonly configStore: ReturnType<typeof createStore<SypiConfig>>;
  readonly slots: SlotRegistry;
  readonly actions: ActionRegistry;
}

function Root({ configStore, slots, actions }: RootProps) {
  const config = useStore(configStore, (c) => c);
  return (
    <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
      <SlotsProvider value={slots}>
        <EnvironmentProvider value={{ theme, config, actions, graphics: false }}>
          <div className="flex flex-col h-full w-full bg-canvas text-ink">
            <div className="flex-1" />
            <Slot id="composer" />
          </div>
        </EnvironmentProvider>
      </SlotsProvider>
    </ThemeProvider>
  );
}

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const configStore = createStore(testConfig(settings));
  const client = createClientStore({ schedule: () => () => undefined });
  const registry = createActionRegistry();
  const stops: number[] = [];
  // `run.stop` already ships as a placeholder; observe the call instead of re-registering it.
  const actions: ActionRegistry = {
    ...registry,
    run: (id, argument) =>
      id === RUN_STOP ? (stops.push(1), { ok: true }) : registry.run(id, argument),
  };
  registerDefaultActions(registry, {
    store: createAppStore({ themeId: theme.id, runtime: undefined }),
    catalog: buildCatalog(BUILTIN_THEMES),
    exit: () => undefined,
  });
  const sent: string[] = [];
  registry.provide({
    id: COMPOSER_SEND,
    title: "Send",
    run: (text) => {
      // An empty Enter asks to continue a stopped run; there is nothing to record.
      if (text !== undefined) sent.push(text);
    },
  });
  const slots = createSlotRegistry();
  composerFeature.install({
    slots,
    client,
    app: createAppStore({ themeId: theme.id, runtime: undefined }),
    config: configStore,
    actions,
  });
  const view = await render(<Root configStore={configStore} slots={slots} actions={actions} />, {
    columns: 50,
    rows: 34,
    tailwind: { theme: tailwindThemeCss(theme) },
  });
  const settle = () => view.user.advanceTime(0);
  return { view, client, actions, configStore, sent, stops, settle };
}

/** Rows of the composer card, border to border. */
function cardRows(frame: string): number {
  const lines = frame.split("\n");
  const top = lines.findIndex((l) => l.includes("\u256d"));
  const bottom = lines.findLastIndex((l) => l.includes("\u2570"));
  return bottom - top + 1;
}

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

const popoverRows = (frame: string): number =>
  frame.split("\n").filter((l) => /^\s*│ \/\w+/u.test(l)).length;

const numbered = (count: number): string =>
  Array.from({ length: count }, (_, i) => `row${i + 1}`).join(SHIFT_ENTER);

function startRun(client: ReturnType<typeof createClientStore>, finished?: "done"): void {
  client.push(
    { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
    { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" },
    ...(finished === undefined
      ? []
      : [
          { type: "run.finished" as const, sessionId: "s1", seq: 3, runId: "r1", status: finished },
        ]),
  );
  client.flush();
  client.switchSession("s1");
}

describe("composer", () => {
  it("grows from the minimum to the maximum rows, then scrolls to the caret", async () => {
    const { view } = await mount();
    try {
      const empty = cardRows(view.frame());
      await view.user.keyboard(numbered(5));
      const five = cardRows(view.frame());
      await view.user.keyboard(`${SHIFT_ENTER}${numbered(14)}`);
      const frame = view.frame();
      expect(five).toBe(empty + 2);
      expect(cardRows(frame)).toBe(empty + 5);
      expect(frame).toContain("row14");
      expect(frame).not.toContain("row1\n");
    } finally {
      await view.unmount();
    }
  });

  it("counts soft-wrapped text toward the height", async () => {
    const { view } = await mount();
    try {
      const empty = cardRows(view.frame());
      await view.user.keyboard("word ".repeat(60));
      expect(cardRows(view.frame())).toBeGreaterThan(empty);
    } finally {
      await view.unmount();
    }
  });

  it("changing the row settings changes the height live", async () => {
    const { view, configStore, settle } = await mount();
    try {
      const before = cardRows(view.frame());
      configStore.set(testConfig({ composer: { minRows: 5 } }));
      await settle();
      expect(cardRows(view.frame())).toBe(before + 2);
      await view.user.keyboard(numbered(12));
      const capped = cardRows(view.frame());
      configStore.set(testConfig({ composer: { minRows: 5, maxRows: 6 } }));
      await settle();
      expect(cardRows(view.frame())).toBe(capped - 2);
    } finally {
      await view.unmount();
    }
  });

  it("Enter sends the text and clears the box; Shift+Enter inserts a newline instead", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard(`first${SHIFT_ENTER}second`);
      expect(sent).toEqual([]);
      expect(rowOf(view.frame(), "second")).toBe(rowOf(view.frame(), "first") + 1);
      await view.user.keyboard("{Enter}");
      expect(sent).toEqual(["first\nsecond"]);
      expect(view.frame()).toContain("Message SyPi");
      expect(view.frame()).not.toContain("second");
    } finally {
      await view.unmount();
    }
  });

  it("the configured chord also inserts a newline", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard("one\u001b[13;3utwo");
      expect(sent).toEqual([]);
      expect(rowOf(view.frame(), "two")).toBe(rowOf(view.frame(), "one") + 1);
    } finally {
      await view.unmount();
    }
  });

  it("the send button turns into Stop while a run is active and stops it", async () => {
    const { view, client, sent, stops } = await mount();
    try {
      expect(view.frame()).toContain("Send");
      startRun(client);
      await view.user.keyboard("x");
      expect(view.frame()).toContain("Stop");
      expect(view.frame()).not.toContain("Send");
      await view.user.press(view.getByText("Stop"));
      expect(stops).toEqual([1]);
      expect(sent).toEqual([]);
      client.push({ type: "run.finished", sessionId: "s1", seq: 3, runId: "r1", status: "done" });
      client.flush();
      await view.user.keyboard("y");
      expect(view.frame()).toContain("Send");
    } finally {
      await view.unmount();
    }
  });

  it("a large paste collapses into a chip, sends in full and expands on demand", async () => {
    const { view, sent } = await mount();
    try {
      const text = numbered(12).replaceAll(SHIFT_ENTER, "\n");
      await view.user.keyboard(`see: ${paste(text)}`);
      expect(view.frame()).toContain("[pasted 12 lines]");
      expect(view.frame()).not.toContain("row7");
      await view.user.keyboard("{Enter}");
      expect(sent).toEqual([`see: ${text}`]);

      await view.user.keyboard(paste(text));
      await view.user.press(view.getByRole("button", { name: "[pasted 12 lines]" }));
      expect(view.frame()).not.toContain("[pasted");
      expect(view.frame()).toContain("row1");
    } finally {
      await view.unmount();
    }
  });

  it("a short paste stays as typed", async () => {
    const { view } = await mount();
    try {
      await view.user.keyboard(paste("a\nb\nc"));
      expect(view.frame()).not.toContain("[pasted");
      expect(view.frame()).toContain("c");
    } finally {
      await view.unmount();
    }
  });

  it("each session keeps its own draft across a switch", async () => {
    const { view, client } = await mount();
    try {
      client.switchSession("a");
      await view.user.keyboard("alpha draft");
      client.switchSession("b");
      await view.user.advanceTime(0);
      expect(view.frame()).toContain("Message SyPi");
      await view.user.keyboard("beta draft");
      client.switchSession("a");
      await view.user.advanceTime(0);
      expect(view.frame()).toContain("alpha draft");
      expect(view.frame()).not.toContain("beta draft");
      client.switchSession("b");
      await view.user.advanceTime(0);
      expect(view.frame()).toContain("beta draft");
    } finally {
      await view.unmount();
    }
  });

  it("Up and Down recall sent prompts per session and restore the unsent draft", async () => {
    const { view, client } = await mount();
    try {
      client.switchSession("a");
      await view.user.keyboard("one{Enter}two{Enter}");
      client.switchSession("b");
      await view.user.keyboard("{ArrowUp}");
      expect(view.frame()).toContain("Message SyPi");
      client.switchSession("a");
      await view.user.keyboard("half typed{ArrowUp}");
      expect(view.frame()).toContain("two");
      await view.user.keyboard("{ArrowUp}");
      expect(view.frame()).toContain("one");
      expect(view.frame()).not.toContain("two");
      await view.user.keyboard("{ArrowDown}");
      expect(view.frame()).toContain("two");
      await view.user.keyboard("{ArrowDown}");
      expect(view.frame()).toContain("half typed");
    } finally {
      await view.unmount();
    }
  });
});

describe("composer slash completion", () => {
  it("/mo lists the matching commands and Enter inserts the first", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard("/mo");
      expect(view.frame()).toContain("Choose model");
      expect(view.frame()).toContain("/move");
      expect(view.frame()).not.toContain("Switch theme");
      await view.user.keyboard("{Enter}");
      expect(view.frame()).toContain("/model");
      expect(view.frame()).not.toContain("Choose model");
      expect(sent).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("shows aliases, filters fuzzily and moves the choice with the arrows", async () => {
    const { view } = await mount();
    try {
      await view.user.keyboard("/cd");
      expect(view.frame()).toContain("/move");
      await view.user.keyboard("{Backspace}{Backspace}{ArrowDown}{Tab}");
      const frame = view.frame();
      expect(frame).not.toContain("Choose model");
      expect(frame).toMatch(/\/[a-z]+ /u);
    } finally {
      await view.unmount();
    }
  });

  it("Escape closes the popover and keeps the text", async () => {
    const { view } = await mount();
    try {
      await view.user.keyboard("/mo");
      expect(view.frame()).toContain("Choose model");
      await view.user.keyboard("{Escape}");
      expect(view.frame()).not.toContain("Choose model");
      expect(view.frame()).toContain("/mo");
    } finally {
      await view.unmount();
    }
  });

  it("the popover row limit and matching mode are settings", async () => {
    const wide = await mount();
    const narrow = await mount({ composer: { completionRows: 2, completionMatch: "prefix" } });
    try {
      await wide.view.user.keyboard("/");
      await narrow.view.user.keyboard("/");
      expect(popoverRows(wide.view.frame())).toBeGreaterThan(2);
      expect(popoverRows(narrow.view.frame())).toBe(2);
      await narrow.view.user.keyboard("dl");
      expect(narrow.view.frame()).not.toContain("Choose model");
    } finally {
      await wide.view.unmount();
      await narrow.view.unmount();
    }
  });

  it("a typed command runs its action and a refusal keeps the text with the reason", async () => {
    const { view, sent } = await mount();
    try {
      await view.user.keyboard("/new now{Enter}");
      expect(sent).toEqual([]);
      expect(view.frame()).toContain("New session is not available yet");
      expect(view.frame()).toContain("/new now");
    } finally {
      await view.unmount();
    }
  });
});
