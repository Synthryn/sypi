import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import { defaultCatalog } from "../../actions/defaults.ts";
import { useStore } from "../../state/store.ts";
import { GemMark } from "../../shell/gem-mark.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { gapY } from "../../ui/space.ts";
import { revealIn } from "../extensions/reveal.ts";
import { HintLine } from "../hint-line.tsx";
import { wrapRows } from "../page-shell.tsx";
import { Reveal } from "../ui.tsx";
import { BundlesStep } from "./bundles-step.tsx";
import { GrantsBody, ImportPreview } from "./bodies.tsx";
import type { OnboardingPage } from "./page.ts";
import { Btn, OptionCard, Panel, Refocus, StepDots } from "./parts.tsx";
import { fill } from "../../text/template.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

const ACTION_STEPS = { provider: "providerAction", model: "modelAction" } as const;
/** Rows around the step's list: card border and padding, progress row, title, footer, field gaps. */
const CHROME_ROWS = 12;

/** The label of a starter in the text settings: `starterNoneLabel`, `starterGeneralLabel`, ... */
const startKey = (starter: string): string => (starter === "none" ? "None" : starter);

/** The first-run flow: one step at a time on a centred card, every step skippable. */
export function OnboardingView({
  page,
  current,
  signedIn,
  modelChosen,
}: {
  readonly page: OnboardingPage;
  /** The theme id in use now, so the theme step can mark it. */
  readonly current: string;
  /** The confirmation of a sign-in made from this flow, shown on the provider step. */
  readonly signedIn?: string | undefined;
  /** The name of the model chosen from this flow's model step, once there is one. */
  readonly modelChosen?: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const { step, steps, notice, flow } = useStore(page.state, (s) => s);
  const id = steps[step] ?? "";
  const last = step === steps.length - 1;
  const field = useRef<DirectHandle>(null);
  const body = useRef<DirectHandle>(null);
  useEffect(() => field.current?.focus(), [step]);
  const actionKey = id === "provider" || id === "model" ? ACTION_STEPS[id] : undefined;
  const action = actionKey === undefined ? undefined : text[actionKey];

  const move = (delta: number): void => {
    if (id === "theme") page.moveTheme(delta);
    else if (id === "starter") page.moveStarter(delta);
    else if (id === "bundles") page.bundles.move(delta);
  };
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
          " ": () => (id === "bundles" ? page.bundles.toggleCursor() : undefined),
          Space: () => (id === "bundles" ? page.bundles.toggleCursor() : undefined),
          ArrowDown: () => move(1),
          ArrowUp: () => move(-1),
        };
    const handler = run[event.key];
    if (handler === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  };

  const { rows: screenRows, columns } = useRenderContext().viewport;
  const cardColumns = Math.min(config.onboarding.cardWidth, columns - 2);
  // Chips wrapped on a phone strand the last one alone: the themes stack as a list there.
  const narrow = columns < config.responsive.narrowColumns;
  const starters = page.starters();
  // A starter list that does not fit shows only the chosen card's description.
  const chrome =
    CHROME_ROWS +
    wrapRows(text[`${id}Body`] ?? "", cardColumns - 4).length +
    wrapRows(text["hints"] ?? "", cardColumns - 4).length;
  const starterRows = starters.reduce(
    (sum, starter) =>
      sum + 3 + wrapRows(text[`starter${startKey(starter)}Summary`] ?? "", cardColumns - 10).length,
    0,
  );
  const compact = chrome + starterRows > screenRows;
  const keys = defaultCatalog(config).actions.filter((a) =>
    config.onboarding.keyActions.includes(a.id),
  );
  const { gap } = theme.spacing[config.density];
  const importing = id === "import";
  // A short window spends its rows on the step, not on gaps and the hint line.
  const tight = screenRows < config.onboarding.bundleCompactBelow;
  const space = gapY(tight ? 0 : 1);
  const keyField = (
    <TextArea
      ref={field}
      className={`h-full w-full text-ink ${importing ? "" : "caret-raised"}`}
      placeholder={importing ? (text["importPlaceholder"] ?? "") : ""}
      value={importing ? flow.path : ""}
      onChange={(value) => importing && page.setPath(value.replaceAll("\n", ""))}
      onKeyDown={onKeyDown}
    />
  );
  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        className={`flex flex-col flex-1 min-h-0 items-center justify-center px-1 bg-canvas text-ink ${theme.typography.body}`}
      >
        <Card className={`min-h-0 w-[${config.onboarding.cardWidth}ch] max-w-full ${space}`}>
          <div className="flex flex-row items-center gap-2">
            <span className={`flex-1 truncate ${theme.typography.footnote}`}>
              {fill(text["stepCount"] ?? "", { n: step + 1, total: steps.length })}
            </span>
            <Btn
              icon="close"
              variant="quiet"
              size="compact"
              label={text["skipAll"] ?? ""}
              shortcut="Esc"
              onPress={() => page.skipAll()}
            />
          </div>
          <div className="flex flex-row justify-center">
            <StepDots step={step} total={steps.length} />
          </div>
          <div className="flex flex-col items-center">
            {id === "welcome" && <GemMark />}
            <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
              {id === "model" && modelChosen !== undefined
                ? fill(text["modelChosenTitle"] ?? "", { model: modelChosen })
                : (text[`${id}Title`] ?? id)}
            </span>
            <span className="text-subtle text-center break-words">{text[`${id}Body`] ?? ""}</span>
          </div>
          <Reveal.Provider value={(target) => revealIn(body.current, target)}>
            <div ref={body} className={`flex flex-col shrink min-h-0 overflow-y-auto ${space}`}>
              {action !== undefined && actionKey !== undefined && (
                <div className="flex flex-row justify-center">
                  <Btn
                    variant="primary"
                    label={
                      (id === "model" && modelChosen !== undefined
                        ? text["modelChangeButton"]
                        : text[id === "provider" ? "providerButton" : "modelButton"]) ?? ""
                    }
                    onPress={() => void page.act(action)}
                  />
                </div>
              )}
              {id === "provider" && signedIn !== undefined && (
                <span className="text-success text-center">{signedIn}</span>
              )}
              {id === "theme" && (
                <div
                  className={narrow ? `flex flex-col ${gapY(1)}` : `flex flex-row flex-wrap ${gap}`}
                >
                  {page.themes().map((name) => (
                    <OptionCard
                      key={name}
                      chosen={name === current}
                      title={name}
                      onPress={() => page.selectTheme(name)}
                    />
                  ))}
                </div>
              )}
              {id === "keys" && (
                <Panel>
                  {keys.map((a) => (
                    <div key={a.id} className="flex flex-row items-center gap-2">
                      <span className="flex-1 truncate text-ink">{a.title}</span>
                      <span className={`px-2 bg-canvas text-ink ${theme.radius.pill}`}>
                        {a.keys[0] ?? `/${a.slash[0] ?? ""}`}
                      </span>
                    </div>
                  ))}
                </Panel>
              )}
              {id === "starter" && (
                <div
                  className={`flex ${compact ? "flex-row flex-wrap" : "flex-col"} ${gapY(compact ? 0 : 1)}`}
                >
                  {starters.map((starter, at) => (
                    <OptionCard
                      key={starter}
                      chosen={at === flow.choice}
                      title={text[`starter${startKey(starter)}Label`] ?? ""}
                      description={compact ? undefined : text[`starter${startKey(starter)}Summary`]}
                      onPress={() => page.chooseStarter(at)}
                    />
                  ))}
                </div>
              )}
              {id === "starter" && compact && (
                <span className="text-subtle break-words">
                  {text[`starter${startKey(starters[flow.choice] ?? "none")}Summary`]}
                </span>
              )}
              {id === "bundles" && (
                <BundlesStep
                  page={page}
                  available={cardColumns - 6}
                  compact={screenRows < config.onboarding.bundleCompactBelow}
                />
              )}
              {id === "grants" && <GrantsBody page={page} flow={flow} />}
              {importing && <ImportPreview page={page} flow={flow} />}
              {importing && flow.preview === undefined && flow.path !== "" && (
                <div className="flex flex-row">
                  <Btn
                    label={text["importPreview"] ?? ""}
                    onPress={() => void page.previewImport()}
                  />
                </div>
              )}
            </div>
          </Reveal.Provider>
          {notice !== undefined && <span className="text-warning">{notice}</span>}
          <div
            className={importing ? `w-full px-2 bg-surface ${theme.radius.control}` : "absolute"}
            style={{ width: importing ? undefined : "1rem", height: importing ? "3rem" : "1rem" }}
          >
            {keyField}
          </div>
          {!importing && !tight && <HintLine hints={text["hints"] ?? ""} width={cardColumns - 4} />}
          <div className="flex flex-row items-center gap-2">
            {step > 0 && (
              <Btn variant="quiet" label={text["back"] ?? ""} onPress={() => page.back()} />
            )}
            <div className="flex-1" />
            <Btn variant="quiet" label={text["skip"] ?? ""} onPress={() => page.skipStep()} />
            <Btn
              variant="primary"
              label={(last ? text["finish"] : text["next"]) ?? ""}
              onPress={() => void page.next()}
            />
          </div>
        </Card>
      </div>
    </Refocus.Provider>
  );
}
