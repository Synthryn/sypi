import { ThemeProvider } from "sytui";
import { render } from "sytui/testing";
import { afterEach, describe, expect, it } from "vitest";
import { shippedActionRegistry } from "../../../../helpers/shipped-actions.ts";
import { createSlotRegistry } from "../../../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { EnvironmentProvider } from "../../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { installFeatures } from "../../../../../apps/sypi/src/features/index.ts";
import { parentOf } from "../../../../../apps/sypi/src/features/tool-cards/nested-model.ts";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";

const S = "s1";
const found = buildCatalog(builtinThemes()).themes[0];
if (found === undefined) throw new Error("no theme");
const theme = found;
let seq = 0;
const call = (id: string, name: string, input: string): UiEvent => ({
  sessionId: S,
  seq: ++seq,
  type: "toolcall.started",
  messageId: id,
  toolCallId: id,
  name,
  input,
});

let view: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

async function mount(columns: number, rows: number, later: () => UiEvent[]) {
  const client = createClientStore({ schedule: () => () => undefined });
  const config = createStore(testConfig({ progress: { cardMotion: false } }));
  const slots = createSlotRegistry();
  installFeatures(
    {
      slots,
      client,
      app: createAppStore({ themeId: theme.id, runtime: undefined }),
      config,
      actions: shippedActionRegistry(),
    },
    [transcriptFeature, toolCards],
  );
  client.switchSession(S);
  client.push(
    {
      sessionId: S,
      seq: ++seq,
      type: "message.started",
      messageId: "u",
      role: "user",
    },
    {
      sessionId: S,
      seq: ++seq,
      type: "block.delta",
      messageId: "u",
      blockId: "ub",
      text: "go",
    },
    ...later(),
  );
  client.flush();
  view = await render(
    <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
      <SlotsProvider value={slots}>
        <EnvironmentProvider
          value={{
            theme,
            config: config.get(),
            actions: shippedActionRegistry(),
            graphics: false,
          }}
        >
          <Slot id="transcript" />
        </EnvironmentProvider>
      </SlotsProvider>
    </ThemeProvider>,
    { columns, rows, tailwind: { theme: tailwindThemeCss(theme) } },
  );
  await view.user.advanceTime(16);
  return { view, client };
}

const events = (): UiEvent[] => [
  call("p", "codemode__run", '{"code":"run it"}'),
  call("p::0", "read", '{"path":"config.toml"}'),
  call("p::1", "command", '{"command":"rm -rf build"}'),
  {
    sessionId: S,
    seq: ++seq,
    type: "toolcall.finished",
    toolCallId: "p::1",
    ok: false,
  },
];

describe("nested tool calls", () => {
  it("names the parent of a `<id>::<n>` call", () => {
    expect(parentOf("p::2")).toBe("p");
    expect(parentOf("a::0::1")).toBe("a::0");
    expect(parentOf("p")).toBeUndefined();
    expect(parentOf("p::x")).toBeUndefined();
  });

  it.each([
    [120, 30],
    [45, 60],
  ])("draws them once, under the parent, live and failed at %ix%i", async (columns, rows) => {
    const frame = (await mount(columns, rows, events)).view.frame();
    const lines = frame.split("\n");
    const at = (text: string) => lines.findIndex((line) => line.includes(text));
    expect(at("codemode_")).toBeGreaterThan(-1);
    expect(at("config.toml")).toBeGreaterThan(at("codemode_"));
    expect(at("rm -rf build")).toBeGreaterThan(at("config.toml"));
    // Indented below the parent, and each shows once (not again at the top level).
    const indent = (text: string) => (lines[at(text)] ?? "").search(/\S/u);
    expect(indent("config.toml")).toBeGreaterThan(indent("codemode_"));
    expect(frame.match(/config\.toml/gu)).toHaveLength(1);
    expect(frame).toContain("\u2717");
  });

  it("keeps a call whose parent is unknown at the top level", async () => {
    const frame = (
      await mount(80, 20, () => [call("q::0", "read", '{"path":"lone.txt"}')])
    ).view.frame();
    expect(frame).toContain("lone.txt");
  });

  it("draws a refused child as the refusal card, not as the tool it named", async () => {
    const frame = (
      await mount(120, 30, () => [
        call("p", "codemode__run", "{}"),
        { ...call("p::0", "read", "Denied \u00b7 Read secret.txt"), refused: true },
        {
          sessionId: S,
          seq: ++seq,
          type: "toolcall.finished",
          toolCallId: "p::0",
          ok: false,
        },
      ])
    ).view.frame();
    const row = frame.split("\n").find((line) => line.includes("secret.txt")) ?? "";
    expect(row).toMatch(/\bplugin +Denied · Read secret\.txt/iu);
    expect(row).not.toMatch(/\bread +Denied/iu);
  });

  it("opens a nested row on press", async () => {
    const m = await mount(120, 30, () => [
      call("p", "codemode__run", "{}"),
      call("p::0", "command", '{"command":"echo hi"}'),
      {
        sessionId: S,
        seq: ++seq,
        type: "toolcall.output",
        toolCallId: "p::0",
        text: "hi\n",
      },
      {
        sessionId: S,
        seq: ++seq,
        type: "toolcall.finished",
        toolCallId: "p::0",
        ok: true,
      },
    ]);
    expect(m.view.frame()).not.toContain("\nhi\n");
    m.client.toggleExpanded(S, "p::0");
    m.client.flush();
    await m.view.user.advanceTime(16);
    expect(
      m.view
        .frame()
        .split("\n")
        .some((row) => row.replaceAll(/[\u2580-\u259F]/gu, " ").trim() === "hi"),
    ).toBe(true);
  });
});
