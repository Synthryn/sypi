import type { ReactElement, ReactNode } from "react";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { asciiSafe } from "../tool-cards/card.tsx";
import { headerParts, TurnHeader } from "./turn-header.tsx";
import type { TurnMetas } from "./turn-meta.ts";

/** The reader's time of day, right-aligned in their block. */
function UserTime({ metas, id }: { readonly metas: Store<TurnMetas>; readonly id: string }) {
  const { config } = useEnvironment();
  const meta = useStore(metas, (all) => all[id]);
  if (meta === undefined) return null;
  const { time } = headerParts(
    meta,
    "user",
    config,
    Date.now(),
    false,
    false,
    config.chat.timestampWhen === "hover",
  );
  return time === undefined ? null : <span className="shrink-0 text-subtle">{time}</span>;
}

/**
 * A message in the minimal interface, as a CLI session writes it: the reader's words under their
 * name in a raised block with an accent edge and the time at its right; a reply under a one-line
 * header (glyph, model, duration, tokens, time). Same stores and settings as the full frame.
 */
export const CliFrame = ({
  role,
  turn,
  continued = false,
  children,
}: {
  readonly role: "user" | "assistant";
  readonly turn: {
    readonly metas: Store<TurnMetas>;
    readonly id: string;
    readonly live: boolean;
    readonly waiting?: boolean;
  };
  /** A later piece of a long turn: no author or time line of its own. */
  readonly continued?: boolean;
  readonly children: ReactNode;
}): ReactElement => {
  const { theme, config } = useEnvironment();
  const t = config.transcript;
  const ascii = config.appearance.ascii;
  if (role === "user") {
    return (
      <div className="flex flex-col w-full">
        {t.roleLabels && t.userLabel !== "" && (
          <span className={`${theme.typography.chrome} text-subtle pl-col-2`}>{t.userLabel}</span>
        )}
        <div className="flex flex-row w-full bg-raised border-l border-accent py-row-1">
          <div className="flex flex-row flex-1 min-w-0 gap-1 px-col-1">
            <div className="flex flex-col flex-1 min-w-0">{children}</div>
            <UserTime metas={turn.metas} id={turn.id} />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col w-full">
      {!continued && (
        <div className={`flex flex-row gap-1 ${theme.typography.chrome} text-subtle`}>
          <span className="text-accent">{asciiSafe(ascii, "\u25c6", "*")}</span>
          <TurnHeader
            metas={turn.metas}
            id={turn.id}
            role="assistant"
            live={turn.live}
            waiting={turn.waiting === true}
            lead={false}
            hideTime={config.chat.timestampWhen === "hover"}
            timeAfterSeparator
          />
        </div>
      )}
      {children}
    </div>
  );
};
