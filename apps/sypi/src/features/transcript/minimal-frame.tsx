import type { ReactElement, ReactNode } from "react";
import type { Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { BUBBLE_WIDTH, PADDING_Y } from "./bubble-style.ts";
import { avatarGlyph } from "./chat-look.ts";
import { asciiSafe } from "../tool-cards/card.tsx";
import { TurnHeader } from "./turn-header.tsx";
import type { TurnMetas } from "./turn-meta.ts";

/**
 * A message in the minimal interface: an optional author line, the content, an optional time line.
 * The reader's words are the filled block (`bg-surface`); the reply is plain text. Settings that
 * would change Minimal's out-of-box look are read through the `transcript.minimal*` ones.
 */
export function MinimalFrame({
  role,
  turn,
  continued = false,
  children,
}: {
  role: "user" | "assistant";
  turn: {
    readonly metas: Store<TurnMetas>;
    readonly id: string;
    readonly live: boolean;
    readonly waiting?: boolean;
  };
  /** A later piece of a long turn: no author or time line of its own. */
  continued?: boolean;
  children: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const m = config.minimalMessages;
  const t = config.transcript;
  const user = role === "user";
  const align = m.userAlign === "inherit" ? config.chat.userAlign : m.userAlign;
  const right = user && align === "right";
  const side = right ? "justify-end" : "justify-start";
  const name = user ? t.userLabel : t.assistantLabel;
  const glyph = avatarGlyph(config.chat, theme.icons, role, name === "" ? role : name);
  const author = m.roleLine === "inherit" && !continued && (glyph !== "" || t.roleLabels);
  // A right-hand block shrinks to its content, never past the cap; on the left it fills the row.
  const cap = m.bubbleWidth === "inherit" ? BUBBLE_WIDTH[t.bubbleWidth] : "max-w-full";
  const width = right || m.bubbleWidth === "inherit" ? cap : "w-full";
  const block = user
    ? `flex flex-col min-w-0 ${width} bg-raised px-col-1 ${PADDING_Y[t.bubblePaddingY] ?? ""}`
    : "flex flex-col min-w-0 w-full px-col-2";
  return (
    <div className="flex flex-col">
      {author && (
        <div className={`flex flex-row gap-1 ${side}`}>
          {glyph !== "" && <span className={user ? "text-ink" : "text-accent"}>{glyph}</span>}
          {t.roleLabels && (
            <span className={`${theme.typography.chrome} ${theme.typography.strong} text-subtle`}>
              {name}
            </span>
          )}
        </div>
      )}
      <div className={`flex flex-row ${side}`}>
        <div className={block}>
          {user ? (
            <div className="flex flex-row gap-1">
              <span className="shrink-0 text-accent">
                {asciiSafe(config.appearance.ascii, "\u203a", ">")}
              </span>
              <div className="flex flex-col flex-1 min-w-0">{children}</div>
            </div>
          ) : (
            children
          )}
        </div>
      </div>
      {m.timestamps === "inherit" && !continued && (
        <div className={`flex flex-row ${side}`}>
          <TurnHeader
            metas={turn.metas}
            id={turn.id}
            role={role}
            live={turn.live}
            waiting={turn.waiting === true}
            lead={false}
            hideTime={config.chat.timestampWhen === "hover"}
          />
        </div>
      )}
    </div>
  );
}
