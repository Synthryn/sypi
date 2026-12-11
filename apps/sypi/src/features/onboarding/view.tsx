import { useLayoutEffect, useRef, type ReactElement } from "react";
import { TextArea, useFocusManagerRef, useRenderContext, type DirectHandle } from "sytui";
import { fill } from "../../text/template.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Card, Chip } from "../../ui/surfaces.tsx";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { gapY } from "../../ui/space.ts";
import { revealIn } from "../extensions/reveal.ts";
import { HintLine } from "../hint-line.tsx";
import { wrapRows } from "../page-shell.tsx";
import { BundlesStep } from "./bundles-step.tsx";
import { ThemeColumns } from "./theme-step.tsx";
import { KeyBasics } from "./keys-step.tsx";
import { GrantsBody, ImportPreview } from "./bodies.tsx";
import { ImportTree } from "./import-step.tsx";
import { useIntro, WelcomeArt } from "./intro.tsx";
import type { OnboardingPage } from "./page.ts";
import { Refocus, Reveal } from "../../ui/page-focus.ts";
import { Btn, OptionCard, RISK_TONE, StepDots } from "./parts.tsx";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** Rows around the step's list besides its body text: card padding, progress row, title and footer; gaps add two. */
const CHROME_ROWS = 9;
/** Cells a regular button adds around its label, and the gap between footer items. */
const BUTTON_PAD = 4;
const FOOTER_GAP = 2;
/** Cells the card's border and padding take from each row. */
const CARD_INSET = 4;

/**
 * The label of a starter in the text settings: `starterGeneralLabel`, ...; the blank choice is an
 * import on a first run (`starterImportLabel`) and "keep my profile" when run again (`starterNoneLabel`).
 */
const startKey = (starter: string, firstRun: boolean): string =>
  starter === "none" ? (firstRun ? "Import" : "None") : starter;

/** How much each starter asks for, as the badge's colour. */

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
  /** The name of the model the sign-in started on, once there is one. */
  readonly modelChosen?: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const { step, steps, notice, flow, firstRun } = useStore(page.state, (s) => s);
  const intro = useIntro();
  const id = steps[step] ?? "";
  const last = step === steps.length - 1;
  const field = useRef<DirectHandle>(null);
  const keyBox = useRef<DirectHandle>(null);
  // Every step shares one scrolling body: each opens at its top, with a cue while more waits below.
  const { below, scroller: body, track } = useMoreBelow();
  const card = useRef<DirectHandle>(null);
  const cardFocus = useFocusManagerRef(card);
  useLayoutEffect(() => {
    field.current?.focus();
    body.current?.scrollTo(0, { smooth: false });
  }, [step, body]);
  const action = id === "provider" ? text["providerAction"] : undefined;
  // Until a provider is signed in, Sign in is the step's default: Enter runs it and it is the one
  // primary button. Afterwards Next is the default again.
  const signInFirst = action !== undefined && signedIn === undefined;

  const move = (delta: number): void => {
    if (id === "theme") page.moveTheme(delta);
    else if (id === "starter") page.moveStarter(delta);
    else if (id === "bundles") page.bundles.move(delta);
    else if (id === "grants") page.movePerm(delta);
  };
  const pressSpace = (): void => {
    if (id === "bundles") page.bundles.toggleCursor();
    else if (id === "grants") void page.choosePerm();
  };
  const onKeyDown = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    // Any key ends the welcome animation and still does what it does on the finished welcome.
    if (id === "welcome") intro.end();
    const importing = id === "import";
    const listing = importing && flow.preview === undefined;
    const run: Record<string, (() => void) | undefined> = importing
      ? {
          Escape: () => (listing ? page.skipAll() : page.cancelImport()),
          Enter: () =>
            void (!listing
              ? page.confirmImport()
              : page.openRow()
                ? undefined
                : flow.picked.length > 0
                  ? page.previewImport()
                  : page.next()),
          ...(listing
            ? {
                ArrowDown: () => page.moveFound(1),
                ArrowUp: () => page.moveFound(-1),
                " ": () => page.togglePick(),
                Space: () => page.togglePick(),
                ArrowRight: () => void (page.sideRow(1) || page.next()),
                ArrowLeft: () => void (page.sideRow(-1) || page.back()),
              }
            : {}),
        }
      : {
          Escape: () => page.skipAll(),
          ArrowRight: () => void page.next(),
          Enter: () => void (signInFirst ? page.act(action) : page.next()),
          ArrowLeft: () => page.back(),
          s: () => (last ? undefined : page.skipStep()),
          a: () => (action === undefined ? undefined : void page.act(action)),
          c: () => (id === "grants" ? void page.confirmStarter() : undefined),
          d: () => (id === "grants" ? page.toggleDetails() : undefined),
          " ": pressSpace,
          Space: pressSpace,
          ArrowDown: () => move(1),
          ArrowUp: () => move(-1),
        };
    // On the theme step left and right cross between the dark and light columns; past the edge they
    // leave the step as everywhere else.
    if (id === "theme" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      if (page.crossTheme(event.key === "ArrowRight" ? 1 : -1)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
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
  const starters = page.starters();
  const hints =
    (id === "import" && flow.preview !== undefined ? text["importPreviewHints"] : undefined) ??
    text[`${id}Hints`] ??
    text["hints"] ??
    "";
  // A short window spends its rows on the step, not on gaps.
  const tight = screenRows < config.onboarding.bundleCompactBelow;
  // The starter list never scrolls: each card drops its second line, then every card but the chosen
  // one shrinks to its title, until the list fits the rows the card leaves it.
  const listRows =
    cardRows -
    CHROME_ROWS -
    (tight ? 0 : 2) -
    wrapRows(text[`${id}Body`] ?? "", cardColumns - 4).length;
  const lines = (copy: string | undefined): number => wrapRows(copy ?? "", cardColumns - 10).length;
  const starterGap = tight ? 0 : 1;
  const starterFit =
    (["full", "summary", "titles"] as const).find((fit) => {
      const rows = starters.reduce((sum, starter, at) => {
        const key = startKey(starter, firstRun);
        const open = fit !== "titles" || at === flow.choice;
        return (
          sum +
          (fit === "titles" ? 1 : 3) +
          (open ? lines(text[`starter${key}Summary`]) : 0) +
          (fit === "full" || (open && fit === "titles") ? lines(text[`starter${key}Detail`]) : 0)
        );
      }, 0);
      return rows + starterGap * (starters.length - 1) <= listRows;
    }) ?? "titles";
  const importing = id === "import";
  // The hint names the step's keys and Esc, which skips the rest; the welcome, keys and done steps
  // have nothing to move in, and their buttons say the rest.
  const hinted =
    id === "starter" ||
    id === "provider" ||
    id === "theme" ||
    id === "bundles" ||
    id === "grants" ||
    importing;
  const space = gapY(tight ? 0 : 1);
  // One read-only field for every step so key presses never fall between two elements.
  const keyField = (
    <div
      ref={keyBox}
      data-testid="onboarding-keys"
      className="absolute"
      style={{ width: "1rem", height: "1rem" }}
      onClick={() => field.current?.focus()}
    >
      <TextArea
        ref={field}
        aria-label=""
        isReadOnly
        className="h-[1rem] w-full"
        value=""
        onKeyDown={onKeyDown}
      />
    </div>
  );
  // Keys from a focused button: Tab and Shift+Tab go round the card's buttons and never leave it for
  // the shell behind, and Escape does what it does on the key field.
  const onCardKeyDown = (event: KeyEvent): void => {
    // Terminals send Shift+Tab as backtab, which arrives as the key "Previous".
    const back =
      (event.key === "Previous" && event.modifiers.length === 0) ||
      (event.key === "Tab" && event.modifiers.length === 1 && event.modifiers[0] === "shift");
    if (back || (event.key === "Tab" && event.modifiers.length === 0)) {
      // Tab skips the key field and its clickable box; the card's only text input is that field.
      const accept = (handle: DirectHandle): boolean =>
        handle.kind !== "input" && handle !== keyBox.current;
      if (back) cardFocus.focusPrevious({ wrap: true, accept });
      else cardFocus.focusNext({ wrap: true, accept });
    } else if (event.key === "Escape" && event.modifiers.length === 0) {
      onKeyDown(event);
      return;
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  // Once something is picked, Next previews it: the import is one step, not a second button.
  const previewing = importing && flow.preview === undefined && flow.picked.length > 0;
  // An open preview asks one question, so its Confirm and Cancel are the only buttons in reach.
  const deciding = importing && flow.preview !== undefined;
  const backLabel = step > 0 && !deciding ? (text["back"] ?? "") : undefined;
  // The last step has nothing after it to skip to: Finish is its one way on.
  const skipLabel =
    deciding || last ? undefined : (text[phone || importing ? "skip" : "skipKeyed"] ?? "");
  const nextLabel = deciding
    ? undefined
    : ((previewing ? text["importPreview"] : last ? text["finish"] : text["next"]) ?? "");
  // The hints get what the buttons leave of the row, so they drop a hint rather than cut one.
  const hintRoom =
    cardColumns -
    CARD_INSET -
    [backLabel, skipLabel, nextLabel].reduce(
      (used, label) => (label === undefined ? used : used + label.length + BUTTON_PAD + FOOTER_GAP),
      0,
    );
  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        ref={card}
        className={`flex flex-col flex-1 min-h-0 items-center justify-center px-1 bg-canvas text-ink ${theme.typography.body}`}
        onKeyDown={onCardKeyDown}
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
              <div className="flex flex-row items-center gap-2">
                <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
                  {text[`${id}Title`] ?? id}
                </span>
                {importing && flow.picked.length > 0 && (
                  <Chip
                    tone="accent"
                    text={fill(text["importPickedChip"] ?? "", { count: flow.picked.length })}
                  />
                )}
              </div>
              <span className="text-subtle text-center break-words">{text[`${id}Body`] ?? ""}</span>
            </div>
          )}
          <Reveal.Provider value={(target) => revealIn(body.current, target)}>
            <div {...track} className={`flex flex-col flex-1 min-h-0 overflow-y-auto ${space}`}>
              {action !== undefined && (
                <div className="flex flex-row items-center justify-center gap-2">
                  <Btn
                    testId="onboarding-action"
                    variant={signInFirst ? "primary" : "secondary"}
                    label={text[phone ? "providerButton" : "providerButtonKeyed"] ?? ""}
                    onPress={() => void page.act(action)}
                  />
                </div>
              )}
              {id === "provider" && signedIn !== undefined && (
                <span className="text-success text-center">{signedIn}</span>
              )}
              {id === "provider" && modelChosen !== undefined && (
                <span className="text-subtle text-center">
                  {fill(text["modelChosenTitle"] ?? "", { model: modelChosen })}
                </span>
              )}
              {id === "theme" && <ThemeColumns page={page} current={current} />}
              {id === "keys" && <KeyBasics page={page} columns={cardColumns} tight={tight} />}
              {id === "starter" && (
                <div className={`flex flex-col ${gapY(starterGap)}`}>
                  {starters.map((starter, at) => {
                    const key = startKey(starter, firstRun);
                    const open = starterFit !== "titles" || at === flow.choice;
                    return (
                      <OptionCard
                        key={starter}
                        testId={`onboarding-starter-${starter}`}
                        chosen={at === flow.choice}
                        dense={starterFit === "titles"}
                        title={text[`starter${key}Label`] ?? ""}
                        chip={{
                          text: text[`starter${key}Risk`] ?? "",
                          tone: RISK_TONE[starter] ?? "neutral",
                        }}
                        description={open ? text[`starter${key}Summary`] : undefined}
                        detail={
                          starterFit === "summary" || !open
                            ? undefined
                            : text[`starter${key}Detail`]
                        }
                        onPress={() => page.chooseStarter(at)}
                      />
                    );
                  })}
                </div>
              )}
              {id === "bundles" && (
                <BundlesStep page={page} available={cardColumns - 6} compact={tight} />
              )}
              {id === "grants" && <GrantsBody page={page} flow={flow} />}
              {importing && <ImportTree page={page} flow={flow} />}
              {importing && <ImportPreview page={page} flow={flow} />}
            </div>
          </Reveal.Provider>
          {below && <MoreBelow scroller={body} />}
          {notice !== undefined && <span className="text-warning break-words">{notice}</span>}
          {keyField}
          <div className="flex flex-row items-center gap-2">
            {backLabel !== undefined && (
              <Btn
                testId="onboarding-back"
                variant="quiet"
                label={backLabel}
                onPress={() => page.back()}
              />
            )}
            {/* The step's keys sit in the button row, so the footer is one row and costs the list nothing. */}
            <div className="flex flex-row flex-1 min-w-0 justify-center">
              {hinted && <HintLine hints={hints} width={hintRoom} />}
            </div>
            {skipLabel !== undefined && (
              <Btn
                testId="onboarding-skip"
                variant="quiet"
                label={skipLabel}
                onPress={() => page.skipStep()}
              />
            )}
            {nextLabel !== undefined && (
              <Btn
                testId="onboarding-next"
                variant={signInFirst ? "secondary" : "primary"}
                label={nextLabel}
                onPress={() => void (previewing ? page.previewImport() : page.next())}
              />
            )}
          </div>
        </Card>
      </div>
    </Refocus.Provider>
  );
}
