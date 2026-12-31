import { LongCode } from "../../ui/long-text-view.tsx";
import { useState, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip, Grid } from "../plugin-views/grid.tsx";
import { NotebookCard } from "./cells.tsx";
import { notebookOf } from "./cells-model.ts";
import { CommandResult } from "./command-result.tsx";
import { DiffBody, isPatch } from "./diff-body.tsx";
import { Limited } from "./limited.tsx";
import { languageOf } from "./model.ts";
import {
  commandOutputOf,
  jsonOf,
  readingOf,
  searchOf,
  tableOfObjects,
  treeRow,
  type Entry,
  type Hit,
  type Reading,
  type Search,
} from "./structured-model.ts";
import { formatSize } from "./web-model.ts";

function EntryRow({ entry }: { readonly entry: Entry }): ReactElement {
  const { config } = useEnvironment();
  const { depth, name } = treeRow(entry);
  return (
    <div className="flex flex-row gap-2" style={{ paddingLeft: `${depth * 2}rem` }}>
      <span className={entry.dir ? "text-primary" : "text-subtle"}>
        {entry.dir ? config.tools.openGlyph : " "}
      </span>
      <span
        selectable
        className={`flex-1 min-w-0 break-words ${entry.dir ? "text-primary" : "text-ink"}`}
      >
        {name}
      </span>
      {entry.size !== undefined && !entry.dir && (
        <span className="text-subtle">{formatSize(entry.size)}</span>
      )}
    </div>
  );
}

function ReadingCard({ reading }: { readonly reading: Reading }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginViews;
  const { gap } = theme.spacing[config.density];
  const lines = reading.text === "" ? [] : reading.text.split("\n");
  const json = reading.type === "json" ? jsonOf(reading.text) : undefined;
  return (
    <div className={`flex flex-col ${gap}`}>
      <div className={`flex flex-row flex-wrap items-center ${gap}`}>
        {reading.type !== "" && <Chip tone="info">{reading.type}</Chip>}
        {reading.status !== "" && <Chip tone={reading.tone}>{reading.status}</Chip>}
        {reading.path !== "" && (
          <span className={`${theme.typography.strong} text-ink break-words`}>{reading.path}</span>
        )}
        <div className="flex-1" />
        {reading.size !== undefined && <Chip tone="neutral">{formatSize(reading.size)}</Chip>}
        {reading.count !== undefined && <Chip tone="neutral">{String(reading.count)}</Chip>}
        {reading.truncated && <Chip tone="warning">{labels.truncatedLabel}</Chip>}
      </div>
      {reading.summary !== "" && <span className="text-ink break-words">{reading.summary}</span>}
      {reading.meta.length > 0 && <Grid rows={reading.meta.map(([key, value]) => [key, value])} />}
      {reading.rows.length > 0 && (
        <Limited
          items={reading.rows}
          render={(rows) => <Grid header={reading.columns} rows={rows} />}
        />
      )}
      {reading.entries.length > 0 && (
        <Limited
          items={reading.entries}
          render={(entries) => (
            <div className="flex flex-col">
              {entries.map((entry, at) => (
                <EntryRow key={at} entry={entry} />
              ))}
            </div>
          )}
        />
      )}
      {json !== undefined ? (
        <JsonTree value={json} />
      ) : isPatch(reading.text) ? (
        <DiffBody diff={reading.text} />
      ) : (
        lines.length > 0 && (
          <div className={`flex flex-col bg-surface px-2 rounded-block`}>
            <Limited
              items={lines}
              render={(shown) => (
                <span selectable className={`text-ink break-words ${theme.typography.mono}`}>
                  {shown.join("\n")}
                </span>
              )}
            />
          </div>
        )
      )}
    </div>
  );
}

/** Consecutive hits in one file, so a file's path is drawn once above its snippets. */
function byFile(hits: readonly Hit[]): readonly (readonly [string, readonly Hit[]])[] {
  const groups: [string, Hit[]][] = [];
  for (const hit of hits) {
    const last = groups.at(-1);
    if (last?.[0] === hit.path) last[1].push(hit);
    else groups.push([hit.path, [hit]]);
  }
  return groups;
}

/** A search result: the count, then each file with its matches as highlighted code at their lines. */
function SearchCard({ search }: { readonly search: Search }): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const labels = config.pluginViews;
  return (
    <div className={`flex flex-col ${gap}`}>
      <div className={`flex flex-row flex-wrap items-center ${gap}`}>
        {search.language !== "" && <Chip tone="info">{search.language}</Chip>}
        {search.pattern !== "" && (
          <span selectable className={`text-ink break-words ${theme.typography.mono}`}>
            {search.pattern}
          </span>
        )}
        <div className="flex-1" />
        {search.truncated && <Chip tone="warning">{labels.truncatedLabel}</Chip>}
      </div>
      {search.message !== "" && <span className="text-warning break-words">{search.message}</span>}
      <span className="text-subtle">
        {config.search.matchesLabel
          .replace("{n}", String(search.count))
          .replace("{files}", String(search.files))}
      </span>
      <Limited
        items={search.hits}
        render={(shown) => (
          <div className={`flex flex-col ${gap}`}>
            {byFile(shown).map(([path, hits]) => (
              <div key={path} className="flex flex-col">
                <span selectable className={`${theme.typography.strong} text-primary break-words`}>
                  {path}
                </span>
                {hits.map((hit, at) => (
                  <div key={`${hit.startLine}:${at}`} className="flex flex-col">
                    <LongCode
                      code={hit.text}
                      language={languageOf(path)}
                      lineNumbers
                      firstLineNumber={hit.startLine}
                    />
                    {hit.captures.length > 0 && (
                      <span selectable className="text-subtle break-words">
                        {hit.captures.map(([name, value]) => `${name} = ${value}`).join("  ")}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      />
    </div>
  );
}

const isContainer = (value: unknown): value is object =>
  typeof value === "object" && value !== null;
const scalar = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

/** A key and its value; objects and lists fold open and shut, a list of like objects is a table. */
function Node({
  name,
  value,
  open,
}: {
  readonly name: string;
  readonly value: unknown;
  readonly open: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const [unfolded, setUnfolded] = useState(open);
  if (!isContainer(value)) {
    return (
      <div className="flex flex-row gap-2">
        <span className="text-subtle shrink-0">{name}</span>
        <span selectable className="text-ink break-words flex-1 min-w-0">
          {scalar(value)}
        </span>
      </div>
    );
  }
  const children = Array.isArray(value)
    ? value.map((item, at): [string, unknown] => [String(at), item])
    : Object.entries(value);
  const table = tableOfObjects(value);
  return (
    <div className="flex flex-col">
      <button
        data-testid={"structured-toggle"}
        className="flex flex-row gap-2 self-start"
        onClick={() => setUnfolded(!unfolded)}
      >
        <span className="text-subtle">
          {unfolded ? config.tools.openGlyph : config.tools.closedGlyph}
        </span>
        <span className={`${theme.typography.strong} text-ink`}>{name}</span>
        <span className="text-subtle">{`(${children.length})`}</span>
      </button>
      {unfolded && (
        <div className="flex flex-col pl-3">
          {table === undefined ? (
            <Limited
              items={children}
              render={(shown) =>
                shown.map(([key, item]) => (
                  <Node key={key} name={key} value={item} open={open && Array.isArray(value)} />
                ))
              }
            />
          ) : (
            <Limited
              items={table.rows}
              render={(rows) => <Grid header={table.columns} rows={rows} />}
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A tool's JSON result: reader-shaped results (type, path, size, count, summary, text, rows,
 * entries, metadata) as a card with a table or a file tree, any other JSON as a folding key/value list.
 */
export function StructuredResult({ value }: { readonly value: unknown }): ReactElement {
  const command = commandOutputOf(value);
  if (command !== undefined) return <CommandResult result={command} />;
  const search = searchOf(value);
  if (search !== undefined) return <SearchCard search={search} />;
  const notebook = notebookOf(value);
  if (notebook !== undefined) return <NotebookCard notebook={notebook} />;
  const reading = readingOf(value);
  if (reading !== undefined) return <ReadingCard reading={reading} />;
  const table = tableOfObjects(value);
  if (table !== undefined) {
    return (
      <Limited items={table.rows} render={(rows) => <Grid header={table.columns} rows={rows} />} />
    );
  }
  return <JsonTree value={value} />;
}

function JsonTree({ value }: { readonly value: unknown }): ReactElement {
  const { config } = useEnvironment();
  const children = Array.isArray(value)
    ? value.map((item, at): [string, unknown] => [String(at), item])
    : Object.entries(value as object);
  if (children.length === 0)
    return <span className="text-subtle">{config.pluginViews.emptyResult}</span>;
  return (
    <div className="flex flex-col">
      {children.map(([key, item]) => (
        <Node key={key} name={key} value={item} open />
      ))}
    </div>
  );
}
