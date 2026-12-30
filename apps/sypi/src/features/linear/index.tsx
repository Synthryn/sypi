import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import type { Feature } from "../feature.ts";
import { createNarrator, HEAR_MORE, type Spoken } from "./narrator.ts";
import { Button } from "../../ui/button.tsx";
import { LINEAR_SUPPORTED } from "./support.ts";

/** After the first frame, which is what a region must appear after to be read. */
const GREET_AFTER_MS = 100;
const GREETING = "SyPi, linear mode. Type a message, then Enter. Tab moves between controls.";
/** Lines kept mounted: each is read when it appears, so old ones can go. */
const KEPT = 32;

interface Line extends Spoken {
  readonly id: number;
}

/**
 * One live region per line, so each is read whole and in order. Nothing is drawn in linear mode, so
 * where they sit does not matter.
 */
export function Narration({
  client,
  config,
  answered,
}: {
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  /** An approval was answered: its card, and the focus that was on it, are gone. */
  readonly answered: () => void;
}): ReactElement {
  // Empty at first: only a region that appears after the first frame is read.
  const [lines, setLines] = useState<readonly Line[]>([]);
  const [rest, setRest] = useState<Spoken["more"]>();
  const count = useRef(0);
  const say = useCallback((said: readonly Spoken[]): void => {
    if (said.length === 0) return;
    const added = said.map((line) => ({ ...line, id: ++count.current }));
    setLines((now) => [...now, ...added].slice(-Math.max(KEPT, added.length)));
  }, []);
  useEffect(() => {
    const narrate = createNarrator(() => config.get());
    const tell = (): void => {
      const said = narrate(client.get());
      say(said);
      const more = said.find((line) => line.more !== undefined)?.more;
      // The rest of a change is offered only while its approval waits.
      setRest((now) => {
        const next = more ?? now;
        const waits =
          next !== undefined &&
          client.get().entities.approvals[next.approvalId]?.status === "pending";
        return waits ? next : undefined;
      });
      if (said.some((line) => line.answered)) answered();
    };
    const greet = setTimeout(() => say([{ text: GREETING }]), GREET_AFTER_MS);
    tell();
    const stop = client.subscribe(tell);
    return () => {
      clearTimeout(greet);
      stop();
    };
  }, [client, config, answered, say]);
  const hearMore = (): void => {
    if (rest === undefined) return;
    const [page = "", ...pages] = rest.pages;
    say([{ text: page }]);
    setRest(pages.length === 0 ? undefined : { ...rest, pages });
  };
  return (
    <div className="absolute top-0 left-0 flex flex-col">
      {lines.map((line) => (
        <div key={line.id} role={line.urgent ? "alert" : "status"}>
          {line.text}
        </div>
      ))}
      {rest !== undefined && (
        <Button
          testId="linear-hear-more"
          label={HEAR_MORE}
          variant="quiet"
          iconOnly={false}
          onPress={hearMore}
        />
      )}
    </div>
  );
}

function WhenLinear(props: {
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly answered: () => void;
}): ReactElement | null {
  const linear = useStore(props.config, (c) => c.appearance.linear);
  return linear && LINEAR_SUPPORTED ? <Narration {...props} /> : null;
}

/** What linear mode says beyond the focused control: see {@link createNarrator}. */
export const linearFeature: Feature = {
  id: "linear-mode",
  install({ slots, client, config, actions }) {
    const answered = (): void => {
      if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
    };
    const bridge = slots.register({
      slot: "palette",
      owner: "linear-mode",
      op: { kind: "add" },
      render: () => <WhenLinear client={client} config={config} answered={answered} />,
    });
    return () => {
      if (bridge.ok) bridge.registration.dispose();
    };
  },
};
