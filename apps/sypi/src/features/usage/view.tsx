import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, type DirectHandle } from "sytui";
import type { UsageConfig } from "../../config/domains/usage.ts";
import type { Certainty, ContextView, Measured, SessionUsage } from "../../runtime/control.ts";
import { createStore, useStore, type Store } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../session-commands/model.ts";

export interface UsagePage {
  readonly open: boolean;
  readonly loading: boolean;
  /** `null`: the runtime offers no usage readback; `undefined`: no session is open. */
  readonly usage: SessionUsage | null | undefined;
  readonly context: ContextView | undefined;
  readonly error: string | undefined;
}

export const createUsagePage = (): Store<UsagePage> =>
  createStore<UsagePage>({
    open: false,
    loading: false,
    usage: undefined,
    context: undefined,
    error: undefined,
  });

const TAG_CLASS: Readonly<Record<Certainty, string>> = {
  known: "text-success",
  estimated: "text-warning",
  unavailable: "text-subtle",
};

function Row({
  label,
  measured,
  format,
  width,
}: {
  readonly label: string;
  readonly measured: Measured;
  readonly format: (value: number) => string;
  /** Cells of the label column, so the values line up. */
  readonly width: number;
}): ReactElement {
  const { config } = useEnvironment();
  const ui = config.usage;
  return (
    <div className="flex flex-row gap-2 px-2">
      <span className="text-ink" style={{ width: `${width}rem` }}>
        {label}
      </span>
      <span className="text-ink">
        {measured.value === null ? ui.missing : format(measured.value)}
      </span>
      <span className={TAG_CLASS[measured.certainty]}>{ui[measured.certainty]}</span>
      <span className="flex-1 text-subtle">{measured.source}</span>
    </div>
  );
}

const tokens = (value: number): string => value.toLocaleString("en-US");

/** The share of the window, as sure as the count it divides. */
function share(context: ContextView): Measured {
  const certainty =
    context.ratio === null ? "unavailable" : (context.input?.certainty ?? "estimated");
  return {
    value: certainty === "unavailable" ? null : context.ratio,
    certainty,
    source: context.reason,
  };
}

function Sections({ page, ui }: { readonly page: UsagePage; readonly ui: UsageConfig }) {
  const { theme } = useEnvironment();
  const heading = `px-2 ${theme.typography.strong} text-accent`;
  const { usage, context } = page;
  const width =
    Math.max(...[ui.input, ui.output, ui.cost, ui.used, ui.window, ui.share].map((l) => l.length)) +
    1;
  return (
    <>
      <span className={heading}>{ui.sessionHeading}</span>
      {usage === null && <span className="px-2 text-subtle">{ui.unsupported}</span>}
      {usage === undefined && <span className="px-2 text-subtle">{ui.noSession}</span>}
      {usage !== null && usage !== undefined && (
        <>
          <span className="px-2 text-subtle">{fill(ui.requests, { count: usage.requests })}</span>
          <Row width={width} label={ui.input} measured={usage.input} format={tokens} />
          <Row width={width} label={ui.output} measured={usage.output} format={tokens} />
          <Row
            width={width}
            label={ui.cost}
            measured={usage.cost}
            format={(value) => fill(ui.costFormat, { value: value.toFixed(4) })}
          />
        </>
      )}
      <span className={heading}>{ui.contextHeading}</span>
      {context === undefined ? (
        <span className="px-2 text-subtle">{ui.noContext}</span>
      ) : (
        <>
          <Row
            width={width}
            label={ui.used}
            measured={context.input ?? { value: null, certainty: "unavailable", source: "" }}
            format={tokens}
          />
          <Row
            width={width}
            label={ui.window}
            measured={context.window ?? { value: null, certainty: "unavailable", source: "" }}
            format={tokens}
          />
          <Row
            width={width}
            label={ui.share}
            measured={share(context)}
            format={(value) => `${Math.round(value * 100)}%`}
          />
        </>
      )}
    </>
  );
}

/** Tokens, cost and context use of the session, each tagged known, estimated or unavailable. */
export function UsageView({ page }: { readonly page: Store<UsagePage> }): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.usage;
  const state = useStore(page, (s) => s);
  const field = useRef<DirectHandle>(null);
  // The page took the composer's place: an empty field holds the focus so Escape reaches it.
  useEffect(() => field.current?.focus(), []);
  return (
    <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
      <div className="flex flex-row gap-2 px-2 bg-surface">
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {ui.title}
        </span>
        <div className="flex-1" style={{ height: "1rem" }}>
          <TextArea
            ref={field}
            className="h-full w-full"
            value=""
            onChange={() => undefined}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.modifiers.length > 0) return;
              event.preventDefault();
              event.stopPropagation();
              page.set((s) => ({ ...s, open: false }));
            }}
          />
        </div>
      </div>
      <div className="flex flex-col flex-1 min-h-0">
        {state.loading ? (
          <span className="px-2 text-subtle">{ui.loading}</span>
        ) : (
          <Sections page={state} ui={ui} />
        )}
        {state.error !== undefined && <span className="px-2 text-danger">{state.error}</span>}
      </div>
      <span className="px-2 bg-surface text-subtle">{ui.hints}</span>
    </div>
  );
}
