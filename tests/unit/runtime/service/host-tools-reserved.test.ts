import { expect, it, vi } from "vitest";
import { call, hostTool, modelReply, startHost } from "./host-tools-run.fixture.ts";

// One name per non-Responses provider table, in that table's own entry shape.
const { only, extend } = vi.hoisted(() => ({
  only: {
    messages: "messages_only",
    chat: "chat_only",
    bedrock: "bedrock_only",
    gemini: "gemini_only",
  },
  extend: (entry: unknown) => async (original: () => Promise<unknown>) => {
    const module = (await original()) as { TOOL_DEFINITIONS: readonly unknown[] };
    return { ...module, TOOL_DEFINITIONS: [...module.TOOL_DEFINITIONS, entry] };
  },
}));
vi.mock("../../../../packages/runtime/src/agent/messages-file-turn.ts", (o) =>
  extend({ name: only.messages })(o),
);
vi.mock("../../../../packages/runtime/src/agent/chat-completions-file-turn.ts", (o) =>
  extend({ function: { name: only.chat } })(o),
);
vi.mock("../../../../packages/runtime/src/agent/bedrock-file-turn.ts", (o) =>
  extend({ toolSpec: { name: only.bedrock } })(o),
);
vi.mock("../../../../packages/runtime/src/agent/generate-content-file-turn.ts", (o) =>
  extend({ functionDeclarations: [{ name: only.gemini }] })(o),
);

it("refuses, at set time, a name that only a non-Responses provider table offers", async () => {
  const h = await startHost((_n) => modelReply(undefined));
  try {
    const names = Object.values(only);
    expect(names).toHaveLength(4);
    for (const name of names) {
      const reply = await call(h.host, "client.hosttools.set", {
        tools: [hostTool(name)],
      });
      expect(reply).toMatchObject({ error: { message: expect.stringContaining(`"${name}"`) } });
    }
  } finally {
    await h.close();
  }
}, 30_000);
