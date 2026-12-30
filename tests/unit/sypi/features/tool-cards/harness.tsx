import { Slot } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { mountFeature } from "../testing.tsx";
import { toolCards } from "../../../../../apps/sypi/src/features/tool-cards/index.tsx";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

/** Unmounts the cards the last `mount` drew. */
export async function unmountCards(): Promise<void> {
  await mounted?.view.unmount();
  mounted = undefined;
}

export interface Tool {
  readonly id: string;
  readonly name: string;
  readonly input: string;
  readonly output?: string;
  readonly ok?: boolean;
  /** `output` is the runtime's own line for a call whose output it did not keep. */
  readonly noResult?: true;
  /** The runtime could not confirm the outcome. */
  readonly unknown?: boolean;
  readonly exitCode?: number;
  /** The call never ran: a package, a permission rule or the person refused it. */
  readonly refused?: true;
}

const slotOf = (name: string): string =>
  `tool.card.${name.toLowerCase().replace(/[^a-z0-9-]+/gu, "-")}`;

/** The frame row holding `text`. */
export const rowWith = (frame: string, text: string): string =>
  frame.split("\n").find((row) => row.includes(text)) ?? "";

export async function mount(
  tools: readonly Tool[],
  settings: Record<string, Record<string, unknown>> = {},
  graphics = false,
  rows?: number,
  columns?: number,
  before?: NonNullable<Parameters<typeof mountFeature>[2]>["before"],
) {
  const m = await mountFeature(toolCards, ["stop"], {
    // Cards open at once here; the height animation has its own test.
    settings: { ...settings, progress: { cardMotion: false, ...settings["progress"] } },
    graphics,
    ...(rows === undefined ? {} : { rows }),
    ...(columns === undefined ? {} : { columns }),
    ...(before === undefined ? {} : { before }),
  });
  mounted = m;
  m.client.switchSession("s1");
  let seq = 0;
  m.emit({
    type: "message.started",
    sessionId: "s1",
    seq: ++seq,
    messageId: "m1",
    role: "assistant",
  });
  for (const tool of tools) {
    m.emit({
      type: "toolcall.started",
      sessionId: "s1",
      seq: ++seq,
      messageId: "m1",
      toolCallId: tool.id,
      name: tool.name,
      input: tool.input,
      ...(tool.refused === true ? { refused: true } : {}),
    });
    if (tool.output !== undefined) {
      m.emit({
        type: "toolcall.output",
        sessionId: "s1",
        seq: ++seq,
        toolCallId: tool.id,
        text: tool.output,
        ...(tool.noResult === true ? { noResult: true } : {}),
      });
    }
    if (tool.ok !== undefined) {
      m.emit({
        type: "toolcall.finished",
        sessionId: "s1",
        seq: ++seq,
        toolCallId: tool.id,
        ok: tool.ok,
        ...(tool.unknown === true ? { unknown: true } : {}),
        ...(tool.exitCode === undefined ? {} : { exitCode: tool.exitCode }),
      });
    }
  }
  m.slots.register({
    slot: "stop",
    owner: "test",
    op: { kind: "add" },
    render: () => (
      <>
        {tools.map((tool) => (
          <Slot key={tool.id} id={slotOf(tool.name)} props={{ toolCallId: tool.id }} />
        ))}
      </>
    ),
  });
  await m.settle();
  return m;
}

export const numbered = (n: number, word = "line"): string =>
  Array.from({ length: n }, (_, i) => `${word} ${i + 1}`).join("\n");

export const toggle = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
