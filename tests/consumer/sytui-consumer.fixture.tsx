/** @jsxImportSource sytui */

import { createAppSource, createControllerSource } from "sytui";
import { AgentStream, AgentStreamController, Composer, Stack, TextInputController } from "sytui/ui";

const initialReply = "The answer";

export function createSytuiConsumerFixture() {
  const draft = new TextInputController({ multiline: true, maxLength: 4096 });
  const stream = new AgentStreamController({
    entries: [
      {
        id: "assistant",
        kind: "assistant",
        status: "running",
        title: "assistant",
        content: initialReply,
      },
    ],
  });
  const source = createControllerSource({
    controllers: { stream },
    source: createAppSource({
      initialState: null,
      render: (_state, context) => {
        const columns = context?.viewport.columns ?? 40;
        return (
          <Stack direction="column">
            <AgentStream controller={stream} columns={columns} label="Assistant response" />
            <Composer controller={draft} columns={columns} label="Message" />
          </Stack>
        );
      },
    }),
  });

  return { draft, source, stream };
}
