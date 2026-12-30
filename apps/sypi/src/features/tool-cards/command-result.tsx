import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { LongText } from "../../ui/long-text-view.tsx";
import { formatElapsed } from "../intent/model.ts";
import { Chip } from "../plugin-views/grid.tsx";
import { AnsiRow } from "./ansi-row.tsx";
import { ansiSpans } from "./ansi-spans.ts";
import { Limited } from "./limited.tsx";
import type { CommandOutput } from "./structured-model.ts";

/** A printed stream as rows in the code face; nothing when the program printed none. */
function Stream({
  text,
  tone,
}: {
  readonly text: string;
  readonly tone: string;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const lines = text.replace(/\n+$/u, "").split("\n");
  if (text === "") return null;
  return (
    <Limited
      items={lines}
      render={(shown) => (
        <div className="flex flex-col">
          {shown.map((line, row) => (
            <AnsiRow
              key={row}
              pieces={ansiSpans(line, config.tools.shellColors)}
              tone={tone}
              face={`break-words ${theme.typography.mono}`}
            />
          ))}
        </div>
      )}
    />
  );
}

/**
 * A command's result as the bash card draws one: the command line, how it ended and how long it
 * took as chips, what it printed in a code box. Fields that carry no news (no signal, not timed out,
 * not cut) draw nothing.
 */
export function CommandResult({ result }: { readonly result: CommandOutput }): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.tools;
  const { gap } = theme.spacing[config.density];
  const { exitCode } = result;
  return (
    <div className={`flex flex-col ${gap}`}>
      <div className={`flex flex-row flex-wrap items-center ${gap}`}>
        {result.command !== "" && (
          <div className="flex flex-col flex-1 min-w-0">
            <LongText
              text={`$ ${result.command}`}
              className={`text-ink break-words ${theme.typography.mono}`}
            />
          </div>
        )}
        {result.host !== "" && <Chip tone="neutral">{result.host}</Chip>}
        {exitCode !== null && (
          <Chip tone={exitCode === 0 ? "success" : "danger"}>
            {t.exitLabel.replace("{code}", String(exitCode))}
          </Chip>
        )}
        {result.refused && <Chip tone="danger">{t.commandRefused}</Chip>}
        {result.timedOut && <Chip tone="warning">{t.commandTimedOut}</Chip>}
        {result.signal !== "" && (
          <Chip tone="warning">{t.commandSignal.replace("{signal}", result.signal)}</Chip>
        )}
        {result.durationMs !== undefined && result.durationMs > 0 && (
          <Chip tone="neutral">
            {result.durationMs < 1000
              ? `${result.durationMs}ms`
              : formatElapsed(result.durationMs, config.intent)}
          </Chip>
        )}
      </div>
      {(result.stdout !== "" || result.stderr !== "") && (
        <div className={`flex flex-col bg-surface px-2 rounded-block`}>
          <Stream text={result.stdout} tone="text-ink" />
          <Stream text={result.stderr} tone={exitCode === 0 ? "text-subtle" : "text-danger"} />
        </div>
      )}
      {result.truncated && <span className="text-warning">{t.commandTruncated}</span>}
    </div>
  );
}
