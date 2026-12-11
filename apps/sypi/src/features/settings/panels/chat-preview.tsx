import { useEffect, useMemo, useState, type ReactElement } from "react";
import { createActionRegistry } from "../../../actions/registry.ts";
import type { SettingDefinition } from "../../../config/registry.ts";
import { configFromGetter } from "../../../config/schema.ts";
import { Header } from "../../../shell/header.tsx";
import { createSlotRegistry } from "../../../slots/registry.ts";
import { SlotsProvider } from "../../../slots/slot.tsx";
import type { UiEvent } from "../../../state/events.ts";
import { createClientStore } from "../../../state/client-store.ts";
import { useStore } from "../../../state/store.ts";
import { createStore } from "../../../state/create-store.ts";
import { EnvironmentProvider, useEnvironment } from "../../../theme/context.tsx";
import { SectionHeader } from "../../../ui/surfaces.tsx";
import { px } from "../../../ui/space.ts";
import { useMetrics } from "../../../ui/metrics.ts";
import { ComposerFrame } from "../../composer/frame.tsx";
import { MessageItem } from "../../transcript/message.tsx";
import { declareMessages } from "../../transcript/index.ts";
import type { TurnMetas } from "../../transcript/turn-meta.ts";
import { declareCards } from "../../tool-cards/index.tsx";
import { LayoutMap } from "./layout-preview.tsx";
import type { PanelContext } from "./types.ts";

const SESSION = "preview";
const REPLY = ["Changed `src/app.ts`:", "", "```ts", "export const answer = 42;", "```"].join("\n");

/** A small conversation held in its own store, drawn by the real message and tool card views. */
function createSample() {
  const now = Date.now();
  const client = createClientStore({ schedule: () => () => undefined });
  const slots = createSlotRegistry();
  const metas = createStore<TurnMetas>({
    user: { at: now - 150_000 },
    reply: {
      at: now - 140_000,
      model: "model",
      startedAt: now - 150_000,
      endedAt: now - 140_000,
      tokens: 1200,
    },
  });
  declareMessages(slots, client, metas);
  declareCards(slots, client);
  client.switchSession(SESSION);
  let seq = 0;
  const base = () => ({ sessionId: SESSION, seq: ++seq });
  const events: UiEvent[] = [
    { ...base(), type: "message.started", messageId: "user", role: "user" },
    {
      ...base(),
      type: "block.delta",
      messageId: "user",
      blockId: "u1",
      text: "Rename the helper.",
    },
    { ...base(), type: "message.started", messageId: "reply", role: "assistant" },
    {
      ...base(),
      type: "block.delta",
      messageId: "reply",
      blockId: "r0",
      kind: "thinking",
      text: "Look for the helper's callers first.",
    },
    { ...base(), type: "block.delta", messageId: "reply", blockId: "r1", text: REPLY },
    {
      ...base(),
      type: "toolcall.started",
      messageId: "reply",
      toolCallId: "t1",
      name: "command",
      input: "ls src",
    },
    { ...base(), type: "toolcall.output", toolCallId: "t1", text: "app.ts\nui.ts" },
    { ...base(), type: "toolcall.finished", toolCallId: "t1", ok: true, exitCode: 0 },
  ];
  client.push(...events);
  client.flush();
  return { client, slots };
}

/**
 * Draws `children` under the settings as the page would save them, over an empty action registry so
 * a press inside the preview does nothing outside it.
 */
function Staged({ ctx, children }: { ctx: PanelContext; children: ReactElement }): ReactElement {
  const environment = useEnvironment();
  const pending = useStore(ctx.page.state, (state) => state.pending);
  const revision = useStore(ctx.page.state, (state) => state.revision);
  const [actions] = useState(createActionRegistry);
  const config = useMemo(
    () =>
      configFromGetter(
        <T,>(definition: SettingDefinition<T>): T =>
          (ctx.page.get(definition.id) ?? definition.default) as T,
        "",
      ),
    // The page re-reads its staged values whenever either changes.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `pending` and `revision` are invalidation triggers; the page is read through `ctx.page.get`
    [ctx.page, pending, revision],
  );
  return (
    <EnvironmentProvider value={{ ...environment, config, actions }}>
      {children}
    </EnvironmentProvider>
  );
}

function Conversation(): ReactElement {
  const [sample] = useState(createSample);
  useEffect(() => () => sample.client.dispose(), [sample]);
  return (
    <SlotsProvider value={sample.slots}>
      <div className="flex flex-col bg-canvas">
        <MessageItem client={sample.client} messageId="user" />
        <MessageItem client={sample.client} messageId="reply" />
      </div>
    </SlotsProvider>
  );
}

function Field(): ReactElement {
  const { config } = useEnvironment();
  return <span className="text-subtle">{config.labels.composerPlaceholder}</span>;
}

const PARTS = {
  chat: () => <Conversation />,
  composer: (ctx: PanelContext) => (
    <ComposerFrame
      app={ctx.app}
      list={null}
      field={<Field />}
      pastes={[]}
      notice={undefined}
      running={false}
      onSend={() => undefined}
      onStop={() => undefined}
    />
  ),
  header: (ctx: PanelContext) => <Header app={ctx.app} />,
  layout: () => <LayoutMap />,
} as const;

/** What Settings > Chat, Composer, Header and Layout show above their list: that part of the app, live. */
export function LivePreview({
  ctx,
  part,
}: {
  readonly ctx: PanelContext;
  readonly part: keyof typeof PARTS;
}): ReactElement {
  const { config } = useEnvironment();
  const { page } = useMetrics();
  const draw = PARTS[part];
  return (
    <div className="flex flex-col">
      <div className={px(page)}>
        <SectionHeader title={config.editors.preview} />
      </div>
      <Staged ctx={ctx}>{draw(ctx)}</Staged>
    </div>
  );
}
