import type { ReactElement, ReactNode } from "react";
import type { HomeConfig } from "../../config/domains/home.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { gapY } from "../../ui/space.ts";
import { Card as Raised, Chip } from "../../ui/surfaces.tsx";
import type { SessionRow } from "./data.ts";
import type { WorkspaceInfo } from "./workspace.ts";
import type { Today } from "./today.ts";
import { formatCost, formatTokens } from "../ledger/format.ts";
import { fill } from "../../text/template.ts";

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

/** A dashboard card: the kit's raised surface, its heading one row above the content. */
/** A raised card of the dashboard: its name above its content, one row apart. */
export function Card({
  heading,
  children,
}: {
  readonly heading?: string | undefined;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <Raised className={gapY(1)}>
      {heading !== undefined && (
        <span className={`${theme.typography.headline} text-ink`}>{heading}</span>
      )}
      {children}
    </Raised>
  );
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
  const meta = metaLine(row, parts, now, words);
  return (
    <ListRow
      icon="session"
      title={row.title ?? words.untitled}
      {...(meta === "" ? {} : { subtitle: meta })}
      onPress={() => open(row.id)}
    />
  );
}

export function SessionsCard({
  heading,
  rows,
  error,
  words,
  parts,
  now,
  open,
}: {
  readonly heading: string;
  /** `undefined` while the sessions are being read. */
  readonly rows: readonly SessionRow[] | undefined;
  /** Why the list could not be read: shown instead of an empty-list message. */
  readonly error?: string | undefined;
  readonly words: Words;
  readonly parts: readonly string[];
  readonly now: number;
  readonly open: (id: string) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  return (
    <Card heading={heading}>
      <div className={`flex flex-col ${gap}`}>
        {rows === undefined && <Sub>{words.loading}</Sub>}
        {error !== undefined && (
          <span className="text-danger break-words">
            {fill(words.sessionsFailed, { reason: error })}
          </span>
        )}
        {rows?.length === 0 && error === undefined && <Sub>{words.noSessions}</Sub>}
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
    <Card heading={heading}>
      <div className={`flex flex-row flex-wrap ${gap}`}>
        {buttons.map((button) => (
          <Button
            key={button.id}
            label={button.label}
            size="compact"
            iconOnly={false}
            onPress={button.run}
          />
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
    <Card heading={heading}>
      <span className="text-ink break-all">{directory}</span>
      {info === undefined ? (
        <Sub>{words.loading}</Sub>
      ) : (
        <div className={`flex flex-row flex-wrap ${gap}`}>
          {info.branch === undefined ? (
            <Sub>{words.noRepo}</Sub>
          ) : (
            <>
              <Chip tone="accent" text={fill(words.branch, { branch: info.branch })} />
              <Chip
                tone={info.changed === 0 ? "success" : "warning"}
                text={
                  info.changed === 0
                    ? words.clean
                    : fill(words.dirty, { count: String(info.changed ?? 0) })
                }
              />
            </>
          )}
          {info.project !== undefined && (
            <Chip text={fill(words.project, { type: info.project })} />
          )}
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
    <Card heading={heading}>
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
