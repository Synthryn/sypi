import { useMemo, useState, type ReactElement } from "react";
import { CodeBlock, Markdown } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { codeBlockProps, markdownClasses, markdownGap } from "./chat-look.ts";
import { contextMenus } from "../context-menu/controller.ts";
import { runItem } from "../context-menu/run.ts";
import { barItems } from "../message-actions/bar.tsx";
import { fill } from "../session-commands/model.ts";
import { useCopy } from "../tool-cards/copy.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { segments, type CodeBlock as Block } from "./code-blocks.ts";
import { DiagramBlock, diagramKind } from "../diagrams/view.tsx";

/** The widest a code block asks its bubble to be; the bubble's own maximum still wins. */
const MAX_CELLS = 100;

/**
 * One fenced block under its header row: the language at the start and, while the pointer is over
 * the block or it has focus, the context menu's code items as small buttons.
 */
function Fenced({
  client,
  block,
  index,
}: {
  readonly client: ClientStore;
  readonly block: Block;
  readonly index: number;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const copy = useCopy();
  const [over, setOver] = useState(false);
  const [held, setHeld] = useState(false);
  const ui = config.copy;
  const on = ui.toolbar !== "off" && ui.toolbarItems.trim() !== "";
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
  const header = named || buttons.length > 0 || (on && ui.toolbarReserveRow);
  // A bubble is as wide as its prose; the code view adds nothing to that, so say how wide it needs to be.
  const lines = block.code.split("\n");
  const gutter = config.transcript.codeLineNumbers ? String(lines.length).length + 2 : 0;
  const cells = Math.min(MAX_CELLS, gutter + 2 + Math.max(...lines.map((line) => line.length)));
  const side = ui.toolbarAlign === "end" ? "justify-between" : "justify-start";
  return (
    <div
      className={`flex flex-col w-full max-w-full ${config.chat.codeWrap ? "" : `min-w-[${cells}ch]`}`}
      {...(on
        ? {
            ...(ui.toolbar === "focus" ? { tabIndex: 0 } : {}),
            onHoverStart: () => setOver(true),
            onHoverEnd: () => setOver(false),
            onFocusWithin: () => setHeld(true),
            onBlurWithin: () => setHeld(false),
          }
        : {})}
    >
      {header && (
        <div
          className={`flex flex-row w-full ${side} ${theme.spacing[config.density].gap}`}
          aria-label={ui.toolbarLabel}
        >
          <span className={`${theme.typography.chrome} text-subtle`}>
            {named ? block.language : " "}
          </span>
          <div className={`flex flex-row ${theme.spacing[config.density].gap}`}>
            {buttons.map(({ item, text }) => (
              <button
                key={item.key}
                className={`px-1 ${theme.typography.chrome} text-subtle ${theme.radius.control} data-[hovered]:bg-muted data-[hovered]:text-ink data-[focus-visible]:bg-selected`}
                onClick={() => void runItem(client, config, item)}
              >
                {text}
              </button>
            ))}
          </div>
        </div>
      )}
      <CodeBlock
        code={block.code}
        language={block.language}
        {...codeBlockProps(config.chat, config.transcript.codeLineNumbers)}
        showLanguage={false}
        copyButton={false}
      />
    </div>
  );
}

/** A fenced block: a picture when it is a diagram, else (or when it cannot be drawn) code. */
function Part({
  client,
  block,
  index,
}: {
  readonly client: ClientStore;
  readonly block: Block;
  readonly index: number;
}): ReactElement {
  const code = <Fenced client={client} block={block} index={index} />;
  const kind = diagramKind(block.language);
  return kind === undefined ? code : <DiagramBlock kind={kind} block={block} code={code} />;
}

/** A reply's markdown, with each closed fenced block drawn by the code view under its header row. */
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
  const parts = useMemo(() => segments(text), [text]);
  const codeBlock = codeBlockProps(config.chat, config.transcript.codeLineNumbers);
  const classes = markdownClasses(config.chat);
  return (
    <div className={`flex flex-col ${markdownGap(config.chat)}`}>
      {parts.map((part, at) =>
        part.kind === "code" ? (
          // Parts have no identity but their position in the text.
          <Part key={at} client={client} block={part.block} index={part.index} />
        ) : (
          <Markdown
            key={at}
            source={part.text}
            streaming={streaming}
            codeBlock={codeBlock}
            {...(classes === undefined ? {} : { classes })}
          />
        ),
      )}
    </div>
  );
}
