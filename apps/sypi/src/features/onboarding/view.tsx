import { testIdKey } from "../../ui/test-id.ts";
import { useLayoutEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import { fill } from "../../text/template.ts";
import { defaultCatalog } from "../../actions/defaults.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Card, Chip, type Tone } from "../../ui/surfaces.tsx";
import { gapY } from "../../ui/space.ts";
import { revealIn } from "../extensions/reveal.ts";
import { HintLine } from "../hint-line.tsx";
import { wrapRows } from "../page-shell.tsx";
import { BundlesStep } from "./bundles-step.tsx";
import { FoundFiles, GrantsBody, ImportPreview } from "./bodies.tsx";
import { useIntro, WelcomeArt } from "./intro.tsx";
import type { OnboardingPage } from "./page.ts";
import { Refocus, Reveal } from "../../ui/page-focus.ts";
import { Btn, OptionCard, Panel, StepDots } from "./parts.tsx";
import { fieldInk } from "../../ui/text-box.tsx";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

const ACTION_STEPS = {
  provider: "providerAction",
  model: "modelAction",
} as const;
/** Rows around the step's list: card border and padding, progress row, title, footer, field gaps. */
const CHROME_ROWS = 12;

/**
 * The label of a starter in the text settings: `starterGeneralLabel`, ...; the blank choice is an
 * import on a first run (`starterImportLabel`) and "keep my profile" when run again (`starterNoneLabel`).
 */
const startKey = (starter: string, firstRun: boolean): string =>
  starter === "none" ? (firstRun ? "Import" : "None") : starter;

/** How much each starter asks for, as the badge's colour. */
const RISK_TONE: Readonly<Record<string, Tone>> = {
  none: "success",
  General: "warning",
  Review: "success",
  Planning: "info",
};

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
  const { step, steps, notice, flow, firstRun } = useStore(page.state, (s) => s);
  const intro = useIntro();
  const id = steps[step] ?? "";
  const last = step === steps.length - 1;
  const field = useRef<DirectHandle>(null);
  const body = useRef<DirectHandle>(null);
  useLayoutEffect(() => field.current?.focus(), [step]);
  const actionKey = id === "provider" || id === "model" ? ACTION_STEPS[id] : undefined;
  const action = actionKey === undefined ? undefined : text[actionKey];

  const move = (delta: number): void => {
    if (id === "theme") page.moveTheme(delta);
    else if (id === "starter") page.moveStarter(delta);
    else if (id === "bundles") page.bundles.move(delta);
  };
  const onKeyDown = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    // Any key ends the welcome animation and does nothing else.
    if (id === "welcome" && intro.skip()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const importing = id === "import";
    const typed = importing && flow.path !== "";
    const listing = importing && flow.preview === undefined && flow.cursor >= 0;
    const run: Record<string, (() => void) | undefined> = importing
      ? {
          Escape: () => (flow.preview === undefined ? page.skipAll() : page.cancelImport()),
          Enter: () =>
            void (flow.preview !== undefined
              ? page.confirmImport()
              : typed || flow.picked.length > 0
                ? page.previewImport()
                : page.next()),
          ...(flow.preview === undefined
            ? {
                ArrowDown: () => page.moveFound(1),
                ArrowUp: () => page.moveFound(-1),
              }
            : {}),
          ...(listing ? { " ": () => page.togglePick(), Space: () => page.togglePick() } : {}),
          ...(typed
            ? {}
            : {
                ArrowRight: () => void page.next(),
                ArrowLeft: () => page.back(),
              }),
        }
      : {
          Escape: () => page.skipAll(),
          ArrowRight: () => void page.next(),
          Enter: () => void page.next(),
          ArrowLeft: () => page.back(),
          s: () => page.skipStep(),
          a: () => (action === undefined ? undefined : void page.act(action)),
          c: () => (id === "grants" ? void page.confirmStarter() : undefined),
          d: () => (id === "grants" ? page.toggleDetails() : undefined),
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
  // One size on every step: the body scrolls inside it, the buttons stay on its bottom edge.
  const phone = columns < config.responsive.narrowColumns;
  const cardRows = phone ? screenRows - 2 : Math.min(config.onboarding.cardRows, screenRows - 2);
  // Chips wrapped on a phone strand the last one alone: the themes stack as a list there.
  const starters = page.starters();
  // A starter list that does not fit shows only the chosen card's description.
  const chrome =
    CHROME_ROWS +
    wrapRows(text[`${id}Body`] ?? "", cardColumns - 4).length +
    wrapRows(text["hints"] ?? "", cardColumns - 4).length;
  const starterRows = starters.reduce((sum, starter) => {
    const key = startKey(starter, firstRun);
    return (
      sum +
      4 +
      wrapRows(text[`starter${key}Summary`] ?? "", cardColumns - 10).length +
      wrapRows(text[`starter${key}Detail`] ?? "", cardColumns - 10).length
    );
  }, 0);
  const compact = chrome + starterRows > screenRows;
  const keys = defaultCatalog(config).actions.filter((a) =>
    config.onboarding.keyActions.includes(a.id),
  );
  const labelWidth = Math.min(
    Math.max(0, ...keys.map((a) => a.title.length)) + 2,
    Math.max(10, cardColumns - 28),
  );
  const { gap } = theme.spacing[config.density];
  const importing = id === "import";
  // The hint names the arrows and the skip key: it says nothing on a step with no list to move in, where the buttons say the rest.
  const hinted = id === "starter" || id === "theme" || id === "bundles";
  // A short window spends its rows on the step, not on gaps and the hint line.
  const tight = screenRows < config.onboarding.bundleCompactBelow;
  const space = gapY(tight ? 0 : 1);
  // One field for every step so key presses never fall between two elements: read-only (no cursor)
  // except on the import step, where it is the path box.
  const keyField = (
    <div
      data-testid={importing ? "onboarding-import-path" : "onboarding-keys"}
      className={
        importing
          ? `flex flex-col justify-center shrink-0 border border-border focus-within:ring-2 focus-within:ring-ring bg-canvas px-2 py-[16px] rounded-field`
          : "absolute"
      }
      style={importing ? undefined : { width: "1rem", height: "1rem" }}
      onClick={() => field.current?.focus()}
    >
      <TextArea
        ref={field}
        aria-label={importing ? (text["importPlaceholder"] ?? "") : ""}
        isReadOnly={!importing}
        className={`h-[1rem] w-full ${fieldInk(importing ? flow.path : "")}`}
        placeholder={importing ? (text["importPlaceholder"] ?? "") : ""}
        value={importing ? flow.path : ""}
        onChange={(value) => importing && page.setPath(value.replaceAll("\n", ""))}
        onKeyDown={onKeyDown}
      />
    </div>
  );
  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        className={`flex flex-col flex-1 min-h-0 items-center justify-center px-1 bg-canvas text-ink ${theme.typography.body}`}
      >
        <Card
          className={`min-h-0 w-[${config.onboarding.cardWidth}ch] h-[${cardRows}rem] max-w-full ${space}`}
        >
          <div className="flex flex-row items-center gap-2">
            <div className="flex-1" />
            <StepDots step={step} total={steps.length} />
            <div className="flex flex-row flex-1 justify-end">
              <Btn
                testId="onboarding-skip-all"
                icon="close"
                variant="quiet"
                size="compact"
                label={text["skipAll"] ?? ""}
                shortcut="Esc"
                onPress={() => page.skipAll()}
              />
            </div>
          </div>
          {id === "welcome" ? (
            // Centred in the card, the mark as tall as the card allows, instead of a block at the top of a blank page.
            <div className="flex flex-col flex-1 min-h-0 justify-center">
              <WelcomeArt
                p={intro.p}
                markRows={Math.min(8, Math.max(3, Math.floor(cardRows / 5)))}
                title={text["welcomeTitle"] ?? ""}
                body={text["welcomeBody"] ?? ""}
              />
            </div>
          ) : (
            <div className="flex flex-col items-center">
              <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
                {id === "model" && modelChosen !== undefined
                  ? fill(text["modelChosenTitle"] ?? "", { model: modelChosen })
                  : (text[`${id}Title`] ?? id)}
              </span>
              <span className="text-subtle text-center break-words">{text[`${id}Body`] ?? ""}</span>
            </div>
          )}
          <Reveal.Provider value={(target) => revealIn(body.current, target)}>
            <div ref={body} className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${space}`}>
              {action !== undefined && actionKey !== undefined && (
                <div className="flex flex-row items-center justify-center gap-2">
                  <Btn
                    testId="onboarding-action"
                    variant="primary"
                    label={
                      (id === "model" && modelChosen !== undefined
                        ? text["modelChangeButton"]
                        : text[id === "provider" ? "providerButton" : "modelButton"]) ?? ""
                    }
                    shortcut={phone ? undefined : "A"}
                    onPress={() => void page.act(action)}
                  />
                </div>
              )}
              {id === "provider" && signedIn !== undefined && (
                <span className="text-success text-center">{signedIn}</span>
              )}
              {id === "theme" && (
                <div
                  className={phone ? `flex flex-col ${gapY(1)}` : `flex flex-row flex-wrap ${gap}`}
                >
                  {page.themes().map((name) => (
                    <OptionCard
                      key={name}
                      testId={`onboarding-theme-${testIdKey(name)}`}
                      chosen={name === current}
                      title={name}
                      onPress={() => page.selectTheme(name)}
                    />
                  ))}
                </div>
              )}
              {id === "keys" && (
                <Panel>
                  <div className={`flex flex-col ${space}`}>
                    {keys.map((a) => (
                      <div
                        key={a.id}
                        data-testid={`onboarding-key-${a.id}`}
                        className="flex flex-row items-center gap-2"
                      >
                        <span
                          className="shrink-0 truncate text-ink"
                          style={{ width: `${labelWidth}ch` }}
                        >
                          {a.title}
                        </span>
                        <Chip tone="info" text={a.keys[0] ?? `/${a.slash[0] ?? ""}`} />
                      </div>
                    ))}
                  </div>
                </Panel>
              )}
              {id === "starter" && (
                <div
                  className={`flex ${compact ? "flex-row flex-wrap" : "flex-col"} ${gapY(compact ? 0 : 1)}`}
                >
                  {starters.map((starter, at) => {
                    const key = startKey(starter, firstRun);
                    return (
                      <OptionCard
                        key={starter}
                        testId={`onboarding-starter-${starter}`}
                        chosen={at === flow.choice}
                        title={text[`starter${key}Label`] ?? ""}
                        chip={{
                          text: text[`starter${key}Risk`] ?? "",
                          tone: RISK_TONE[starter] ?? "neutral",
                        }}
                        description={compact ? undefined : text[`starter${key}Summary`]}
                        detail={compact ? undefined : text[`starter${key}Detail`]}
                        onPress={() => page.chooseStarter(at)}
                      />
                    );
                  })}
                </div>
              )}
              {id === "starter" && compact && (
                <>
                  <span className="text-ink break-words">
                    {text[`starter${startKey(starters[flow.choice] ?? "none", firstRun)}Summary`]}
                  </span>
                  <span className="text-subtle break-words">
                    {text[`starter${startKey(starters[flow.choice] ?? "none", firstRun)}Detail`]}
                  </span>
                </>
              )}
              {id === "bundles" && (
                <BundlesStep
                  page={page}
                  available={cardColumns - 6}
                  compact={screenRows < config.onboarding.bundleCompactBelow}
                />
              )}
              {id === "grants" && <GrantsBody page={page} flow={flow} />}
              {importing && <FoundFiles page={page} flow={flow} />}
              {importing && <ImportPreview page={page} flow={flow} />}
              {importing &&
                flow.preview === undefined &&
                (flow.path !== "" || flow.picked.length > 0) && (
                  <div className="flex flex-row justify-center">
                    <Btn
                      testId="onboarding-import-preview"
                      variant="primary"
                      label={
                        flow.picked.length > 0
                          ? fill(text["importPreviewPicked"] ?? "", {
                              count: flow.picked.length,
                            })
                          : (text["importPreview"] ?? "")
                      }
                      onPress={() => void page.previewImport()}
                    />
                  </div>
                )}
            </div>
          </Reveal.Provider>
          {notice !== undefined && <span className="text-warning">{notice}</span>}
          {keyField}
          {hinted && !tight && <HintLine hints={text["hints"] ?? ""} width={cardColumns - 4} />}
          <div className="flex flex-row items-center gap-2">
            {step > 0 && (
              <Btn
                testId="onboarding-back"
                variant="quiet"
                label={text["back"] ?? ""}
                onPress={() => page.back()}
              />
            )}
            <div className="flex-1" />
            <Btn
              testId="onboarding-skip"
              variant="quiet"
              label={text["skip"] ?? ""}
              onPress={() => page.skipStep()}
            />
            <Btn
              testId="onboarding-next"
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
