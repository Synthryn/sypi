import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { formatElapsed } from "../intent/model.ts";
import { fill } from "../session-commands/model.ts";
import { Bar } from "./bar.tsx";
import { toneOf } from "./present.ts";
import type { Stats } from "./model.ts";

/** Time per tool kind with bars, then the files the session read and changed. */
export function StatsPanel({ stats }: { readonly stats: Stats }): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.replay;
  const longest = stats.kinds[0]?.ms ?? 0;
  const files = stats.files.slice(0, t.maxFiles);
  const width = Math.max(t.barWidth, 8);
  return (
    <div className="flex flex-col gap-1 px-2">
      <span className={`${theme.typography.strong} text-ink`}>{t.statsTitle}</span>
      {stats.kinds.map((kind) => (
        <div key={kind.tool} className="flex flex-row gap-2">
          <span className="flex-1 min-w-0 truncate text-ink">
            {fill(t.kindRow, {
              kind: config.tools.titles[kind.tool] || kind.tool,
              count: kind.count,
              time: formatElapsed(kind.ms, config.intent),
            })}
          </span>
          <Bar ms={kind.ms} longest={longest} width={width} tone={toneOf(t, "tool")} />
        </div>
      ))}
      {files.length > 0 && (
        <span className={`${theme.typography.strong} text-ink`}>{t.filesTitle}</span>
      )}
      {files.map((file) => (
        <span key={file.path} className={`truncate text-ink ${theme.typography.mono}`}>
          {fill(t.fileRow, { path: file.path, reads: file.reads, changes: file.changes })}
        </span>
      ))}
      {stats.files.length > files.length && (
        <span className="text-subtle">
          {fill(t.moreFiles, { n: stats.files.length - files.length })}
        </span>
      )}
    </div>
  );
}
