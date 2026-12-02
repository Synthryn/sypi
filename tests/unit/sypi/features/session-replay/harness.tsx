import { setTimeout as sleep } from "node:timers/promises";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import { mountFeature } from "../testing.tsx";
import {
  REPLAY_OPEN,
  sessionReplay,
} from "../../../../../apps/sypi/src/features/session-replay/index.tsx";

const S = "s1";
let seq = 0;
const base = () => ({ sessionId: S, seq: ++seq });

export const DIFF = [
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,2 +1,2 @@",
  " keep",
  "-old line",
  "+new line",
].join("\n");

export const user = (id: string, text: string): UiEvent[] => [
  { ...base(), type: "message.started", messageId: id, role: "user" },
  { ...base(), type: "block.delta", messageId: id, blockId: `${id}b`, text },
];

export const reply = (id: string, text: string): UiEvent[] => [
  { ...base(), type: "message.started", messageId: id, role: "assistant" },
  { ...base(), type: "block.delta", messageId: id, blockId: `${id}b`, text },
];

/** A finished tool call on message `messageId`, measured at `ms`. */
export function tool(
  messageId: string,
  id: string,
  name: string,
  input: object,
  ms: number,
  ok = true,
): UiEvent[] {
  return [
    {
      ...base(),
      type: "toolcall.started",
      messageId,
      toolCallId: id,
      name,
      input: JSON.stringify(input),
    },
    { ...base(), type: "toolcall.output", toolCallId: id, text: `output of ${id}` },
    { ...base(), type: "toolcall.finished", toolCallId: id, ok },
    { ...base(), type: "tool.started", callId: id, tool: name, startedAt: 1000 },
    {
      ...base(),
      type: "tool.finished",
      callId: id,
      elapsedMs: ms,
      outcome: ok ? "completed" : "failed",
    },
  ];
}

export const approval = (id: string, toolCallId: string, prompt: string): UiEvent[] => [
  { ...base(), type: "approval.requested", approvalId: id, toolCallId, prompt },
  { ...base(), type: "approval.resolved", approvalId: id, approved: true },
];

/** Two turns: a read and an approved edit in the first, a failing command and a provider failure in the second. */
export const SESSION: readonly UiEvent[] = [
  { ...base(), type: "session.opened", title: "t" },
  ...user("u1", "fix the parser bug"),
  ...reply("a1", "I will read the file first"),
  ...tool("a1", "c1", "read", { path: "src/app.ts" }, 1200),
  ...tool("a1", "c2", "edit", { path: "src/app.ts", diff: DIFF }, 800),
  ...approval("p1", "c2", "Allow edit of src/app.ts?"),
  ...user("u2", "now run the tests"),
  ...reply("a2", "running them"),
  ...tool("a2", "c3", "bash", { command: "pnpm test" }, 3000, false),
  { ...base(), type: "message.started", messageId: "a3", role: "assistant" },
  { ...base(), type: "message.failed", messageId: "a3", reason: "provider went away" },
];

export async function mountReplay(
  events: readonly UiEvent[] = SESSION,
  options: {
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly columns?: number;
    readonly rows?: number;
  } = {},
) {
  const m = await mountFeature(sessionReplay, ["transcript", "composer"], {
    columns: options.columns ?? 140,
    rows: options.rows ?? 40,
    shellRows: true,
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    before: ({ slots }) => {
      slots.declare("transcript", () => <span>TRANSCRIPT</span>);
      slots.declare("composer", () => <span>COMPOSER</span>);
    },
  });
  m.client.switchSession(S);
  m.emit(...events);
  await m.settle();
  const revealed: string[] = [];
  m.actions.register({
    id: "transcript.reveal",
    title: "reveal",
    palette: false,
    run: (id) => void revealed.push(id ?? ""),
  });
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await sleep(0);
    await m.settle();
  };
  const open = async (argument?: string) => {
    const result = await m.actions.run(REPLAY_OPEN, argument);
    await m.settle();
    return result;
  };
  const flat = (): string => m.view.frame().replaceAll(/\s+/gu, " ");
  return { ...m, keys, open, flat, revealed };
}

export type MountedReplay = Awaited<ReturnType<typeof mountReplay>>;
