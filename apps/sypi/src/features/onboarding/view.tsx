import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import { defaultCatalog } from "../../actions/defaults.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { describeSelector } from "../grants/describe.ts";
import { wrapRows } from "../page-shell.tsx";
import { fill } from "../session-commands/model.ts";
import type { OnboardingPage } from "./page.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

const ACTION_STEPS = { provider: "providerAction", model: "modelAction" } as const;

/** The full-page first-run flow: one step at a time, every step skippable. */
export function OnboardingView({
  page,
  current,
  signedIn,
}: {
  readonly page: OnboardingPage;
  /** The theme id in use now, so the theme step can mark it. */
  readonly current: string;
  /** The confirmation of a sign-in made from this flow, shown on the provider step. */
  readonly signedIn?: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const { step, steps, notice, flow } = useStore(page.state, (s) => s);
  const id = steps[step] ?? "";
  const last = step === steps.length - 1;
  const field = useRef<DirectHandle>(null);
  useEffect(() => field.current?.focus(), [step]);
  const actionKey = id === "provider" || id === "model" ? ACTION_STEPS[id] : undefined;
  const action = actionKey === undefined ? undefined : text[actionKey];

  const onKeyDown = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    const importing = id === "import";
    const typed = importing && flow.path !== "";
    const run: Record<string, (() => void) | undefined> = importing
      ? {
          Escape: () => (flow.preview === undefined ? page.skipAll() : page.cancelImport()),
          Enter: () =>
            void (flow.preview !== undefined
              ? page.confirmImport()
              : typed
                ? page.previewImport()
                : page.next()),
          ...(typed ? {} : { ArrowRight: () => void page.next(), ArrowLeft: () => page.back() }),
        }
      : {
          Escape: () => page.skipAll(),
          ArrowRight: () => void page.next(),
          Enter: () => void page.next(),
          ArrowLeft: () => page.back(),
          s: () => page.skipStep(),
          a: () => (action === undefined ? undefined : void page.act(action)),
          c: () => (id === "grants" ? void page.confirmStarter() : undefined),
          ArrowDown: () =>
            id === "theme" ? page.moveTheme(1) : id === "starter" ? page.moveStarter(1) : undefined,
          ArrowUp: () =>
            id === "theme"
              ? page.moveTheme(-1)
              : id === "starter"
                ? page.moveStarter(-1)
                : undefined,
        };
    const handler = run[event.key];
    if (handler === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  };

  const { rows: screenRows, columns } = useRenderContext().viewport;
  const starters = page.starters();
  // Chrome: header, top bar, padding, title, body gap, footer and status line; a list that does
  // not fit shows only the highlighted starter's summary.
  const chrome =
    8 +
    wrapRows(text[`${id}Body`] ?? "", columns - 6).length +
    wrapRows(text["hints"] ?? "", columns - 2).length;
  const starterRows = starters.reduce((sum, starter) => {
    const key = starter === "none" ? "None" : starter;
    const label = text[`starter${key}Label`] ?? "";
    const summary = text[`starter${key}Summary`] ?? "";
    return sum + wrapRows(summary, Math.max(1, columns - 10 - label.length)).length;
  }, 0);
  const compact = chrome + starterRows > screenRows;
  const keys = defaultCatalog(config).actions.filter((a) =>
    config.onboarding.keyActions.includes(a.id),
  );
  const button = `px-2 bg-raised text-ink ${theme.radius.control}`;
  const primary = `px-2 bg-accent text-on-accent ${theme.radius.control}`;
  return (
    <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
      <div className="flex flex-row gap-2 px-2 bg-surface">
        <span className="flex-1 text-subtle">
          {fill(text["stepCount"] ?? "", { n: step + 1, total: steps.length })}
        </span>
        <button className={button} onClick={() => page.skipAll()}>
          {text["skipAll"]}
        </button>
      </div>
      <div className="flex flex-col flex-1 min-h-0 overflow-y-auto px-4 py-1">
        <span className={`${theme.typography.title} ${theme.typography.strong} text-accent`}>
          {text[`${id}Title`] ?? id}
        </span>
        <div className="pb-1">
          <span className="text-ink">{text[`${id}Body`] ?? ""}</span>
        </div>
        {action !== undefined && actionKey !== undefined && (
          <div className="flex flex-row">
            <button className={primary} onClick={() => void page.act(action)}>
              {text[id === "provider" ? "providerButton" : "modelButton"]}
            </button>
          </div>
        )}
        {id === "provider" && signedIn !== undefined && (
          <span className="text-success">{signedIn}</span>
        )}
        {id === "theme" &&
          page.themes().map((name) => (
            <div
              key={name}
              className={`flex flex-row gap-2 ${name === current ? "bg-raised" : ""}`}
            >
              <span className="text-accent">{name === current ? theme.icons.prompt : " "}</span>
              <span className={name === current ? "text-accent" : "text-ink"}>{name}</span>
            </div>
          ))}
        {id === "keys" &&
          keys.map((a) => (
            <div key={a.id} className="flex flex-row gap-2">
              <span className="text-ink w-32">{a.title}</span>
              <span className="text-accent">{a.keys[0] ?? `/${a.slash[0] ?? ""}`}</span>
            </div>
          ))}
        {id === "starter" &&
          starters.map((starter, at) => {
            const key = starter === "none" ? "None" : starter;
            return (
              <div
                key={starter}
                className={`flex flex-row gap-2 ${at === flow.choice ? "bg-raised" : ""}`}
              >
                <span className="text-accent">{at === flow.choice ? theme.icons.prompt : " "}</span>
                <span className={at === flow.choice ? "text-accent shrink-0" : "text-ink shrink-0"}>
                  {text[`starter${key}Label`]}
                </span>
                {(!compact || at === flow.choice) && (
                  <span className="text-subtle flex-1">{text[`starter${key}Summary`]}</span>
                )}
              </div>
            );
          })}
        {id === "grants" && (
          <>
            {flow.created === undefined ? (
              <span className="text-ink">{text["grantsNoStarter"]}</span>
            ) : (
              <>
                <span className="text-accent">
                  {fill(text["grantsStarter"] ?? "", { starter: flow.created.offer.starter })}
                </span>
                <span className="text-subtle">{text["grantsRequested"]}</span>
                {flow.created.offer.selectors.map((selector) => (
                  <span key={JSON.stringify(selector)} className="text-ink break-words">
                    {describeSelector(selector, config.grants)}
                  </span>
                ))}
                <span className="text-warning break-words">
                  {fill(text["grantsRisk"] ?? "", { risk: flow.created.offer.risk })}
                </span>
                {!flow.confirmed && (
                  <div className="flex flex-row">
                    <button className={primary} onClick={() => void page.confirmStarter()}>
                      {text["grantsConfirm"]}
                    </button>
                  </div>
                )}
              </>
            )}
            <span className="text-subtle">{text["grantsEffective"]}</span>
            {(flow.grants ?? []).length === 0 && (
              <span className="text-ink">{text["grantsNone"]}</span>
            )}
            {(flow.grants ?? []).map((grant) => (
              <span key={grant.id} className="text-ink break-words">
                {describeSelector(grant.selector, config.grants)}
              </span>
            ))}
          </>
        )}
        {id === "import" && flow.preview !== undefined && (
          <>
            <span className="text-success">{text["importNothing"]}</span>
            {(
              [
                ["importTaken", flow.preview.mapped],
                ["importLeft", flow.preview.unsupported],
                ["importSecrets", flow.preview.secretReferences],
                ["importServers", flow.preview.servers.map((server) => server.id)],
              ] as const
            ).map(([heading, items]) =>
              items.length === 0 ? null : (
                <div key={heading} className="flex flex-col">
                  <span className="text-accent">{text[heading]}</span>
                  {items.map((item) => (
                    <span key={item} className="text-ink break-words">
                      {item}
                    </span>
                  ))}
                </div>
              ),
            )}
            <div className="flex flex-row gap-2">
              <button className={primary} onClick={() => void page.confirmImport()}>
                {text["importConfirm"]}
              </button>
              <button className={button} onClick={() => page.cancelImport()}>
                {text["importCancel"]}
              </button>
            </div>
          </>
        )}
        {id === "import" && flow.preview === undefined && flow.path !== "" && (
          <div className="flex flex-row">
            <button className={button} onClick={() => void page.previewImport()}>
              {text["importPreview"]}
            </button>
          </div>
        )}
        {notice !== undefined && <span className="text-warning">{notice}</span>}
      </div>
      {id !== "import" && <span className="px-2 text-subtle break-words">{text["hints"]}</span>}
      <div className="flex flex-row gap-2 px-2 bg-surface">
        <div className="flex-1 min-w-0" style={{ height: "1rem" }}>
          <TextArea
            ref={field}
            className="h-full w-full text-subtle"
            placeholder={id === "import" ? (text["importPlaceholder"] ?? "") : ""}
            value={id === "import" ? flow.path : ""}
            onChange={(value) => id === "import" && page.setPath(value.replaceAll("\n", ""))}
            onKeyDown={onKeyDown}
          />
        </div>
        <button className={button} onClick={() => page.back()}>
          {text["back"]}
        </button>
        <button className={button} onClick={() => page.skipStep()}>
          {text["skip"]}
        </button>
        <button className={primary} onClick={() => void page.next()}>
          {last ? text["finish"] : text["next"]}
        </button>
      </div>
    </div>
  );
}
