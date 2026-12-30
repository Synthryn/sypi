import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { shallowEqualArray } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { gapY } from "../../ui/space.ts";
import { ToolCard } from "./card.tsx";
import { selectNested } from "./nested-model.ts";

/**
 * The calls made inside `toolCallId`: the same card as any other call, indented under it, each
 * opening on its own; live while they run.
 */
export function NestedCalls({
  client,
  toolCallId,
}: {
  readonly client: ClientStore;
  readonly toolCallId: string;
}): ReactElement | null {
  const kids = useStore(client, (s) => selectNested(s, toolCallId), shallowEqualArray);
  if (kids.length === 0) return null;
  return (
    <div className={`flex flex-col w-full ${gapY(1)} pl-4`}>
      {kids.map((id) => (
        <div key={id} className={`flex flex-col w-full ${gapY(1)}`}>
          <ToolCard client={client} toolCallId={id} kind={undefined} closed />
          <NestedCalls client={client} toolCallId={id} />
        </div>
      ))}
    </div>
  );
}
