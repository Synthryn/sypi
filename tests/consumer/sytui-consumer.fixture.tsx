/** @jsxImportSource @sytui/react */

import { AgentStream, Composer, Stack, useSyncExternalStore } from "@sytui/react";
import { AgentStreamController, TextInputController } from "sytui/ui";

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

  function View() {
    useSyncExternalStore(
      (notify) => stream.subscribe(notify),
      () => stream.snapshot,
    );
    useSyncExternalStore(
      (notify) => draft.subscribe(notify),
      () => draft.snapshot,
    );
    return (
      <Stack direction="column">
        <AgentStream controller={stream} label="Assistant response" />
        <Composer controller={draft} label="Message" />
      </Stack>
    );
  }

  return { draft, View, stream };
}
