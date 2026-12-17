import { type ReactElement, type ReactNode } from "react";
import type { Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { BUBBLE_WIDTH, PADDING_Y } from "./bubble-style.ts";
import { avatarGlyph } from "./chat-look.ts";
import { ZenBox } from "../../ui/zen-box.tsx";
import { promptMarker } from "../composer/marker.ts";
import { TurnHeader } from "./turn-header.tsx";
import type { TurnMetas } from "./turn-meta.ts";

/**
 * A message in the zen interface: an optional author line, the content, an optional time line.
 * The reader's words are the filled block (`bg-surface`); the reply is plain text. Settings that
 * would change Zen's out-of-box look are read through the `transcript.zen*` ones.
 */
export function ZenFrame({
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
  const m = config.zenMessages;
  const t = config.transcript;
  const user = role === "user";
  const layout = useTranscriptLayout();
  const marker = promptMarker(config.composer.marker, config.appearance.ascii, true);
  const right = user && layout.userAlign === "right";
  const side = right ? "justify-end" : "justify-start";
  const name = user ? t.userLabel : t.assistantLabel;
  const glyph = avatarGlyph(config.chat, theme.icons, role, name === "" ? role : name);
  const authored = m.roleLine === "inherit" && !continued;
  const timed = m.timestamps === "inherit" && !continued;
  const label = authored && user && t.roleLabels ? name : "";
  const mark = authored && !user ? glyph : "";
  // The box spans the cap less a cell, like the mock.
  const cap = BUBBLE_WIDTH[layout.bubbleWidth];
  const width = `w-full ${cap}`;
  const block = user
    ? `flex flex-col ${PADDING_Y[t.bubblePaddingY] ?? ""}`
    : "flex flex-col min-w-0 w-full";
  const header = timed && (
    <TurnHeader
      metas={turn.metas}
      id={turn.id}
      role={role}
      live={turn.live}
      waiting={turn.waiting === true}
      lead={false}
      nameless
      hideTime={config.chat.timestampWhen === "hover"}
    />
  );
  return (
    <div className="flex flex-col">
      {!user && (mark !== "" || header) && (
        <div className="flex flex-row gap-1">
          {mark !== "" && <span className="text-accent">{mark}</span>}
          {header}
        </div>
      )}
      {/* The mockup sizes the box from the column's edge, two cells outside the text. */}
      <div className={`flex flex-row ${side} ${user ? "-ml-col-2" : ""}`}>
        <div className={user ? `flex flex-col min-w-0 ${width}` : "flex flex-col min-w-0 w-full"}>
          {label !== "" && (
            <span className={`${theme.typography.chrome} text-subtle`}>{label}</span>
          )}
          {user ? (
            <ZenBox ascii={config.appearance.ascii} className={block}>
              <div className="flex flex-row gap-1">
                {marker !== "" && <span className="shrink-0 text-accent">{marker}</span>}
                <div className="flex flex-col flex-1 min-w-0">{children}</div>
                {header}
              </div>
            </ZenBox>
          ) : (
            <div className={block}>{children}</div>
          )}
        </div>
      </div>
    </div>
  );
}
