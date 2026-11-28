import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { createContext, useContext, useEffect, useState, type ReactElement } from "react";
import { CodeBlock, useRenderContext } from "sytui";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import { fill } from "../extensions/kit.tsx";
import { FileImage } from "../images/results.tsx";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { panelRows } from "../../shell/shell-classes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip, Line } from "./grid.tsx";

type Of<K extends PublicClientNode["kind"]> = Extract<PublicClientNode, { kind: K }>;

/** The folders a package's pictures may come from: the workspace and the package's data folder. */
export const ImageRoots = createContext<readonly string[]>([process.cwd()]);

/** `path` taken from the first root that holds it, with links followed; `undefined` when none does. */
export async function pictureWithin(
  path: string,
  roots: readonly string[],
): Promise<string | undefined> {
  for (const root of roots) {
    try {
      const [base, real] = await Promise.all([
        realpath(root),
        realpath(isAbsolute(path) ? path : resolve(root, path)),
      ]);
      const inside = relative(base, real);
      if (inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)) return real;
    } catch {
      // not under this root, or not there: try the next
    }
  }
  return undefined;
}

const JUSTIFY = { left: "justify-start", right: "justify-end", center: "justify-center" } as const;

function DiffNode({ node }: { readonly node: Of<"diff"> }): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      {node.label !== "" && (
        <span className={`${theme.typography.strong} text-accent`}>{node.label}</span>
      )}
      <DiffBody diff={node.text} bare />
    </div>
  );
}

function TableNode({ node }: { readonly node: Of<"table"> }): ReactElement {
  const widths = node.columns.map((column, at) =>
    Math.min(
      36,
      node.rows.reduce((most, row) => Math.max(most, (row[at] ?? "").length), column.label.length),
    ),
  );
  const last = widths.length - 1;
  const cell = (at: number, content: ReactElement): ReactElement => (
    <div
      key={at}
      className={`flex flex-row ${JUSTIFY[node.columns[at]?.align ?? "left"]} ${at === last ? "flex-1 min-w-0" : "shrink-0"}`}
      style={at === last ? undefined : { width: `${widths[at] ?? 0}rem` }}
    >
      {content}
    </div>
  );
  return (
    <div className="flex flex-col">
      <div className="flex flex-row gap-2">
        {node.columns.map((column, at) =>
          cell(at, <span className="text-subtle">{column.label}</span>),
        )}
      </div>
      {node.rows.map((row, index) => (
        <div key={index} className="flex flex-row gap-2">
          {node.columns.map((_, at) => cell(at, <Line text={row[at] ?? ""} />))}
        </div>
      ))}
    </div>
  );
}

function CodeNode({ node }: { readonly node: Of<"code"> }): ReactElement {
  return (
    <CodeBlock code={node.text} {...(node.language === "" ? {} : { language: node.language })} />
  );
}

/** The renderer draws a picture into at most this many pixels on a side. */
const RENDER_PIXELS = 4096;

function ImageNode({ node }: { readonly node: Of<"image"> }): ReactElement {
  const { config } = useEnvironment();
  const { rows } = useRenderContext().viewport;
  const roots = useContext(ImageRoots);
  const [found, setFound] = useState<string | undefined | null>(null);
  useEffect(() => {
    let current = true;
    const load = async (): Promise<void> => {
      const path = await pictureWithin(node.path, roots);
      if (current) setFound(path);
    };
    void load();
    return () => {
      current = false;
    };
  }, [node.path, roots]);
  if (found === null) return <span className="text-subtle">{""}</span>;
  if (found === undefined)
    return (
      <span className="text-subtle">
        {fill(config.pluginViews.imageOutside, { path: node.path, alt: node.alt })}
      </span>
    );
  const views = config.pluginViews;
  // The picture fills the panel (ImageView shrinks to the measured width), within the renderer's pixel limit.
  const columns = Math.floor(RENDER_PIXELS / views.imageCellPixels);
  const tall = Math.floor(columns / config.images.cellRatio);
  return (
    <FileImage
      path={found}
      columns={views.imageMaxColumns > 0 ? Math.min(views.imageMaxColumns, columns) : columns}
      rows={Math.min(panelRows(views, rows), tall)}
    />
  );
}

function ProgressNode({ node }: { readonly node: Of<"progress"> }): ReactElement {
  const { config } = useEnvironment();
  const views = config.pluginViews;
  const filled = Math.round((node.value / node.max) * views.progressWidth);
  const percent = Math.round((node.value / node.max) * 100);
  return (
    <div className="flex flex-row items-center gap-1">
      {node.label !== "" && <span className="text-ink">{node.label}</span>}
      <div className="flex flex-row">
        <span className="text-accent">{views.progressFill.repeat(filled)}</span>
        <span className="text-subtle">
          {views.progressEmpty.repeat(views.progressWidth - filled)}
        </span>
      </div>
      {views.progressPercent && <span className="text-subtle">{`${String(percent)}%`}</span>}
    </div>
  );
}

function BadgesNode({ node }: { readonly node: Of<"badges"> }): ReactElement {
  return (
    <div className="flex flex-row flex-wrap items-center gap-1">
      {node.items.map((item, at) => (
        <Chip key={at} tone={item.tone}>
          {item.label}
        </Chip>
      ))}
    </div>
  );
}

/** The kinds a package may draw beyond text, groups and controls. */
export function RichNode({ node }: { readonly node: PublicClientNode }): ReactElement | null {
  switch (node.kind) {
    case "diff":
      return <DiffNode node={node} />;
    case "table":
      return <TableNode node={node} />;
    case "code":
      return <CodeNode node={node} />;
    case "image":
      return <ImageNode node={node} />;
    case "progress":
      return <ProgressNode node={node} />;
    case "badges":
      return <BadgesNode node={node} />;
    default:
      return null;
  }
}
