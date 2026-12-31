import { LongCode, LongMarkdown } from "../../ui/long-text-view.tsx";
import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip } from "../plugin-views/grid.tsx";
import type { Notebook, NotebookCell } from "./cells-model.ts";
import { Limited } from "./limited.tsx";

function Output({ kind, text }: { readonly kind: string; readonly text: string }): ReactElement {
  const { theme } = useEnvironment();
  const tone = kind === "error" ? "text-danger" : kind === "stream" ? "text-subtle" : "text-ink";
  return (
    <span selectable className={`${tone} break-words ${theme.typography.mono}`}>
      {text}
    </span>
  );
}

/** One cell: its `In [n]` input (code, markdown or raw text), then an `Out [n]` block with what it printed. */
function Cell({ cell }: { readonly cell: NotebookCell }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginViews;
  const { gap } = theme.spacing[config.density];
  const mark = cell.count === undefined ? " " : String(cell.count);
  const code = cell.kind === "code";
  return (
    <div className={`flex flex-col bg-surface p-2 rounded-block`}>
      <div className={`flex flex-row items-center ${gap}`}>
        <span className={`${theme.typography.mono} text-primary`}>
          {code ? labels.cellIn.replace("{n}", mark) : cell.kind}
        </span>
        <span className="text-subtle">{labels.cellNumber.replace("{n}", String(cell.index))}</span>
        {cell.cut && <Chip tone="warning">{labels.truncatedLabel}</Chip>}
      </div>
      {cell.kind === "markdown" ? (
        <LongMarkdown source={cell.source} streaming={false} />
      ) : (
        <LongCode
          code={cell.source}
          language={code ? cell.language : ""}
          classes={{ root: "flex flex-col" }}
        />
      )}
      {(cell.outputs.length > 0 || cell.images > 0) && (
        <div className="flex flex-col">
          <span className={`${theme.typography.mono} text-subtle`}>
            {labels.cellOut.replace("{n}", mark)}
          </span>
          {cell.outputs.map((out, at) => (
            <Output key={at} kind={out.kind} text={out.text} />
          ))}
          {cell.images > 0 && (
            <span className="text-subtle">
              {labels.cellPictures.replace("{n}", String(cell.images))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** A notebook-shaped result: the file, how many cells it has, then each cell as an input with its outputs. */
export function NotebookCard({ notebook }: { readonly notebook: Notebook }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginViews;
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-col ${gap}`}>
      <div className={`flex flex-row flex-wrap items-center ${gap}`}>
        {notebook.language !== "" && <Chip tone="info">{notebook.language}</Chip>}
        {notebook.path !== "" && (
          <span className={`${theme.typography.strong} text-ink break-words`}>{notebook.path}</span>
        )}
        <div className="flex-1" />
        <Chip tone="neutral">{labels.cellCount.replace("{n}", String(notebook.count))}</Chip>
        {notebook.truncated && <Chip tone="warning">{labels.truncatedLabel}</Chip>}
      </div>
      {notebook.summary !== "" && (
        <span className="text-subtle break-words">{notebook.summary}</span>
      )}
      <Limited
        items={notebook.cells}
        render={(shown) => (
          <div className={`flex flex-col ${gap}`}>
            {shown.map((cell) => (
              <Cell key={cell.index} cell={cell} />
            ))}
          </div>
        )}
      />
    </div>
  );
}
