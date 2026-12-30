import type { ReactElement, ReactNode } from "react";
import { CodeBlock, MARKDOWN_CLASSES, MARKDOWN_DEFAULTS } from "@synthryn/sytui";
import { MarkedText, pieces, shownMatches, useMarkLook } from "../find-bar/marked.tsx";
import { foundIn, type Found } from "../find-bar/marks.ts";
import { addressOfLink } from "./address-links.ts";
import { codeOf, imageLabel, type MarkdownNode, type Prose } from "./visible.ts";
import type { ProseLook } from "./prose-look.ts";

type Wrap = (child: ReactElement, key: number) => ReactElement;
const BREAKABLE = "min-w-0 break-words";

/** Puts a stretch of text in the element and look of its formatting. */
const styled = (tag: string, className: string): Wrap =>
  function wrap(child, key) {
    const all = `${className} min-w-0`;
    if (tag === "strong")
      return (
        <strong key={key} className={all}>
          {child}
        </strong>
      );
    if (tag === "emphasis")
      return (
        <em key={key} className={all}>
          {child}
        </em>
      );
    if (tag === "strikethrough")
      return (
        <s key={key} className={all}>
          {child}
        </s>
      );
    return (
      <div key={key} className={all}>
        {child}
      </div>
    );
  };

/** A stretch of one word (or the space after it) in one style. */
interface Atom {
  readonly text: string;
  readonly mark: number | undefined;
  readonly wraps: readonly Wrap[];
  /** Drawn instead of the text: a code chip. */
  readonly chip?: ReactElement;
}

/**
 * Prose with its matches marked, in the look `Markdown` gives it. `Markdown` cannot mark a range,
 * so a part of a reply that holds a match is drawn here from the same parsed tree.
 */
export function MarkedProse({
  prose,
  found,
  look,
}: {
  readonly prose: Prose;
  readonly found: Found;
  readonly look: ProseLook;
}): ReactElement {
  const classes = { ...MARKDOWN_CLASSES, ...look.classes };
  const { markers, alertTitle } = MARKDOWN_DEFAULTS;
  const tone = useMarkLook(found);
  const matches = shownMatches(found);

  const cut = (node: MarkdownNode, text: string) => {
    const from = prose.starts.get(node) ?? 0;
    return pieces(prose.text, from, from + text.length, matches);
  };

  function inline(nodes: readonly MarkdownNode[]): ReactNode {
    // Text alone without a match is one run, as in `Markdown`: an element per word adds up.
    if (nodes.every((node) => node.kind === "text" || node.kind === "softBreak")) {
      const plain = nodes.map((node) => (node.kind === "text" ? node.text : " "));
      if (nodes.every((node, at) => cut(node, plain[at] ?? "").every((p) => p.mark === undefined)))
        return <span selectable>{plain.join("")}</span>;
    }
    const rows: ReactElement[] = [];
    let word: Atom[] = [];
    const flush = (): void => {
      if (word.length === 0) return;
      rows.push(
        <div key={rows.length} className="inline-flex flex-row min-w-0 max-w-full">
          {word.map((atom, at) =>
            atom.wraps.reduceRight<ReactElement>(
              (child, wrap) => wrap(child, at),
              atom.chip ?? (
                <span
                  key={at}
                  selectable
                  className={`whitespace-pre-wrap ${BREAKABLE} ${tone(atom.mark)}`}
                >
                  {atom.text}
                </span>
              ),
            ),
          )}
        </div>,
      );
      word = [];
    };
    const space = (mark: number | undefined, wraps: readonly Wrap[]): void => {
      const last = word.at(-1);
      if (last !== undefined && !last.chip && last.mark === mark && last.wraps === wraps)
        word[word.length - 1] = { ...last, text: `${last.text} ` };
      else word.push({ text: " ", mark, wraps });
      flush();
    };
    const words = (node: MarkdownNode, text: string, wraps: readonly Wrap[]): void => {
      for (const piece of cut(node, text))
        for (const token of piece.text.split(/(\s+)/u)) {
          if (token === "") continue;
          if (/^\s+$/u.test(token)) space(piece.mark, wraps);
          else word.push({ text: token, mark: piece.mark, wraps });
        }
    };
    const link = (node: MarkdownNode): Wrap => {
      const address = addressOfLink(node.text) !== undefined;
      const { open } = look;
      if (!address && !/^(?:https?|mailto):[!-~]+$/iu.test(node.text))
        return styled("link", classes.link);
      return function wrap(child, key) {
        return (
          <a
            key={key}
            href={node.text}
            className={`${classes.link} min-w-0`}
            tabIndex={-1}
            {...(address && open !== undefined ? { onClick: () => open(node.text) } : {})}
          >
            {child}
          </a>
        );
      };
    };
    const walk = (children: readonly MarkdownNode[], wraps: readonly Wrap[]): void => {
      for (const node of children) {
        if (node.kind === "text") words(node, node.text, wraps);
        else if (node.kind === "softBreak") space(cut(node, " ")[0]?.mark, wraps);
        else if (node.kind === "hardBreak") {
          flush();
          rows.push(<br key={rows.length} />);
        } else if (node.kind === "inlineCode") {
          word.push({
            text: node.text,
            mark: undefined,
            wraps,
            chip: (
              <div
                key={word.length}
                className={`flex flex-row flex-wrap min-w-0 ${classes.inlineCode}`}
              >
                {cut(node, node.text).map((piece, at) => (
                  <span
                    key={at}
                    selectable
                    className={`font-mono whitespace-pre-wrap ${BREAKABLE} ${tone(piece.mark)}`}
                  >
                    {piece.text}
                  </span>
                ))}
              </div>
            ),
          });
        } else if (node.kind === "image") {
          words(node, imageLabel(node), [...wraps, styled("image", classes.image)]);
        } else if (
          node.kind === "strong" ||
          node.kind === "emphasis" ||
          node.kind === "strikethrough"
        ) {
          walk(node.children, [...wraps, styled(node.kind, classes[node.kind])]);
        } else if (node.kind === "link") walk(node.children, [...wraps, link(node)]);
        else walk(node.children, wraps);
      }
    };
    walk(nodes, []);
    flush();
    return rows;
  }

  function list(node: MarkdownNode, key: number, depth: number): ReactElement {
    const marks = node.children.map((item, at) => {
      if (item.info !== "")
        return item.info === "checked" ? markers.taskChecked : markers.taskUnchecked;
      if (node.flag) return `${node.level + at}${markers.orderedSuffix}`;
      return markers.bullets[Math.min(depth, markers.bullets.length - 1)] ?? "";
    });
    const cells = Math.max(...marks.map((mark) => mark.length));
    const items = node.children.map((item, at) => (
      <li key={at} className={classes.item}>
        <span className={`${classes.itemMarker} w-[${cells}ch] shrink-0 text-right`}>
          {marks[at]}
        </span>
        <div className={`${classes.itemBody} min-w-0`}>{blocks(item.children, depth + 1)}</div>
      </li>
    ));
    return node.flag ? (
      <ol key={key} className={classes.orderedList}>
        {items}
      </ol>
    ) : (
      <ul key={key} className={classes.list}>
        {items}
      </ul>
    );
  }

  function table(node: MarkdownNode, key: number): ReactElement {
    const aligns = node.info.split(",");
    const row = (line: MarkdownNode, at: number): ReactElement => (
      <tr key={at} className={classes.tableRow}>
        {line.children.map((cell, column) => {
          const align = aligns[column];
          const side =
            align === "center"
              ? classes.alignCenter
              : align === "right"
                ? classes.alignRight
                : classes.alignLeft;
          return line.flag ? (
            <th key={column} className={`${classes.tableHeaderCell} ${side} ${BREAKABLE}`}>
              {inline(cell.children)}
            </th>
          ) : (
            <td key={column} className={`${classes.tableCell} ${side} ${BREAKABLE}`}>
              {inline(cell.children)}
            </td>
          );
        })}
      </tr>
    );
    const [head, ...body] = node.children;
    return (
      <table key={key} className={classes.table}>
        {head !== undefined && <thead className={classes.tableHead}>{row(head, 0)}</thead>}
        <tbody className={classes.tableBody}>{body.map(row)}</tbody>
      </table>
    );
  }

  function code(node: MarkdownNode, key: number): ReactElement {
    const text = codeOf(node);
    const within = foundIn(found, prose.starts.get(node) ?? 0, text.length);
    return within === undefined ? (
      <CodeBlock
        key={key}
        {...look.codeBlock}
        code={text}
        language={node.info.split(/\s+/u)[0] ?? ""}
      />
    ) : (
      <MarkedText key={key} text={text} found={within} code />
    );
  }

  function heading(node: MarkdownNode, key: number): ReactElement {
    const level = Math.min(6, Math.max(1, node.level)) as 1 | 2 | 3 | 4 | 5 | 6;
    const Tag = `h${level}` as const;
    return (
      <Tag
        key={key}
        className={`${classes[`heading${level}`]} ${BREAKABLE}`}
        {...(level <= look.headings ? { textScale: 2 } : {})}
      >
        {inline(node.children)}
      </Tag>
    );
  }

  function blocks(nodes: readonly MarkdownNode[], depth: number): ReactElement[] {
    return nodes.map((node, key) => {
      if (node.kind === "heading") return heading(node, key);
      if (node.kind === "list") return list(node, key, depth);
      if (node.kind === "table") return table(node, key);
      if (node.kind === "codeBlock") return code(node, key);
      if (node.kind === "thematicBreak") return <hr key={key} className={classes.thematicBreak} />;
      if (node.kind === "blockQuote")
        return (
          <div key={key} className={classes.blockQuote}>
            {node.info !== "" && (
              <span className={classes.alertTitle}>{alertTitle(node.info)}</span>
            )}
            {blocks(node.children, depth)}
          </div>
        );
      return (
        <p key={key} className={`${classes.paragraph} ${BREAKABLE}`}>
          {inline(node.kind === "paragraph" ? node.children : [node])}
        </p>
      );
    });
  }

  return <div className={classes.root}>{blocks(prose.nodes, 0)}</div>;
}
