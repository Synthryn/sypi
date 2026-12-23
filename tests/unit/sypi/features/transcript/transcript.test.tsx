import { useEffect } from "react";
import { ThemeProvider } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";
import { describe, expect, it } from "vitest";
import { shippedActionRegistry } from "../../../../helpers/shipped-actions.ts";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import {
  createClientStore,
  type ClientStore,
} from "../../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { createStore, type Store } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../../../../apps/sypi/src/theme/css.ts";
import type { Theme } from "../../../../../apps/sypi/src/theme/tokens.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { installFeatures } from "../../../../../apps/sypi/src/features/index.ts";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const S = "s1";
const found = buildCatalog(builtinThemes()).themes[0];
if (found === undefined) throw new Error("no theme");
const theme: Theme = found;

let seq = 0;
const message = (messageId: string, role: "user" | "assistant", text: string): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "message.started", messageId, role },
  { sessionId: S, seq: ++seq, type: "block.delta", messageId, blockId: `${messageId}-b`, text },
];
const delta = (messageId: string, text: string): UiEvent => ({
  sessionId: S,
  seq: ++seq,
  type: "block.delta",
  messageId,
  blockId: `${messageId}-b`,
  text,
});
const thinking = (messageId: string, text: string): UiEvent => ({
  sessionId: S,
  seq: ++seq,
  type: "block.delta",
  messageId,
  blockId: `${messageId}-t`,
  kind: "thinking",
  text,
});

function Surface({ config }: { config: Store<SypiConfig> }) {
  const current = useStore(config, (c) => c);
  const env = { theme, config: current, actions: shippedActionRegistry(), graphics: false };
  return (
    <EnvironmentProvider value={env}>
      <Slot id="transcript" />
    </EnvironmentProvider>
  );
}

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  options: {
    columns?: number;
    rows?: number;
    setup?: (client: ClientStore) => void;
    /** Leave the client with no active session, as at startup before the runtime attaches. */
    noSession?: boolean;
    /** Also install the tool cards, so a message's tool calls draw. */
    withTools?: boolean;
  } = {},
) {
  const client = createClientStore({ schedule: () => () => undefined });
  // The jump is instant here; the glide has its own test.
  const config = createStore(testConfig({ ...settings, progress: { smoothJump: false } }));
  const slots = createSlotRegistry();
  const actions = shippedActionRegistry();
  const undo = installFeatures(
    {
      slots,
      client,
      app: createAppStore({ themeId: theme.id, runtime: undefined }),
      config,
      actions,
    },
    options.withTools === true ? [transcriptFeature, toolCards] : [transcriptFeature],
  );
  client.switchSession(options.noSession === true ? undefined : S);
  options.setup?.(client);
  client.flush();
  const view = await render(
    <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
      <SlotsProvider value={slots}>
        <Surface config={config} />
      </SlotsProvider>
    </ThemeProvider>,
    {
      columns: options.columns ?? 60,
      rows: options.rows ?? 16,
      tailwind: { theme: tailwindThemeCss(theme) },
    },
  );
  const settle = async () => {
    client.flush();
    await view.user.advanceTime(16);
  };
  return {
    view,
    client,
    config,
    slots,
    actions,
    settle,
    done: async () => {
      undo();
      await view.unmount();
    },
  };
}

const columnOf = (frame: string, text: string): number =>
  frame
    .split("\n")
    .find((line) => line.includes(text))
    ?.indexOf(text) ?? -1;

describe("transcript feature", () => {
  it("shows the empty label before any session is active", async () => {
    const t = await mount({ labels: { emptyTranscript: "Say hi" } }, { noSession: true });
    try {
      expect(t.view.frame()).toContain("Say hi");
    } finally {
      await t.done();
    }
  });

  it("shows the empty label until a message arrives", async () => {
    const t = await mount({ labels: { emptyTranscript: "Say hi" } });
    try {
      expect(t.view.frame()).toContain("Say hi");
      t.client.push(...message("m1", "user", "hello there"));
      await t.settle();
      expect(t.view.frame()).not.toContain("Say hi");
      expect(t.view.frame()).toContain("hello there");
    } finally {
      await t.done();
    }
  });

  it("renders messages in order and streams deltas without remounting earlier messages", async () => {
    let mounts = 0;
    function MountSpy() {
      useEffect(() => void (mounts += 1), []);
      return <span>first question</span>;
    }
    const t = await mount(
      {},
      {
        setup: (client) => client.push(...message("m1", "user", "first question")),
      },
    );
    try {
      t.slots.register({
        slot: "message.user",
        owner: "spy",
        op: { kind: "replace" },
        render: () => <MountSpy />,
      });
      await t.settle();
      t.client.push(...message("m2", "assistant", "answer one"));
      await t.settle();
      const before = mounts;
      expect(before).toBe(1);
      t.client.push(delta("m2", " and more"));
      await t.settle();
      const frame = t.view.frame();
      expect(frame).toContain("answer one and more");
      expect(columnOf(frame, "first question")).toBeGreaterThanOrEqual(0);
      expect(frame.indexOf("first question")).toBeLessThan(frame.indexOf("answer one"));
      expect(mounts).toBe(before);
    } finally {
      await t.done();
    }
  });

  it("collapses thinking to a summary line and expands it on press", async () => {
    const t = await mount(
      {},
      {
        setup: (client) => {
          client.push(...message("m1", "assistant", "the answer"));
          client.push(thinking("m1", "weighing options\nsecret second line"));
        },
      },
    );
    try {
      let frame = t.view.frame();
      expect(frame).toContain("Thinking");
      expect(frame).toContain("weighing options");
      expect(frame).not.toContain("secret second line");
      await t.view.user.press(t.view.getByText(/Thinking/u));
      frame = t.view.frame();
      expect(frame).toContain("secret second line");
      await t.view.user.press(t.view.getByText(/Thinking/u));
      // Closing runs the card's short height animation before the block leaves the frame.
      await eventually(async () => {
        await t.settle();
        expect(t.view.frame()).not.toContain("secret second line");
      });
    } finally {
      await t.done();
    }
  });

  it("thinkingCollapsed=false opens blocks by default", async () => {
    const t = await mount(
      { transcript: { thinkingCollapsed: false, thinkingLabel: "Pondering" } },
      {
        setup: (client) => {
          client.push(...message("m1", "assistant", "the answer"));
          client.push(thinking("m1", "weighing options\nsecret second line"));
        },
      },
    );
    try {
      expect(t.view.frame()).toContain("Pondering");
      expect(t.view.frame()).toContain("secret second line");
    } finally {
      await t.done();
    }
  });

  it("stops following when scrolled up, shows jump to live, and the pill returns to the tail", async () => {
    const t = await mount(
      {},
      {
        rows: 12,
        setup: (client) => {
          for (let i = 0; i < 40; i++) client.push(...message(`m${i}`, "user", `note ${i}`));
        },
      },
    );
    try {
      expect(t.view.frame()).toContain("note 39");
      expect(t.view.frame()).not.toContain("Jump to live");
      await t.view.user.scroll(t.view.getByText("note 39"), -60);
      await t.settle();
      expect(t.view.frame()).not.toContain("note 39");
      await t.view.findByText(/Jump to live/u);
      expect(t.client.get().ui[S]?.scrollAnchor?.messageId).toBeDefined();
      t.client.push(...message("late", "assistant", "late arrival"));
      await t.settle();
      expect(t.view.frame()).not.toContain("late arrival");
      await t.view.user.press(t.view.getByText(/Jump to live/u));
      await t.settle();
      expect(t.view.frame()).toContain("late arrival");
      expect(t.view.frame()).not.toContain("Jump to live");
      expect(t.client.get().ui[S]?.scrollAnchor).toBeUndefined();
    } finally {
      await t.done();
    }
  });

  it("keeps the tail pinned while streaming grows the last message", async () => {
    const t = await mount(
      {},
      {
        rows: 10,
        setup: (client) => {
          for (let i = 0; i < 10; i++) client.push(...message(`m${i}`, "user", `note ${i}`));
        },
      },
    );
    try {
      for (let i = 0; i < 6; i++) {
        t.client.push(delta("m9", `\n\nline ${i}`));
        await t.settle();
      }
      expect(t.view.frame()).toContain("line 5");
      expect(t.view.frame()).not.toContain("Jump to live");
    } finally {
      await t.done();
    }
  });

  it("the jump action runs from the jump key and returns to the tail", async () => {
    const t = await mount(
      {},
      {
        rows: 12,
        setup: (client) => {
          for (let i = 0; i < 40; i++) client.push(...message(`m${i}`, "user", `note ${i}`));
        },
      },
    );
    try {
      await t.view.user.scroll(t.view.getByText("note 39"), -60);
      await t.settle();
      await t.view.findByText(/Jump to live/u);
      await t.actions.run("transcript.jumpTail");
      await t.settle();
      expect(t.view.frame()).toContain("note 39");
    } finally {
      await t.done();
    }
  });

  it("changing transcript.style live changes the layout", async () => {
    const t = await mount(
      {},
      { setup: (client) => client.push(...message("m1", "user", "hello there")) },
    );
    try {
      const chat = columnOf(t.view.frame(), "hello there");
      t.config.set((c) => ({ ...c, transcript: { ...c.transcript, style: "flat" } }));
      await t.settle();
      expect(chat).toBeGreaterThan(columnOf(t.view.frame(), "hello there"));
      expect(t.view.frame()).toContain("You");
      t.config.set((c) => ({ ...c, transcript: { ...c.transcript, roleLabels: false } }));
      await t.settle();
      expect(t.view.frame()).not.toContain("You");
    } finally {
      await t.done();
    }
  });

  it("bubbleWidth limits how far left a long chat bubble starts", async () => {
    const long = Array.from({ length: 16 }, (_, i) => `word${i}`).join(" ");
    const startColumn = async (width: string) => {
      const t = await mount(
        { transcript: { bubbleWidth: width } },
        { setup: (client) => client.push(...message("m1", "user", long)) },
      );
      try {
        return columnOf(t.view.frame(), "word0");
      } finally {
        await t.done();
      }
    };
    expect(await startColumn("1/2")).toBeGreaterThan(await startColumn("full"));
  });

  it("draws tool cards across the bubble, with the whole path and diff line", async () => {
    const t = await mount(
      {},
      {
        columns: 120,
        rows: 30,
        withTools: true,
        setup: (client) => {
          client.push(
            ...message("u", "user", "please update the notes"),
            {
              sessionId: S,
              seq: ++seq,
              type: "message.started",
              messageId: "tools",
              role: "assistant",
            },
            {
              sessionId: S,
              seq: ++seq,
              type: "toolcall.started",
              messageId: "tools",
              toolCallId: "r",
              name: "read",
              input: '{"path":"allowed/notes.txt"}',
            },
            {
              sessionId: S,
              seq: ++seq,
              type: "toolcall.started",
              messageId: "tools",
              toolCallId: "e",
              name: "edit",
              input: JSON.stringify({
                path: "allowed/notes.txt",
                diff: "@@ -1,1 +1,1 @@\n-before\n+after approved edit",
              }),
            },
          );
        },
      },
    );
    try {
      await t.settle();
      const frame = t.view.frame();
      expect(frame).toMatch(/read\s+allowed\/notes\.txt/u);
      expect(frame).toMatch(/edit\s+allowed\/notes\.txt/u);
      expect(frame).toContain("+ after approved edit");
    } finally {
      await t.done();
    }
  });
});
