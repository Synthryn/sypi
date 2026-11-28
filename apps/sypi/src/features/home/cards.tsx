import type { ReactElement, ReactNode } from "react";
import type { HomeConfig } from "../../config/domains/home.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, Card, Chip } from "../ui.tsx";
import { fill } from "../session-commands/model.ts";
import type { SessionRow } from "./data.ts";
import type { WorkspaceInfo } from "./workspace.ts";
import type { Today } from "./today.ts";
import { formatCost, formatTokens } from "../stats/format.ts";

type Words = HomeConfig["text"];

/** How long ago `at` was, in the configured words. */
export function ago(at: number, now: number, text: Words): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return text.agoNow;
  if (minutes < 60) return fill(text.agoMinutes, { count: String(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return fill(text.agoHours, { count: String(hours) });
  return fill(text.agoDays, { count: String(Math.floor(hours / 24)) });
}

/** The line under a session's title: the parts the person chose, as far as they are known. */
export function metaLine(row: SessionRow, parts: readonly string[], now: number, text: Words) {
  return parts
    .flatMap((part): string[] => {
      if (part === "workspace" && row.workspace !== undefined) {
        return [
          row.workspace
            .split("/")
            .filter((name) => name !== "")
            .at(-1) ?? row.workspace,
        ];
      }
      if (part === "messages" && row.messages !== undefined) {
        return [fill(text.messages, { count: String(row.messages) })];
      }
      return part === "activity" && row.at !== undefined ? [ago(row.at, now, text)] : [];
    })
    .join(" · ");
}

export function Sub({ children }: { readonly children: ReactNode }): ReactElement {
  return <span className="text-subtle break-words">{children}</span>;
}

/** One resumable session: title over details; Enter or a click continues it. */
export function SessionCard({
  row,
  now,
  words,
  parts,
  open,
}: {
  readonly row: SessionRow;
  readonly now: number;
  readonly words: Words;
  readonly parts: readonly string[];
  readonly open: (id: string) => void;
}): ReactElement {
  const { theme } = useEnvironment();
  const meta = metaLine(row, parts, now, words);
  return (
    <button
      className={`px-2 bg-raised text-ink focus-visible:ring-2 focus-visible:ring-accent focus-visible:bg-selected ${theme.radius.control}`}
      onClick={() => open(row.id)}
    >
      <div className="flex flex-col items-start">
        <span className={`${theme.typography.strong} text-ink`}>{row.title ?? words.untitled}</span>
        {meta !== "" && <span className="text-subtle">{meta}</span>}
      </div>
    </button>
  );
}

export function SessionsCard({
  heading,
  rows,
  words,
  parts,
  now,
  open,
}: {
  readonly heading: string;
  /** `undefined` while the sessions are being read. */
  readonly rows: readonly SessionRow[] | undefined;
  readonly words: Words;
  readonly parts: readonly string[];
  readonly now: number;
  readonly open: (id: string) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  return (
    <Card spaced heading={heading}>
      <div className={`flex flex-col ${gap}`}>
        {rows === undefined && <Sub>{words.loading}</Sub>}
        {rows?.length === 0 && <Sub>{words.noSessions}</Sub>}
        {rows?.map((row) => (
          <SessionCard key={row.id} row={row} now={now} words={words} parts={parts} open={open} />
        ))}
      </div>
    </Card>
  );
}

export function ActionsCard({
  heading,
  buttons,
}: {
  readonly heading: string;
  readonly buttons: readonly {
    readonly id: string;
    readonly label: string;
    readonly run: () => void;
  }[];
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  return (
    <Card spaced heading={heading}>
      <div className={`flex flex-row flex-wrap ${gap}`}>
        {buttons.map((button) => (
          <Button key={button.id} onClick={button.run}>
            {button.label}
          </Button>
        ))}
      </div>
    </Card>
  );
}

export function WorkspaceCard({
  heading,
  directory,
  info,
  words,
}: {
  readonly heading: string;
  readonly directory: string;
  readonly info: WorkspaceInfo | undefined;
  readonly words: Words;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  return (
    <Card spaced heading={heading}>
      <span className="text-ink break-all">{directory}</span>
      {info === undefined ? (
        <Sub>{words.loading}</Sub>
      ) : (
        <div className={`flex flex-row flex-wrap ${gap}`}>
          {info.branch === undefined ? (
            <Sub>{words.noRepo}</Sub>
          ) : (
            <>
              <Chip tone="accent">{fill(words.branch, { branch: info.branch })}</Chip>
              <Chip tone={info.changed === 0 ? "success" : "warning"}>
                {info.changed === 0
                  ? words.clean
                  : fill(words.dirty, { count: String(info.changed ?? 0) })}
              </Chip>
            </>
          )}
          {info.project !== undefined && <Chip>{fill(words.project, { type: info.project })}</Chip>}
        </div>
      )}
    </Card>
  );
}

export function UsageCard({
  heading,
  usage,
  words,
}: {
  readonly heading: string;
  readonly usage: Today | null | undefined;
  readonly words: Words;
}): ReactElement {
  const { config } = useEnvironment();
  return (
    <Card spaced heading={heading}>
      {usage === undefined && <Sub>{words.loading}</Sub>}
      {usage === null && <Sub>{words.noUsage}</Sub>}
      {usage !== null && usage !== undefined && (
        <span className="text-ink break-words">
          {fill(words.usageSummary, {
            requests: String(usage.requests),
            tokens: formatTokens(usage.tokens, config.stats),
            cost: formatCost(usage.cost, config.stats),
          })}
        </span>
      )}
    </Card>
  );
}
