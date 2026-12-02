import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import type { Query } from "../../../../../apps/sypi/src/features/find-bar/search.ts";

const S = "s1";
export const query = (text: string, rest: Partial<Query> = {}): Query => ({
  text,
  caseSensitive: false,
  regex: false,
  wholeWord: false,
  ...rest,
});

let seq = 0;
export const turn = (n: number, text: string, tool = false): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "message.started", messageId: `m${n}`, role: "assistant" },
  { sessionId: S, seq: ++seq, type: "block.delta", messageId: `m${n}`, blockId: `b${n}`, text },
  ...(tool
    ? ([
        {
          sessionId: S,
          seq: ++seq,
          type: "toolcall.started",
          messageId: `m${n}`,
          toolCallId: `t${n}`,
          name: "bash",
          input: `{"command":"grep needle"}`,
        },
        { sessionId: S, seq: ++seq, type: "toolcall.output", toolCallId: `t${n}`, text: "needle" },
      ] as const)
    : []),
];

export function session(count: number, text: (n: number) => string, tools = (_n: number) => false) {
  const client = createClientStore({ schedule: () => () => undefined });
  client.switchSession(S);
  const events: UiEvent[] = [
    { sessionId: S, seq: ++seq, type: "session.opened", title: "t" },
    ...Array.from({ length: count }, (_, n) => turn(n, text(n), tools(n))).flat(),
  ];
  client.push(...events);
  client.flush();
  return client;
}
