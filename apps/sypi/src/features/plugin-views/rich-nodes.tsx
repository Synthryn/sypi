import { ProgressBar } from "../../ui/spinner.tsx";
import { LongCode } from "../../ui/long-text-view.tsx";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { createContext, useContext, useEffect, useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { FileImage } from "../images/results.tsx";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { panelRows } from "../../shell/shell-classes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip, Grid } from "./grid.tsx";
import { fill } from "../../text/template.ts";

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

function DiffNode({ node }: { readonly node: Of<"diff"> }): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      {node.label !== "" && (
        <span className={`${theme.typography.strong} text-primary`}>{node.label}</span>
      )}
      <DiffBody diff={node.text} bare {...(node.layout ? { mode: node.layout } : {})} />
    </div>
  );
}

function TableNode({ node }: { readonly node: Of<"table"> }): ReactElement {
  return (
    <Grid
      header={node.columns.map((column) => column.label)}
      align={node.columns.map((column) => column.align ?? "left")}
      rows={node.rows}
    />
  );
}

function CodeNode({ node }: { readonly node: Of<"code"> }): ReactElement {
  return (
    <LongCode code={node.text} {...(node.language === "" ? {} : { language: node.language })} />
  );
}

/** The renderer draws a picture into at most this many pixels on a side. */
const RENDER_PIXELS = 4096;

function ImageNode({ node }: { readonly node: Of<"image"> }): ReactElement {
  const { config } = useEnvironment();
  const { columns: windowColumns, rows } = useRenderContext().viewport;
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
      rows={Math.min(panelRows(views, rows, windowColumns < config.responsive.narrowColumns), tall)}
    />
  );
}

function ProgressNode({ node }: { readonly node: Of<"progress"> }): ReactElement {
  const { config, graphics } = useEnvironment();
  const views = config.pluginViews;
  const filled = Math.round((node.value / node.max) * views.progressWidth);
  const percent = Math.round((node.value / node.max) * 100);
  // Pixels get the kit's smooth bar; cells keep the package glyph settings.
  return (
    <div className="flex flex-row items-center gap-1">
      {node.label !== "" && <span className="text-ink">{node.label}</span>}
      {graphics ? (
        <ProgressBar
          value={node.value}
          maxValue={node.max}
          width={views.progressWidth}
          {...(node.label === "" ? {} : { label: node.label })}
        />
      ) : (
        <div className="flex flex-row">
          <span className="text-primary">{views.progressFill.repeat(filled)}</span>
          <span className="text-subtle">
            {views.progressEmpty.repeat(views.progressWidth - filled)}
          </span>
        </div>
      )}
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
