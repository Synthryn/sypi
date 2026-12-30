import { LongCode, LongMarkdown } from "../../ui/long-text-view.tsx";
import { memo, useMemo, useRef, useState, type ReactElement } from "react";
import { Chart, useRenderContext } from "@synthryn/sytui";
import { Button } from "../../ui/button.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { codeBlockProps, markdownGap } from "./chat-look.ts";
import { MarkedText, shownMatches } from "../find-bar/marked.tsx";
import { foundIn, type Found } from "../find-bar/marks.ts";
import { MarkedProse } from "./marked-prose.tsx";
import { useProseLook, useProseSource } from "./prose-look.ts";
import type { VisiblePart } from "./visible.ts";
import { contextMenus } from "../context-menu/controller.ts";
import { runItem } from "../context-menu/run.ts";
import { barItems } from "../message-actions/bar.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { keepSegments, segments, type CodeBlock as Block, type Segment } from "./code-blocks.ts";
import { chartTables, type TablePiece } from "./table-chart.ts";
import { ADDRESS_SCHEMES } from "./address-links.ts";
import { DiagramBlock, diagramKind } from "../diagrams/view.tsx";
import { fill } from "../../text/template.ts";

/**
 * One fenced block under its header row: the language at the start and, while the pointer is over
 * the block or it has focus, the context menu's code items as small buttons. A block still
 * streaming has the same header row and no buttons, so nothing moves when its fence closes.
 */
function Fenced({
  client,
  block,
  index,
  unclosed = false,
  found,
}: {
  readonly client: ClientStore;
  readonly block: Block;
  readonly index: number;
  /** The fence is still open: there is no finished block to act on. */
  readonly unclosed?: boolean;
  /** The matches in the code while the find bar is searching. */
  readonly found?: Found | undefined;
}): ReactElement {
  const { config, theme, graphics } = useEnvironment();
  const copy = useCopy();
  const [over, setOver] = useState(false);
  const [held, setHeld] = useState(false);
  const ui = config.copy;
  const tools = ui.toolbar !== "off" && ui.toolbarItems.trim() !== "";
  const on = tools && !unclosed;
  const visible = on && (ui.toolbar === "always" || held || (ui.toolbar === "hover" && over));
  const labels: Readonly<Record<string, string>> = {
    "code.copy": ui.code,
    "code.run": ui.codeRun,
    "code.apply": ui.codeApply,
    "code.save": ui.codeSave,
    "code.open": ui.codeOpen,
  };
  const items = visible
    ? barItems(
        contextMenus.registry.resolve([{ kind: "code", payload: { ...block, index } }], {
          config,
          copy,
        }),
        ui.toolbarItems,
      )
    : [];
  const buttons = items.flatMap((item) => {
    const text = fill(labels[item.id] ?? item.label, { language: block.language, n: index })
      .replace(/\s+/gu, " ")
      .trim();
    return text === "" ? [] : [{ item, text }];
  });
  const named = ui.showLanguage && block.language !== "";
  // Buttons that are always there will need the row once the fence closes: it is there from the start.
  const header =
    named ||
    buttons.length > 0 ||
    (tools && (ui.toolbarReserveRow || (unclosed && ui.toolbar === "always")));
  const side = ui.toolbarAlign === "end" ? "justify-between" : "justify-start";
  // The header row and the code share one rounded surface, like a card with a title strip.
  const surface = { card: "bg-card", sunk: "bg-canvas", none: "" }[config.chat.codeBackground];
  return (
    <div
      data-testid={`code-block-${index}`}
      className={`flex flex-col w-full max-w-full overflow-hidden ${surface} rounded-block`}
      {...(on
        ? {
            // A toolbar that is not always drawn opens on focus, so the block must be reachable by Tab.
            ...(ui.toolbar !== "always" ? { tabIndex: 0 } : {}),
            onHoverStart: () => setOver(true),
            onHoverEnd: () => setOver(false),
            onFocusWithin: () => setHeld(true),
            onBlurWithin: () => setHeld(false),
          }
        : {})}
    >
      {header && (
        <div
          className={`flex flex-row items-center w-full px-4 ${graphics ? "pt-1" : "pt-row-1"} ${side} ${theme.spacing[config.density].gap}`}
          aria-label={ui.toolbarLabel}
        >
          {/* Cells draw a chip's rounded ends half a column wide: there the name stands bare on the code's column. */}
          <div
            className={`${theme.typography.footnote} text-subtle ${named && graphics ? "bg-raised rounded-chip px-chip-x" : ""}`}
          >
            {named ? block.language : " "}
          </div>
          <div className={`flex flex-row ${theme.spacing[config.density].gap}`}>
            {buttons.map(({ item, text }) => (
              <Button
                key={item.key}
                testId={`code-${item.id}-${index}`}
                label={text}
                variant="quiet"
                size="compact"
                iconOnly={false}
                onPress={() => void runItem(client, config, item)}
              />
            ))}
          </div>
        </div>
      )}
      {found === undefined ? (
        <LongCode
          code={block.code}
          language={block.language}
          {...codeBlockProps(config.chat, config.transcript.codeLineNumbers, header && !graphics)}
          showLanguage={false}
          copyButton={false}
        />
      ) : (
        <div className="flex flex-col px-4">
          <MarkedText text={block.code} found={found} code />
        </div>
      )}
    </div>
  );
}

/** Memoised: a finished block of a reply that still streams is not rendered again. */
const Part = memo(function Part({
  client,
  block,
  index,
  unclosed,
}: {
  readonly client: ClientStore;
  readonly block: Block;
  readonly index: number;
  readonly unclosed: boolean;
}): ReactElement {
  const code = <Fenced client={client} block={block} index={index} unclosed={unclosed} />;
  // No diagram redrawn per token: it is drawn once, when the fence closes.
  const kind = unclosed ? undefined : diagramKind(block.language);
  return kind === undefined ? code : <DiagramBlock kind={kind} block={block} code={code} />;
});

/** The prose of a reply between two fenced blocks. */
const Prose = memo(function Prose({
  text,
  streaming,
}: {
  readonly text: string;
  readonly streaming: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const { classes, codeBlock, headings, open } = useProseLook();
  const drawn = useProseSource();
  const { columns } = useRenderContext().viewport;
  // A table is charted once its text is whole: a streaming table would redraw a chart per row.
  const pieces: readonly TablePiece[] =
    config.diagrams.tableCharts && !streaming
      ? chartTables(text, config.diagrams.tableChartRows)
      : [{ kind: "prose", text }];
  return (
    <>
      {pieces.map((piece, sub) => {
        if (piece.kind === "chart")
          return (
            <Chart
              key={sub}
              label={piece.chart.title}
              points={piece.chart.points}
              height={config.diagrams.tableChartHeight}
              width={Math.min(60, Math.max(20, columns - 8))}
            />
          );
        return (
          <LongMarkdown
            key={sub}
            source={drawn(piece.text)}
            streaming={streaming}
            {...(open !== undefined ? { onOpenLink: open, appLinkSchemes: ADDRESS_SCHEMES } : {})}
            codeBlock={codeBlock}
            scaleHeadings={headings}
            {...(classes === undefined ? {} : { classes })}
          />
        );
      })}
    </>
  );
});

export function MessageMarkdown({
  client,
  text,
  streaming,
}: {
  readonly client: ClientStore;
  readonly text: string;
  readonly streaming: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const before = useRef<readonly Segment[]>([]);
  const parts = useMemo(
    () => keepSegments(before.current, segments(text, streaming)),
    [text, streaming],
  );
  before.current = parts;
  return (
    <div className={`flex flex-col ${markdownGap(config.chat)}`}>
      {parts.map((part, at) =>
        // Parts have no identity but their position in the text.
        part.kind === "code" ? (
          <Part
            key={at}
            client={client}
            block={part.block}
            index={part.index}
            unclosed={part.unclosed}
          />
        ) : (
          <Prose key={at} text={part.text} streaming={streaming} />
        ),
      )}
    </div>
  );
}

/** A reply while the find bar marks it: drawn as always, but for the parts that hold a match. */
export function MarkedReply({
  client,
  parts,
  found,
}: {
  readonly client: ClientStore;
  readonly parts: readonly VisiblePart[];
  readonly found: Found;
}): ReactElement {
  const { config } = useEnvironment();
  const look = useProseLook();
  // The limit on drawn matches is for the whole reply, not for each part.
  const { first, ranges } = shownMatches(found);
  const shown: Found = {
    ranges,
    current: found.current === undefined ? undefined : found.current - first,
  };
  return (
    <div className={`flex flex-col ${markdownGap(config.chat)}`}>
      {parts.map((part, at) => {
        const within = foundIn(shown, part.from, part.text.length);
        if (part.kind === "prose")
          return within === undefined ? (
            <Prose key={at} text={part.source} streaming={false} />
          ) : (
            <MarkedProse key={at} prose={part.prose} found={within} look={look} />
          );
        const { block, index, unclosed } = part.part;
        return within === undefined ? (
          <Part key={at} client={client} block={block} index={index} unclosed={unclosed} />
        ) : (
          <Fenced key={at} client={client} block={block} index={index} found={within} />
        );
      })}
    </div>
  );
}
